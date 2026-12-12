package com.example.tavattendance.data.store

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.example.tavattendance.data.models.AttendanceStatus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import java.security.KeyStore
import java.security.SecureRandom
import java.util.Base64
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val PENDING_QUEUE_VERSION = 4
private const val PENDING_QUEUE_PREVIOUS_VERSION = 3
private const val ANDROID_KEYSTORE = "AndroidKeyStore"
private const val PENDING_QUEUE_KEY_ALIAS = "tava.pending.attendance.aes.v1"
private const val ENCRYPTED_PREFIX = "enc-v1:"
private const val GCM_IV_BYTES = 12
private const val GCM_TAG_BITS = 128
private val PENDING_QUEUE_AAD = "pending_attendance.records".toByteArray(Charsets.UTF_8)
private val pendingQueueJson = Json { ignoreUnknownKeys = true }

@Serializable
data class PendingAttendanceRecord(
    val ownerUserId: String,
    val sessionId: String,
    val studentId: String,
    var status: AttendanceStatus?,
    var notes: String? = null,
    // Optional companion for absent; null-safe so codec version stays at 3.
    var absenceInformed: Boolean? = null,
    val clientMutationId: String,
    val markedAt: String,
    var isSynced: Boolean = false,
    var isQuarantined: Boolean = false,
    // Server marked_at observed when first queued; JSON null means observed no row.
    var observedMarkedAt: String? = null,
    // False for migrated v3 envelopes that omitted the observation. New writes set true.
    var didObserveRow: Boolean = false,
)

@Serializable
internal data class PendingAttendanceEnvelope(
    val version: Int,
    val ownerUserId: String,
    val records: List<PendingAttendanceRecord>
)

@Serializable
private data class LegacyPendingAttendanceRecord(
    val ownerUserId: String,
    val sessionId: String,
    val studentId: String,
    val status: String,
    val notes: String? = null,
    val clientMutationId: String,
    val markedAt: String,
    val isSynced: Boolean = false,
)

@Serializable
private data class LegacyPendingAttendanceEnvelope(
    val version: Int,
    val ownerUserId: String,
    val records: List<LegacyPendingAttendanceRecord>,
)

private fun canonicalOwnerUserId(ownerUserId: String): String? =
    runCatching { UUID.fromString(ownerUserId).toString() }.getOrNull()

internal fun pendingRecordsBelongToOwner(
    records: List<PendingAttendanceRecord>,
    ownerUserId: String
): Boolean {
    val canonicalOwner = canonicalOwnerUserId(ownerUserId) ?: return false
    return records.all { canonicalOwnerUserId(it.ownerUserId) == canonicalOwner }
}

private fun PendingAttendanceEnvelope.belongsTo(ownerUserId: String): Boolean {
    val canonicalOwner = canonicalOwnerUserId(ownerUserId) ?: return false
    return canonicalOwnerUserId(this.ownerUserId) == canonicalOwner &&
        pendingRecordsBelongToOwner(records, canonicalOwner)
}

internal fun encodePendingQueue(
    ownerUserId: String,
    records: List<PendingAttendanceRecord>
): String? {
    val canonicalOwner = canonicalOwnerUserId(ownerUserId) ?: return null
    if (!pendingRecordsBelongToOwner(records, canonicalOwner)) return null
    val envelope = PendingAttendanceEnvelope(PENDING_QUEUE_VERSION, canonicalOwner, records)
    val root = pendingQueueJson.encodeToJsonElement(envelope).jsonObject.toMutableMap()
    // Default kotlinx encoding drops observedMarkedAt when it is null. Keep the
    // same CAS shape as sync: JSON null means observed no row; omit when unknown.
    root["records"] = JsonArray(
        envelope.records.map { record ->
            val obj = pendingQueueJson.encodeToJsonElement(record).jsonObject.toMutableMap()
            if (record.didObserveRow) {
                obj["observedMarkedAt"] =
                    record.observedMarkedAt?.let(::JsonPrimitive) ?: JsonNull
            } else {
                obj.remove("observedMarkedAt")
            }
            JsonObject(obj)
        }
    )
    return JsonObject(root).toString()
}

/** Returns null for malformed, legacy-unowned, wrong-owner, or mixed-owner data. */
internal fun decodePendingQueue(raw: String, expectedOwnerUserId: String): List<PendingAttendanceRecord>? =
    decodePendingEnvelope(raw, expectedOwnerUserId)?.records

