package com.example.tavattendance.screens.kiosk

import com.example.tavattendance.data.models.AttendanceStatus
import com.example.tavattendance.data.models.KioskAction
import com.example.tavattendance.data.models.KioskEntry
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

internal val KioskEntry.closedMessage: String?
    get() = when {
        !isClosed -> null
        sessions.any { it.endedAt == null } -> "A class has ended. Use an open register to make changes."
        else -> "Sign-in closed · Read only"
    }

internal fun kioskTapAction(entry: KioskEntry, isAdminMode: Boolean): KioskAction? =
    if (entry.isClosed) null else when (entry.status) {
        null -> KioskAction.SignIn
        AttendanceStatus.present -> null
        AttendanceStatus.late, AttendanceStatus.absent -> if (isAdminMode) KioskAction.MarkPresent else null
    }

// Each prompt has its own identity, even when the same card is reopened after cancellation.
internal class OnTimeChange(entry: KioskEntry) {
    val card = entry.copy(sessions = entry.sessions.toList())
}

internal class KioskCardActions(private val submit: (KioskEntry, KioskAction) -> Unit) {
    private val prompt = MutableStateFlow<OnTimeChange?>(null)
    val pendingChange = prompt.asStateFlow()

    fun request(entry: KioskEntry, action: KioskAction, isAdminMode: Boolean) {
        if (entry.isClosed || prompt.value != null || !isKioskActionAuthorized(action, isAdminMode)) return
        if (action == KioskAction.MarkPresent) {
            if (kioskTapAction(entry, isAdminMode) == action) prompt.value = OnTimeChange(entry)
        } else {
            submit(entry, action)
        }
    }

    fun dismiss(change: OnTimeChange? = prompt.value) {
        prompt.compareAndSet(change, null)
    }

    fun rosterChanged(entries: List<KioskEntry>) {
        val change = prompt.value ?: return
        if (change.card !in entries) dismiss(change)
    }

    fun confirm(change: OnTimeChange, isAdminMode: Boolean, entries: List<KioskEntry>, pendingIds: Set<String>) {
        if (!prompt.compareAndSet(change, null)) return
        val card = change.card
        if (!isAdminMode || card.studentId in pendingIds || card !in entries) return
        submit(card, KioskAction.MarkPresent)
    }
}
