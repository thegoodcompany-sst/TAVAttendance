package com.example.tavattendance

import com.example.tavattendance.data.models.AttendanceStatus
import com.example.tavattendance.data.models.KioskAction
import com.example.tavattendance.data.models.KioskEntry
import com.example.tavattendance.data.models.KioskSession
import com.example.tavattendance.screens.kiosk.KioskCardActions
import com.example.tavattendance.screens.kiosk.closedMessage
import com.example.tavattendance.screens.kiosk.kioskTapAction
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class KioskCardActionsTest {
    private val late = KioskEntry(
        "one", "One", AttendanceStatus.late,
        listOf(KioskSession("a", null, null), KioskSession("b", null, null)),
        markedAt = "19:10",
    )
    private val saves = mutableListOf<Pair<KioskEntry, KioskAction>>()
    private val actions = KioskCardActions { card, action -> saves.add(card to action) }

    private fun open() = run {
        actions.request(late, KioskAction.MarkPresent, isAdminMode = true)
        checkNotNull(actions.pendingChange.value)
    }

    @Test
    fun closedCardsNeverOfferSignInOrAdminOverrides() {
        val ended = late.sessions.last().copy(endedAt = "2026-12-12T13:00:00Z")
        val mixed = late.copy(sessions = listOf(late.sessions.first(), ended))
        val closed = late.copy(sessions = listOf(ended))
        assertNull(late.closedMessage)
        assertEquals("A class has ended. Use an open register to make changes.", mixed.closedMessage)
        assertEquals("Sign-in closed · Read only", closed.closedMessage)
        open()
        actions.rosterChanged(listOf(mixed))
        assertNull(actions.pendingChange.value)
        for (card in listOf(mixed, closed)) {
            assertNull(kioskTapAction(card.copy(status = null), false))
            assertNull(kioskTapAction(card, true))
            for (action in KioskAction.entries) actions.request(card, action, isAdminMode = true)
            assertNull(actions.pendingChange.value)
        }
        assertTrue(saves.isEmpty())
    }

    @Test
    fun onlyAnUnmarkedCardSignsInImmediately() {
        val unmarked = late.copy(status = null, markedAt = null)
        actions.request(unmarked, checkNotNull(kioskTapAction(unmarked, false)), isAdminMode = false)
        assertEquals(listOf(unmarked to KioskAction.SignIn), saves)
        assertNull(actions.pendingChange.value)
        AttendanceStatus.entries.forEach { assertNull(kioskTapAction(late.copy(status = it), false)) }
        assertNull(kioskTapAction(late.copy(status = AttendanceStatus.present), true))
        actions.request(late, KioskAction.MarkPresent, isAdminMode = false)
        assertNull(actions.pendingChange.value)
        assertEquals(1, saves.size)
    }

    @Test
    fun adminTapWaitsForConfirmationAndAppliesOnceToTheReviewedSessions() {
        for (card in listOf(late, late.copy(status = AttendanceStatus.absent, absenceInformed = false))) {
            actions.request(card, checkNotNull(kioskTapAction(card, true)), isAdminMode = true)
            assertTrue(saves.isEmpty())
            val change = checkNotNull(actions.pendingChange.value)
            assertEquals(card, change.card)
            actions.rosterChanged(listOf(card.copy()))
            repeat(2) { actions.confirm(change, true, listOf(card), emptySet()) }
            assertEquals(listOf(card to KioskAction.MarkPresent), saves)
            assertNull(actions.pendingChange.value)
            saves.clear()
        }
    }

    @Test
    fun cancelledMenuActionCannotConfirmOrDismissAReopenedPrompt() {
        val old = open()
        actions.dismiss(old)
        val current = open()
        actions.dismiss(old)
        actions.confirm(old, true, listOf(late), emptySet())
        assertSame(current, actions.pendingChange.value)
        actions.dismiss()
        actions.confirm(current, true, listOf(late), emptySet())
        assertTrue(saves.isEmpty())
        assertNull(actions.pendingChange.value)
    }

    @Test
    fun refreshInvalidatesThePromptEvenIfTheOldCardReturns() {
        for (entries in listOf(
            emptyList(),
            listOf(late.copy(status = AttendanceStatus.absent)),
            listOf(late.copy(markedAt = "19:11")),
            listOf(late.copy(sessions = late.sessions.take(1))),
            listOf(late.copy(sessions = late.sessions.map { it.copy(observedMarkedAt = "19:06") })),
            listOf(late.copy(studentId = "two")),
        )) {
            val change = open()
            actions.rosterChanged(entries)
            assertNull(actions.pendingChange.value)
            actions.confirm(change, true, listOf(late), emptySet())
        }
        assertTrue(saves.isEmpty())
    }

    @Test
    fun confirmationRechecksAuthorizationPendingWritesAndCurrentRoster() {
        actions.confirm(open(), false, listOf(late), emptySet())
        actions.confirm(open(), true, listOf(late), setOf(late.studentId))
        val change = open()
        late.markedAt = "19:22"
        actions.confirm(change, true, listOf(late), emptySet())
        assertTrue(saves.isEmpty())
        assertNull(actions.pendingChange.value)
    }
}