private fun decodePendingEnvelope(raw: String, expectedOwnerUserId: String): PendingAttendanceEnvelope? {
    val envelope = runCatching {
        pendingQueueJson.decodeFromString<PendingAttendanceEnvelope>(raw)
    }.getOrNull()
    if (envelope != null &&
        (envelope.version == PENDING_QUEUE_VERSION || envelope.version == PENDING_QUEUE_PREVIOUS_VERSION)
    ) {
        return envelope.takeIf { it.belongsTo(expectedOwnerUserId) }
    }

    val legacy = runCatching {
        pendingQueueJson.decodeFromString<LegacyPendingAttendanceEnvelope>(raw)
    }.getOrNull() ?: return null
    if (legacy.version != 2) return null
    val records = legacy.records.map { record ->
        PendingAttendanceRecord(
            ownerUserId = record.ownerUserId,
            sessionId = record.sessionId,
            studentId = record.studentId,
            status = AttendanceStatus.entries.firstOrNull { it.name == record.status },
            notes = record.notes,
            clientMutationId = record.clientMutationId,
            markedAt = record.markedAt,
            isSynced = record.isSynced,
            observedMarkedAt = null,
            didObserveRow = false,
        )
    }
    return PendingAttendanceEnvelope(legacy.version, legacy.ownerUserId, records)
        .takeIf { it.belongsTo(expectedOwnerUserId) }
}

internal fun activatePendingQueue(
    raw: String,
    ownerUserId: String,
    decrypt: (String) -> String?,
    save: (List<PendingAttendanceRecord>) -> Boolean,
    remove: () -> Boolean,
): Boolean {
    val encrypted = raw.startsWith(ENCRYPTED_PREFIX)
    val plaintext = if (encrypted) {
        // A temporarily unavailable keystore must not erase offline attendance.
        decrypt(raw) ?: return false
    } else raw
    val envelope = decodePendingEnvelope(plaintext, ownerUserId) ?: return remove()
    if (encrypted && envelope.version == PENDING_QUEUE_VERSION) return true
    return save(envelope.records)
}

internal object PendingQueueCipher {
    fun seal(plaintext: String, key: SecretKey): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, SecureRandom())
        cipher.updateAAD(PENDING_QUEUE_AAD)
        check(cipher.iv.size == GCM_IV_BYTES) { "Unexpected AES-GCM nonce size" }
        val ciphertext = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        return ENCRYPTED_PREFIX + Base64.getEncoder().encodeToString(cipher.iv + ciphertext)
    }

    fun open(payload: String, key: SecretKey): String {
        require(payload.startsWith(ENCRYPTED_PREFIX)) { "Unknown queue encryption version" }
        val combined = Base64.getDecoder().decode(payload.removePrefix(ENCRYPTED_PREFIX))
        require(combined.size >= GCM_IV_BYTES + GCM_TAG_BITS / 8) {
            "Encrypted queue is truncated"
        }
        val iv = combined.copyOfRange(0, GCM_IV_BYTES)
        val ciphertext = combined.copyOfRange(GCM_IV_BYTES, combined.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
        cipher.updateAAD(PENDING_QUEUE_AAD)
        return String(cipher.doFinal(ciphertext), Charsets.UTF_8)
    }
}

/** A fresh token per sign-in keeps old drains cancelled even if the same user returns. */
internal class PendingAttendanceOwnership {
    @Volatile
    private var current: Token? = null

    val userId: String? get() = current?.userId

    fun setOwner(canonicalOwner: String?): Boolean {
        if (userId == canonicalOwner) return false
        current = canonicalOwner?.let { Token(this, it) }
        return true
    }

    fun tokenFor(ownerUserId: String): Token? =
        current?.takeIf { it.userId == canonicalOwnerUserId(ownerUserId) }

    // Compose can emit a reference to a missing stability field for inner classes on incremental builds.
    class Token(private val ownership: PendingAttendanceOwnership, val userId: String) {
        fun isCurrent(): Boolean = ownership.current === this

        suspend fun ensureActive() {
            currentCoroutineContext().ensureActive()
            if (!isCurrent()) throw CancellationException("Attendance account changed")
        }
    }
}

class PendingAttendanceStore(context: Context) {
    private val prefs = context.getSharedPreferences("pending_attendance", Context.MODE_PRIVATE)
    private val key = "records"

