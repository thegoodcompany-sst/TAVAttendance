package com.example.tavattendance.core

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import androidx.core.content.edit
import com.example.tavattendance.data.models.Profile
import com.example.tavattendance.data.service.FeatureFlags
import io.github.jan.supabase.SupabaseClient as Supabase
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.postgrest.Postgrest
import io.github.jan.supabase.postgrest.rpc
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import java.time.Instant
import java.util.UUID

/** Event type — mirrors the `app_events.event_type` CHECK (migration 031). */
enum class AnalyticsEventType(val raw: String) {
    SCREEN_VIEW("screen_view"), TAP("tap"), ERROR("error"),
    CRASH("crash"), OPS("ops"), LATENCY("latency")
}

/**
 * One `app_events` row. `properties` carries IDs/counts only — NEVER student
 * names (PDPA). Context fields (user/role/version/platform/device/session) are
 * stamped by [Analytics] at build time.
 */
@Serializable
data class AppEvent(
    @SerialName("occurred_at") val occurredAt: String,
    @SerialName("user_id") val userId: String?,
    val role: String?,
    val platform: String,
    @SerialName("app_version") val appVersion: String?,
    @SerialName("session_id") val sessionId: String,
    @SerialName("event_type") val eventType: String,
    val name: String,
    val properties: JsonObject,
    val device: String?
)

/**
 * Supabase-native, fail-silent product analytics + observability (migration 031).
 * Mirror of iOS `Services/Analytics.swift`.
 *
 * - No-op unless the `analytics` feature flag is ON (loaded once at sign-in;
 *   pre-flag events are dropped — acceptable).
 * - In-memory batch, flushed every 30s and when the app backgrounds.
 * - **Drop on failure**: a failed insert discards the batch. There is
 *   deliberately no second offline queue — attendance capture must never be
 *   blocked or complicated by analytics.
 */
object Analytics {
    private const val PLATFORM = "android"
    internal const val MAX_BUFFERED = 500
    private val EMPTY = JsonObject(emptyMap())
    private val EMAIL_RE = Regex("""\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b""", RegexOption.IGNORE_CASE)
    private val UUID_RE = Regex("""\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b""", RegexOption.IGNORE_CASE)
    private val NRIC_RE = Regex("""\b[STFGM]\d{7}[A-Z]\b""", RegexOption.IGNORE_CASE)

    private val lock = Any()
    internal val buffer = ArrayDeque<AppEvent>()
    private class Account(val userId: String, val role: String) {
        val sessionId = UUID.randomUUID().toString()
        val sends = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    }

    private var account: Account? = null
    internal val userId get() = synchronized(lock) { account?.userId }
    internal val role get() = synchronized(lock) { account?.role }
    private var appVersion: String? = null
    private var device: String? = null
    private var started = false

    private val enabled: Boolean get() = FeatureFlags.isEnabled(FeatureFlags.ANALYTICS)

    // MARK: lifecycle

    internal fun setAccount(profile: Profile?): Unit = synchronized(lock) {
        if (profile != null && account?.userId == profile.id && account?.role == profile.role) return
        account?.sends?.cancel()
        buffer.clear()
        account = profile?.let { Account(it.id, it.role) }
    }

    /**
     * Stamps device/version context, checks for a crash since last launch, starts
     * the 30s flush loop and emits `app_launch`. Call once after flags load.
     */
    fun start(context: Context) {
        if (started) return
        started = true
        appVersion = runCatching {
            context.packageManager.getPackageInfo(context.packageName, 0).versionName
        }.getOrNull()
        device = Build.MODEL
        checkForCrash(context)
        CoroutineScope(Dispatchers.IO).launch {
            while (isActive) {
                delay(30_000)
                flushNow()
            }
        }
        track(AnalyticsEventType.OPS, "app_launch", buildJsonObject { put("cold", true) })
    }

    // MARK: capture

    /** Public entry point — no-op while the flag is OFF. */
    fun track(type: AnalyticsEventType, name: String, properties: JsonObject = EMPTY): Unit = synchronized(lock) {
        val owner = account ?: return
        if (!enabled) return
        if (buffer.size == MAX_BUFFERED) buffer.removeFirst()
        buffer += AppEvent(
            occurredAt = Instant.now().toString(),
            userId = owner.userId,
            role = owner.role,
            platform = PLATFORM,
            appVersion = appVersion,
            sessionId = owner.sessionId,
            eventType = type.raw,
            name = name,
            properties = properties,
            device = device
        )
    }

    fun trackError(screen: String, error: Throwable) {
        track(AnalyticsEventType.ERROR, "handled_error", buildJsonObject {
            // Exception messages can echo submitted row values. Keep only the
            // non-PII error category in remote analytics.
            put("message", error.javaClass.simpleName)
            put("screen", redactText(screen))
        })
    }

    internal fun redactText(value: String): String = value
        .replace(EMAIL_RE, "[email]")
        .replace(UUID_RE, "[id]")
        .replace(NRIC_RE, "[identifier]")
        .take(200)

    // MARK: flush

    internal fun flush(sink: suspend (List<AppEvent>) -> Unit): Job? =
        synchronized(lock) {
            val owner = account ?: return null
            if (buffer.isEmpty() || !enabled) return null
            val batch = buffer.toList()
            buffer.clear()
            owner.sends.launch {
                try {
                    sink(batch)
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    // Telemetry is best effort. Never replay a failed batch under a new session.
                }
            }
        }

    internal fun flushNow(client: () -> Supabase = { SupabaseClient.client }) = flush { batch ->
        val db = client()
        val owner = batch.first().userId ?: return@flush
        val session = db.auth.currentSessionOrNull() ?: return@flush
        if (session.user?.id != owner) return@flush
        // submit_app_events stamps auth.uid(), ignoring the actor in the payload.
        val sender = Postgrest.create(db, Postgrest.createConfig { jwtToken = session.accessToken })
        batch.chunked(100).forEach { chunk ->
            val params = buildJsonObject {
                put("p_events", Json.encodeToJsonElement(chunk))
            }
            currentCoroutineContext().ensureActive()
            if (!enabled || db.auth.currentUserOrNull()?.id != owner) return@flush
            sender.rpc("submit_app_events", params)
        }
    }

    // MARK: crash diagnostics (next-launch detection)

    private fun checkForCrash(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        try {
            val am = context.getSystemService(ActivityManager::class.java) ?: return
            val prefs = context.getSharedPreferences("analytics", Context.MODE_PRIVATE)
            val watermark = prefs.getLong("crash_watermark", 0L)
            var newest = watermark
            for (info in am.getHistoricalProcessExitReasons(null, 0, 20)) {
                if (info.timestamp <= watermark) continue
                newest = maxOf(newest, info.timestamp)
                val mechanism = when (info.reason) {
                    ApplicationExitInfo.REASON_CRASH -> "crash"
                    ApplicationExitInfo.REASON_CRASH_NATIVE -> "crash_native"
                    ApplicationExitInfo.REASON_ANR -> "anr"
                    else -> continue
                }
                track(AnalyticsEventType.CRASH, "crash_detected", buildJsonObject {
                    put("mechanism", mechanism)
                    put("reason", "code:${info.reason}")
                })
            }
            prefs.edit { putLong("crash_watermark", newest) }
        } catch (_: RuntimeException) {
            // Exit history may be unavailable on a managed device.
        }
    }
}
