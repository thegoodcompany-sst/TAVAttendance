package com.example.tavattendance

import com.example.tavattendance.data.models.Dismissal
import com.example.tavattendance.data.service.AttendanceService
import com.example.tavattendance.screens.ParentDashboardRows
import com.example.tavattendance.screens.ParentDismissalVisibility
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

/**
 * Unit tests for the safely-home filter (migration 030, flag `push_notifications`):
 * only dismissals with a dismissal time and no confirmation yet show the
 * "Mark safely home" card. Pure function, runs on the host JVM.
 */
class SafelyHomeTest {

    private fun dismissal(id: String, dismissedAt: String?, safelyHomeAt: String?) =
        Dismissal(id = id, studentId = "s-$id", dismissedAt = dismissedAt, safelyHomeAt = safelyHomeAt)

    @Test
    fun unconfirmedDismissal_isAwaiting() {
        val d = dismissal("1", "2026-07-13T09:00:00+00:00", null)
        assertEquals(listOf(d), AttendanceService.awaitingSafelyHome(listOf(d)))
    }

    @Test
    fun confirmedDismissal_isExcluded() {
        val d = dismissal("1", "2026-07-13T09:00:00+00:00", "2026-07-13T09:30:00+00:00")
        assertTrue(AttendanceService.awaitingSafelyHome(listOf(d)).isEmpty())
    }

    @Test
    fun dismissalWithoutTimestamp_isExcluded() {
        val d = dismissal("1", null, null)
        assertTrue(AttendanceService.awaitingSafelyHome(listOf(d)).isEmpty())
    }

    @Test
    fun mixedList_keepsOnlyUnconfirmed() {
        val awaiting = dismissal("1", "2026-07-13T09:00:00+00:00", null)
        val confirmed = dismissal("2", "2026-07-13T09:00:00+00:00", "2026-07-13T10:00:00+00:00")
        assertEquals(listOf(awaiting), AttendanceService.awaitingSafelyHome(listOf(confirmed, awaiting)))
    }

    @Test
    fun pushNotificationsDisabled_hidesAllDismissals() {
        val awaiting = dismissal("1", "2026-07-13T09:00:00+00:00", null)
        assertTrue(ParentDismissalVisibility.visible(false, listOf(awaiting)).isEmpty())
    }

    @Test
    fun childrenReadyBeforeDismissalFailureAndEmptyRetry() = runBlocking {
        val children = ParentDashboardRows<String>()
        val dismissals = ParentDashboardRows<String>()
        val finish = CompletableDeferred<Unit>()
        val pending = launch(start = CoroutineStart.UNDISPATCHED) {
            dismissals.load({ true }) {
                finish.await()
                error("offline")
            }
        }
        children.load({ true }) { listOf("child") }
        assertEquals(listOf("child"), children.rows)
        assertTrue(pending.isActive)
        finish.complete(Unit)
        pending.join()
        assertTrue(dismissals.failed)
        assertNull(dismissals.rows)
        dismissals.load({ true }) { emptyList() }
        assertFalse(dismissals.failed)
        assertEquals(emptyList<String>(), dismissals.rows)
        assertEquals(listOf("child"), children.rows)
    }

    @Test
    fun cancelledDisabledOrSupersededResultsAreDiscarded() = runBlocking {
        val request = ParentDashboardRows<String>()
        var active = true
        request.load({ active }) { active = false; listOf("previous account") }
        request.load({ active }) { fail("Disabled request started"); emptyList() }
        assertNull(request.rows)
        launch {
            request.load({ true }) { currentCoroutineContext().cancel(); listOf("cancelled") }
        }.join()
        assertNull(request.rows)
        request.load({ true }) {
            request.load({ true }) { listOf("new") }
            error("old request failed")
        }
        assertEquals(listOf("new"), request.rows)
        assertFalse(request.failed)
    }

    @Test
    fun slowRefreshCannotRestoreConfirmedDismissal() {
        val first = dismissal("1", "2026-07-13T09:00:00+00:00", null)
        val other = first.copy(id = "2")
        assertEquals(listOf(other), ParentDismissalVisibility.visible(true, listOf(first, other), setOf(first.id)))
    }
}