    companion object {
        private val queueLock = Any()

        // Auth and roster use separate stores. Share invalidations only, never decrypted records.
        private val _revision = MutableStateFlow(0L)
        internal val revision = _revision.asStateFlow()

        private val ownership = PendingAttendanceOwnership()
    }

    internal fun ownerToken(ownerUserId: String) = ownership.tokenFor(ownerUserId)

    // Presence is enough to warn on sign-out, even when the key is unavailable.
    internal fun mayHaveUnsyncedMarks() = prefs.contains(key)

    /** Migrates owned queues and purges unowned or foreign queues. */
    fun activateOwner(ownerUserId: String): Boolean {
        val canonicalOwner = canonicalOwnerUserId(ownerUserId) ?: run {
            clear()
            return false
        }
        synchronized(queueLock) {
            val ownerChanged = ownership.setOwner(canonicalOwner)
            if (ownerChanged) _revision.value++
            val raw = runCatching { prefs.getString(key, null) }.getOrElse { return false }
                ?: return true
            return activatePendingQueue(
                raw, canonicalOwner,
                decrypt = ::decrypt,
                save = { saveLocked(canonicalOwner, it) },
                remove = ::removeLocked,
            )
        }
    }

    fun clear() {
        synchronized(queueLock) {
            ownership.setOwner(null)
            // commit() makes sign-out/account transitions an immediate security boundary.
            removeLocked()
        }
    }

    private fun removeLocked(): Boolean {
        val removed = prefs.edit().remove(key).commit()
        _revision.value++
        return removed
    }

    private fun loadLocked(ownerUserId: String): List<PendingAttendanceRecord>? {
        val canonicalOwner = canonicalOwnerUserId(ownerUserId) ?: return null
        if (ownership.userId != canonicalOwner) return null
        val raw = runCatching { prefs.getString(key, null) }.getOrElse { return null } ?: return emptyList()
        return decodePendingQueue(decrypt(raw) ?: return null, canonicalOwner)
    }

    private fun saveLocked(ownerUserId: String, records: List<PendingAttendanceRecord>): Boolean {
        val canonicalOwner = canonicalOwnerUserId(ownerUserId) ?: return false
        if (ownership.userId != canonicalOwner) return false
        if (records.isEmpty()) return removeLocked()
        val encoded = encodePendingQueue(canonicalOwner, records) ?: return false
        val encrypted = runCatching {
            PendingQueueCipher.seal(encoded, getOrCreateKey())
        }.getOrNull() ?: return false
        if (decodePendingQueue(decrypt(encrypted) ?: return false, canonicalOwner) == null) return false
        val saved = prefs.edit().putString(key, encrypted).commit()
        _revision.value++
        return saved
    }

    private fun decrypt(encrypted: String): String? = runCatching {
        PendingQueueCipher.open(encrypted, getOrCreateKey())
    }.getOrNull()

