package com.example.tavattendance.screens.kiosk

import com.example.tavattendance.data.models.KioskEntry
import com.example.tavattendance.data.models.KioskSession

/** One refresh can span several successful writes, including a mark followed by a clear. */
internal class KioskRefresh {
    private val saved = mutableSetOf<String>()
    private val deferred = mutableMapOf<String, KioskEntry?>()
    var needsReload = false
        private set

    fun finishSave(
        local: List<KioskEntry>,
        studentId: String,
        confirmed: KioskEntry?,
    ): List<KioskEntry> {
        // A lost response may follow a committed write. An overlapping read can predate it.
        if (confirmed == null) needsReload = true
        if (studentId in deferred) {
            // Keep a missing card only until the pending spinner finishes.
            val fetched = deferred.remove(studentId) ?: return local.filterNot { it.studentId == studentId }
            if (confirmed == null && studentId !in saved) {
                return local.map { if (it.studentId == studentId) fetched else it }
            }
        }
        if (confirmed == null) return local
        saved += studentId
        return local.map { card ->
            if (card.studentId != studentId) card else withAttendanceFrom(card, confirmed)
        }
    }

    fun merge(
        local: List<KioskEntry>,
        remote: List<KioskEntry>,
        pendingIds: Set<String>,
    ): List<KioskEntry> {
        if (saved.isEmpty() && pendingIds.isEmpty()) return remote
        val preservedIds = saved + pendingIds
        val remoteById = remote.associateBy { it.studentId }
        for (id in pendingIds) deferred[id] = remoteById[id]
        val overrides = local.mapNotNull { card ->
            if (card.studentId !in preservedIds) return@mapNotNull null
            val fresh = remoteById[card.studentId]
                ?: return@mapNotNull card.takeIf { it.studentId in pendingIds }
            withAttendanceFrom(fresh, card)
        }
        return mergeKioskEntriesPreservingPending(overrides, remote, preservedIds)
    }

    private fun withAttendanceFrom(fresh: KioskEntry, source: KioskEntry): KioskEntry {
        val byId = source.sessions.associateBy(KioskSession::id)
        if (fresh.studentId != source.studentId ||
            fresh.sessions.size != byId.size || fresh.sessions.any { it.id !in byId }
        ) {
            if (fresh.studentId in saved) needsReload = true
            return fresh
        }
        return fresh.copy(
            status = source.status,
            markedAt = source.markedAt,
            absenceInformed = source.absenceInformed,
            sessions = fresh.sessions.map { slot ->
                val mark = byId.getValue(slot.id)
                slot.copy(status = mark.status, observedMarkedAt = mark.observedMarkedAt)
            },
        )
    }
}
