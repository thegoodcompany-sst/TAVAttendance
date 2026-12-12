package com.example.tavattendance.data.service

import com.example.tavattendance.core.SupabaseClient
import com.example.tavattendance.data.models.*
import io.github.jan.supabase.SupabaseClient as Supabase
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.postgrest.Postgrest
import io.github.jan.supabase.postgrest.postgrest
import io.github.jan.supabase.postgrest.rpc
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import java.time.LocalTime
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.util.*

internal object KioskAttendanceDataSource {
    private val db get() = SupabaseClient.client
    internal val SINGAPORE_TIME_ZONE: TimeZone = TimeZone.getTimeZone("Asia/Singapore")
    private val calendarDate = DateTimeFormatter.ISO_LOCAL_DATE.withZone(SINGAPORE_TIME_ZONE.toZoneId())

    private val kioskJson = Json { ignoreUnknownKeys = true }

    suspend fun fetchKioskEntries(postgrest: Postgrest = db.postgrest): List<KioskEntry> =
        withContext(Dispatchers.Default) {
            decodeKioskEntries(postgrest.rpc("prepare_kiosk_roster").data)
        }

    internal fun decodeKioskEntries(data: String, now: Date = Date()): List<KioskEntry> {
        val snapshot = kioskJson.decodeFromString(PreparedKioskRoster.serializer(), data)
        require(snapshot.sessionDate == singaporeDateIso(now)) { "Kiosk roster is for a different day" }

        val sessionIds = mutableSetOf<String>()
        val entryMap = mutableMapOf<String, KioskEntry>()
        for (session in snapshot.sessions) {
            val sessionId = kioskId(session.id)
            require(sessionIds.add(sessionId)) { "Duplicate kiosk session" }
            session.scheduleTime?.let { LocalTime.parse(it) }
            session.startedAt?.let { OffsetDateTime.parse(it) }
            session.endedAt?.let { OffsetDateTime.parse(it) }
            val studentIds = mutableSetOf<String>()
            for (row in session.roster) {
                val studentId = kioskId(row.studentId)
                require(studentIds.add(studentId)) { "Duplicate student in kiosk session" }
                require(row.fullName.isNotBlank()) { "Missing kiosk student name" }
                row.dismissedAt?.let { OffsetDateTime.parse(it) }
                val entry = entryMap.getOrPut(studentId) {
                    KioskEntry(studentId, row.fullName, null, emptyList(), avatarUrl = row.avatarUrl)
                }
                entry.addSession(
                    KioskSession(
                        sessionId, session.scheduleTime, session.startedAt, row.status, row.markedAt, session.endedAt,
                    ),
                    row.absenceInformed.strictFlag(),
                )
            }
        }
        return entryMap.values.sortedWith(compareBy({ it.fullName }, { it.studentId }))
    }

    private fun JsonPrimitive?.strictFlag(): Boolean? = this?.let {
        require(!it.isString)
        requireNotNull(it.booleanOrNull)
    }

    private fun KioskEntry.addSession(slot: KioskSession, informed: Boolean?) {
        val next = slot.observedMarkedAt?.let { OffsetDateTime.parse(it) }
        require((slot.status == null) == (next == null)) { "Invalid kiosk mark time" }
        sessions += slot
        status = worstStatus(status, slot.status)
        val previous = markedAt
        if (next != null && (previous == null || next.isAfter(OffsetDateTime.parse(previous)))) {
            markedAt = slot.observedMarkedAt
        }
        if (absenceInformed == null) absenceInformed = informed
    }

    private fun kioskId(value: String): String {
        require(UUID_REGEX.matches(value)) { "Invalid kiosk ID" }
        return value.lowercase()
    }

    fun worstStatus(a: AttendanceStatus?, b: AttendanceStatus?): AttendanceStatus? =
        when {
            a == AttendanceStatus.late || b == AttendanceStatus.late -> AttendanceStatus.late
            a == AttendanceStatus.present || b == AttendanceStatus.present -> AttendanceStatus.present
            else -> a ?: b
        }

    private val UUID_REGEX =
        Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

    /**
     * Parses a kiosk QR payload (flag `qr_sign_in`) into a student UUID string.
     * Tolerates surrounding whitespace (some QR generators append a trailing newline)
     * and normalises to lowercase for matching; anything that isn't a bare UUID
     * (URLs, garbage) is rejected. Mirrors iOS `studentId(fromQRPayload:)`.
     */
    fun studentIdFromQrPayload(payload: String): String? {
        val trimmed = payload.trim()
        return if (UUID_REGEX.matches(trimmed)) trimmed.lowercase() else null
    }

    /** `yyyy-MM-dd` calendar date in Asia/Singapore. */
    fun singaporeDateIso(date: Date = Date()): String = calendarDate.format(date.toInstant())