    private fun getOrCreateKey(): SecretKey = synchronized(queueLock) {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        (keyStore.getKey(PENDING_QUEUE_KEY_ALIAS, null) as? SecretKey) ?: KeyGenerator
            .getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
            .apply {
                init(
                    KeyGenParameterSpec.Builder(
                        PENDING_QUEUE_KEY_ALIAS,
                        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                    )
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256)
                        .setRandomizedEncryptionRequired(true)
                        .build()
                )
            }
            .generateKey()
    }

    fun add(
        ownerUserId: String,
        sessionId: String,
        studentId: String,
        status: AttendanceStatus?,
        notes: String?,
        absenceInformed: Boolean? = null,
        observedMarkedAt: String? = null,
        afterTransportFailure: Boolean = false,
    ): Boolean = synchronized(queueLock) {
        val canonicalOwner = canonicalOwnerUserId(ownerUserId) ?: return@synchronized false
        if (ownership.userId != canonicalOwner) return@synchronized false
        val records = loadLocked(canonicalOwner)?.toMutableList() ?: return@synchronized false
        val idx = records.indexOfFirst { it.sessionId == sessionId && it.studentId == studentId }
        if (idx >= 0) {
            // A correction after a prior sync must get a fresh markedAt/clientMutationId and
            // be un-synced, otherwise it silently never uploads (stale isSynced=true) or loses
            // the server's conflict race. The original observed snapshot is kept for CAS.
            records[idx] = correctedPendingRecord(
                existing = records[idx],
                status = status,
                notes = notes,
                absenceInformed = absenceInformed,
                clientMutationId = UUID.randomUUID().toString(),
                markedAt = java.time.Instant.now().toString(),
                afterTransportFailure = afterTransportFailure,
            ) ?: return@synchronized false
        } else {
            records.add(
                PendingAttendanceRecord(
                    ownerUserId = canonicalOwner,
                    sessionId = sessionId,
                    studentId = studentId,
                    status = status,
                    notes = notes,
                    absenceInformed = absenceInformed,
                    clientMutationId = UUID.randomUUID().toString(),
                    markedAt = java.time.Instant.now().toString(),
                    isSynced = false,
                    observedMarkedAt = observedMarkedAt,
                    didObserveRow = true,
                )
            )
        }
        saveLocked(canonicalOwner, records)
    }

    /** Null means this sign-in's queue could not be checked. Only an empty list confirms no pending work. */
    internal fun allPending(token: PendingAttendanceOwnership.Token): List<PendingAttendanceRecord>? =
        synchronized(queueLock) {
            if (!token.isCurrent()) return@synchronized null
            loadLocked(token.userId)?.filter { !it.isSynced }
        }

    fun quarantine(ownerUserId: String, clientMutationId: String): Boolean = synchronized(queueLock) {
        val records = loadLocked(ownerUserId) ?: return@synchronized false
        saveLocked(ownerUserId, records.map {
            if (it.clientMutationId == clientMutationId) it.copy(isQuarantined = true) else it
        })
    }

    fun markSynced(ownerUserId: String, clientMutationIds: Set<String>): Boolean =
        synchronized(queueLock) {
            val canonicalOwner = canonicalOwnerUserId(ownerUserId) ?: return@synchronized false
            if (ownership.userId != canonicalOwner) return@synchronized false
            val records = loadLocked(canonicalOwner) ?: return@synchronized false
            saveLocked(canonicalOwner, recordsAfterSync(records, clientMutationIds))
        }
}

/** Server marked_at from the roster row this mutation first observed; null if no row. */
internal fun observedServerMarkedAt(
    rosterStatus: AttendanceStatus?,
    rosterMarkedAt: String?,
): String? = if (rosterStatus != null) rosterMarkedAt else null

/** An explicit offline edit can requeue a rejected mark. Automatic fallback cannot. */
internal fun correctedPendingRecord(
    existing: PendingAttendanceRecord,
    status: AttendanceStatus?,
    notes: String?,
    absenceInformed: Boolean?,
    clientMutationId: String,
    markedAt: String,
    afterTransportFailure: Boolean = false,
): PendingAttendanceRecord? {
    if (afterTransportFailure && existing.isQuarantined) return null
    return existing.copy(
        status = status,
        notes = notes,
        absenceInformed = absenceInformed,
        clientMutationId = clientMutationId,
        markedAt = markedAt,
        isSynced = false,
        isQuarantined = false,
    )
}

/** Synced attendance contains student identifiers and has no offline purpose.
 * Remove it immediately, including legacy rows previously retained as synced. */
internal fun recordsAfterSync(
    records: List<PendingAttendanceRecord>,
    clientMutationIds: Set<String>
): List<PendingAttendanceRecord> = records.filterNot {
    it.isSynced || it.clientMutationId in clientMutationIds
}

internal fun shouldQueueAttendanceFailure(error: Throwable): Boolean = error is java.io.IOException

internal fun isPermanentAttendanceRejection(error: Throwable): Boolean {
    val code = (error as? io.github.jan.supabase.postgrest.exception.PostgrestRestException)?.code
        ?: return false
    return code == "42501" || code.startsWith("22") || code.startsWith("23")
}

/** Split atomic permanent failures; acknowledge each successful chunk before continuing. */
internal suspend fun <T> syncOfflineAttendance(
    records: List<T>,
    ownerToken: PendingAttendanceOwnership.Token,
    isPermanent: (Throwable) -> Boolean = ::isPermanentAttendanceRejection,
    send: suspend (List<T>) -> Unit,
    quarantine: (T) -> Unit,
) {
    suspend fun submit(batch: List<T>) {
        ownerToken.ensureActive()
        try {
            send(batch)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            ownerToken.ensureActive()
            if (!isPermanent(error)) throw error
            if (batch.size == 1) {
                quarantine(batch.single())
            } else {
                val middle = batch.size / 2
                submit(batch.take(middle))
                submit(batch.drop(middle))
            }
        }
        ownerToken.ensureActive()
    }
    for (batch in records.chunked(500)) submit(batch)
}
