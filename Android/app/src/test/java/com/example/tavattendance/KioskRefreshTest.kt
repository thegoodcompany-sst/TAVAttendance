package com.example.tavattendance

import com.example.tavattendance.data.models.AttendanceStatus
import com.example.tavattendance.data.models.KioskEntry
import com.example.tavattendance.data.models.KioskSession
import com.example.tavattendance.screens.kiosk.KioskRefresh
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class KioskRefreshTest {
    private val card = KioskEntry("one", "One", null, listOf(KioskSession("a", null, null)))
    private val signedIn = card.copy(status = AttendanceStatus.present, markedAt = "19:00")

    @Test
    fun completedSignInSurvivesOlderSnapshotAndNextRefreshAcceptsCorrection() {
        val refresh = KioskRefresh()
        val fetched = listOf(
            KioskEntry("two", "Two", AttendanceStatus.late, listOf(KioskSession("b", null, null))),
            card.copy(fullName = "Updated", avatarUrl = "new"),
        )
        val local = refresh.finishSave(listOf(card), card.studentId, signedIn)
        val result = refresh.merge(local, fetched, pendingIds = emptySet())
        assertEquals(listOf("two", "one"), result.map { it.studentId })
        assertSame(fetched.first(), result.first())
        assertEquals(fetched.last().copy(status = signedIn.status, markedAt = signedIn.markedAt), result.last())

        val corrected = listOf(card.copy(status = AttendanceStatus.absent, absenceInformed = true))
        assertSame(corrected, KioskRefresh().merge(result, corrected, pendingIds = emptySet()))
    }

    @Test
    fun refreshKeepsNewScheduleAndServerObservationsBySessionIdInEitherOrder() {
        val a = KioskSession("a", "19:00", null)
        val b = KioskSession("b", "20:00", null)
        val original = card.copy(sessions = listOf(a, b))
        val present = a.copy(status = AttendanceStatus.present, observedMarkedAt = "2026-12-12T11:00:00.743210Z")
        val late = b.copy(status = AttendanceStatus.late, observedMarkedAt = "2026-12-12T11:00:00.743211Z")
        val saved = original.copy(status = AttendanceStatus.late, markedAt = late.observedMarkedAt, sessions = listOf(present, late))
        val endedAt = "2026-12-12T13:00:00Z"
        val remote = original.copy(sessions = listOf(b.copy(scheduleTime = "20:10", endedAt = endedAt), a))
        val expected = saved.copy(sessions = listOf(late.copy(scheduleTime = "20:10", endedAt = endedAt), present))
        for (saveFirst in listOf(true, false)) {
            val refresh = KioskRefresh()
            val result = if (saveFirst) {
                val local = refresh.finishSave(listOf(original), card.studentId, saved)
                refresh.merge(local, listOf(remote), emptySet())
            } else {
                val pending = refresh.merge(listOf(original), listOf(remote), setOf(card.studentId))
                refresh.finishSave(pending, card.studentId, saved)
            }
            assertEquals(expected, result.single())
            assertFalse(refresh.needsReload)
            val cleared = refresh.finishSave(result, card.studentId, original)
            assertEquals(remote, cleared.single())
        }
    }

    @Test
    fun latestSuccessfulChangeWinsEvenWhenClearedBackToInitialState() {
        val refresh = KioskRefresh()
        val absent = card.copy(status = AttendanceStatus.absent, absenceInformed = false, markedAt = "19:05")
        val marked = refresh.finishSave(listOf(card), card.studentId, absent)
        assertEquals(absent, marked.single())
        val cleared = refresh.finishSave(marked, card.studentId, card)
        assertEquals(card, refresh.merge(cleared, listOf(absent), emptySet()).single())
    }

    @Test
    fun removedOrReassignedStudentDoesNotInheritASavedMark() {
        val refresh = KioskRefresh()
        val local = refresh.finishSave(listOf(card), card.studentId, signedIn)
        assertEquals(emptyList<KioskEntry>(), refresh.merge(local, emptyList(), emptySet()))
        val different = card.copy(sessions = listOf(KioskSession("b", null, null)))
        assertSame(different, refresh.merge(local, listOf(different), emptySet()).single())
        assertTrue(refresh.needsReload)
        assertSame(different, refresh.finishSave(listOf(different), card.studentId, signedIn).single())
    }

    @Test
    fun refreshBeforeSaveUpdatesMetadataAndKeepsPendingCard() {
        val refresh = KioskRefresh()
        val updated = card.copy(fullName = "New", sessions = listOf(KioskSession("a", "19:00", "19:01")))
        val pending = refresh.merge(listOf(card), listOf(updated), setOf(card.studentId))
        assertEquals(updated, pending.single())
        assertEquals(
            signedIn.copy(fullName = updated.fullName, sessions = updated.sessions),
            refresh.finishSave(pending, card.studentId, signedIn).single(),
        )
    }

    @Test
    fun removedEnrollmentStaysOnlyWhileSaving() {
        val refresh = KioskRefresh()
        val pending = refresh.merge(listOf(card), emptyList(), setOf(card.studentId))
        assertEquals(listOf(card), pending)
        assertEquals(emptyList<KioskEntry>(), refresh.finishSave(pending, card.studentId, signedIn))
    }

    @Test
    fun failedWriteAllowsFreshServerMarkRegardlessOfCompletionOrder() {
        val refresh = KioskRefresh()
        val pending = refresh.merge(listOf(card), listOf(signedIn), setOf(card.studentId))
        assertEquals(card, pending.single())
        assertSame(signedIn, refresh.finishSave(pending, card.studentId, null).single())
        assertTrue(refresh.needsReload)

        val next = KioskRefresh()
        val failed = next.finishSave(listOf(card), card.studentId, null)
        assertTrue(next.needsReload)
        assertSame(signedIn, next.merge(failed, listOf(signedIn), emptySet()).single())
    }
}
