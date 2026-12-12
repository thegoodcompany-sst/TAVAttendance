package com.example.tavattendance.screens

import com.example.tavattendance.data.models.AttendanceStatus
import com.example.tavattendance.data.models.RosterEntry
import com.example.tavattendance.data.store.PendingAttendanceRecord

internal data class RosterMark(
    val status: AttendanceStatus?,
    val absenceInformed: Boolean?,
    val markedAt: String? = null,
)

internal data class PendingRoster(
    val byStudent: Map<String, RosterMark> = emptyMap(),
    val hasQuarantinedAttendance: Boolean = false,
    val hasSyncableAttendance: Boolean = false,
    val unavailable: Boolean = false,
) {
    val canEndSession: Boolean get() = !unavailable && byStudent.isEmpty()

    companion object {
        fun forSession(sessionId: String, records: List<PendingAttendanceRecord>): PendingRoster {
            val marks = mutableMapOf<String, RosterMark>()
            var quarantined = false
            var syncable = false
            for (record in records) {
                if (record.isQuarantined) quarantined = true else syncable = true
                if (record.sessionId.equals(sessionId, ignoreCase = true)) {
                    val timestamp = record.markedAt.takeIf { record.status != null }
                    marks.putIfAbsent(record.studentId, RosterMark(record.status, record.absenceInformed, timestamp))
                }
            }
            return PendingRoster(marks, quarantined, syncable)
        }
    }
}

internal class RosterAttendance(
    private val pending: PendingRoster,
    private val local: Map<String, RosterMark>,
) {
    private fun overrideFor(entry: RosterEntry): RosterMark? =
        local[entry.studentId] ?: pending.byStudent[entry.studentId]

    // A mark with a null status is a clear, which must win over an older server value.
    fun isUnmarked(entry: RosterEntry): Boolean {
        val mark = overrideFor(entry)
        return if (mark == null) entry.status == null else mark.status == null
    }

    fun mark(entry: RosterEntry): RosterMark =
        overrideFor(entry) ?: RosterMark(entry.status, entry.absenceInformed, entry.markedAt)
}
