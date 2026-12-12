package com.example.tavattendance.data.service

import com.example.tavattendance.data.models.Session
import com.example.tavattendance.data.models.TAVClass
import java.time.Instant
import java.util.Date

internal suspend fun startTodaySession(
    classId: String,
    today: String,
    sessions: List<Session>,
    getOrCreate: suspend (String) -> Session,
    start: suspend (String) -> Unit,
): Session {
    // The kiosk may have created today's row. The lifecycle RPC still checks the
    // server date, assignment and ended state under a row lock.
    val session = sessions.firstOrNull { it.classId == classId && it.sessionDate == today }
        ?: getOrCreate(classId)
    if (session.startedAt == null && session.endedAt == null) start(session.id)
    return session
}

internal suspend fun autoEndIfExpired(
    cls: TAVClass,
    sessions: List<Session>,
    now: Date = Date(),
    end: suspend (String) -> SessionEndResult,
): SessionEndResult? {
    if (!cls.canOperateTodaySession) return null
    val today = KioskAttendanceDataSource.singaporeDateIso(now)
    val session = sessions.firstOrNull { it.classId == cls.id && it.sessionDate == today } ?: return null
    if (session.startedAt == null || session.endedAt != null) return null
    val endTime = KioskAttendanceDataSource.scheduledEndTime(cls.scheduleTime, cls.durationMinutes, now) ?: return null
    val startedAt = runCatching { Instant.parse(session.startedAt) }.getOrNull() ?: return null
    if (startedAt >= endTime.toInstant() || now <= endTime) return null
    return end(session.id)
}