    /** Scheduled class end as an instant, using Asia/Singapore wall clock. */
    fun scheduledEndTime(scheduleTime: String?, durationMinutes: Int, now: Date = Date()): Date? {
        val parts = scheduleTime?.split(":")?.mapNotNull { it.toIntOrNull() } ?: return null
        if (parts.size < 2) return null
        val cal = Calendar.getInstance(SINGAPORE_TIME_ZONE).apply { time = now }
        cal.set(Calendar.HOUR_OF_DAY, parts[0])
        cal.set(Calendar.MINUTE, parts[1])
        cal.set(Calendar.SECOND, 0)
        cal.set(Calendar.MILLISECOND, 0)
        cal.add(Calendar.MINUTE, durationMinutes)
        return cal.time
    }

    // ---- Study Space (internal-only; migration 015) ----

    /** The singleton internal Study Space (drop-in room) class. Attendance here is
     * Present / Not Here only and is EXCLUDED from all reports & parent views. */
    const val STUDY_SPACE_CLASS_ID = "57000000-0000-0000-0000-000000000001"

    /** Loads today's Study Space session (creating it on first use) and the roster of ALL
     * active students with their current Present/Not-Here status for it. */
    suspend fun loadStudySpace(): Pair<Session, List<RosterEntry>> {
        val session = SessionAttendanceDataSource.getOrCreateTodaySession(classId = STUDY_SPACE_CLASS_ID)
        val roster = db.postgrest
            .rpc("get_study_space_roster", buildJsonObject { put("p_session_id", session.id) })
            .decodeList<RosterEntry>()
        return session to roster
    }

    internal class Write(
        ownerId: String,
        entry: KioskEntry,
        private val action: KioskAction,
        client: Supabase = db,
    ) {
        private val card = entry.copy(sessions = entry.sessions.toList())
        private val postgrest: Postgrest
        private val params = buildJsonObject {
            require(!card.isClosed) { "Kiosk sign-in closed" }
            put("p_student_id", kioskId(card.studentId))
            put("p_action", action.rpcValue)
            put("p_absence_informed", action.absenceInformed)
            putJsonArray("p_sessions") {
                require(card.sessions.isNotEmpty())
                val ids = mutableSetOf<String>()
                for (slot in card.sessions) {
                    val sessionId = kioskId(slot.id)
                    require(ids.add(sessionId)) { "Duplicate kiosk session" }
                    addJsonObject {
                        put("session_id", sessionId)
                        put("observed_marked_at", slot.observedMarkedAt)
                        put("client_mutation_id", UUID.randomUUID().toString())
                    }
                }
            }
        }

        init {
            val session = client.auth.currentSessionOrNull()
            if (session?.user?.id != ownerId) throw SecurityException("Kiosk account changed")
            // Capture the checked account. The shared client resolves auth again when sending.
            postgrest = Postgrest.create(client, Postgrest.createConfig { jwtToken = session.accessToken })
        }

        suspend fun send(): KioskEntry {
            val response = postgrest.rpc("apply_kiosk_attendance", params)
            val rows = kioskJson.decodeFromString(ListSerializer(KioskAttendanceResult.serializer()), response.data)
            require(rows.size == card.sessions.size) { "Incomplete kiosk attendance response" }
            val byId = rows.associateBy { kioskId(it.sessionId) }
            require(byId.size == rows.size) { "Duplicate kiosk attendance result" }
            val saved = card.copy(status = null, sessions = emptyList(), markedAt = null, absenceInformed = null)
            for (slot in card.sessions) {
                val row = requireNotNull(byId[slot.id.lowercase()]) { "Kiosk session mismatch" }
                require(action.accepts(row.status)) { "Unexpected kiosk status" }
                val informed = row.absenceInformed.strictFlag()
                require(informed == action.absenceInformed) { "Unexpected kiosk absence flag" }
                saved.addSession(slot.copy(status = row.status, observedMarkedAt = row.markedAt), informed)
            }
            return saved
        }
    }

    // ---- Safely home (migration 030, flag: push_notifications) ----

    /** Today's dismissals visible to the caller (RLS: parents see own children only). */
    suspend fun fetchTodayDismissals(): List<Dismissal> =
        db.postgrest.rpc("get_parent_dismissals", buildJsonObject {}).decodeList()

    /** Dismissals still awaiting a parent's safely-home confirmation. */
    fun awaitingSafelyHome(dismissals: List<Dismissal>): List<Dismissal> =
        dismissals.filter { it.safelyHomeAt == null && it.dismissedAt != null }

    /** Parent-only, once-only: sets safely_home_at on the child's dismissal row.
     * Server enforces ownership and immutability (mark_safely_home, migration 030). */
    suspend fun markSafelyHome(dismissalId: String) {
        db.postgrest.rpc("mark_safely_home", buildJsonObject { put("p_dismissal_id", dismissalId) })
    }

}
