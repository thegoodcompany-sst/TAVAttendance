package com.example.tavattendance.screens.kiosk

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.example.tavattendance.data.models.AttendanceStatus
import com.example.tavattendance.data.models.AttendanceStatusLabel
import com.example.tavattendance.data.models.KioskAction
import com.example.tavattendance.data.models.KioskEntry
import com.example.tavattendance.screens.attendanceTimeLabel
import java.time.ZoneId

@Composable
internal fun KioskCard(
    entry: KioskEntry,
    isPending: Boolean,
    isAdminMode: Boolean,
    onAction: (KioskAction) -> Unit
) {
    val statusColor: Color = when (entry.status) {
        AttendanceStatus.present -> Color(0xFF34C759)
        AttendanceStatus.late -> Color(0xFFFF9500)
        AttendanceStatus.absent -> Color(0xFFFF3B30)
        null -> MaterialTheme.colorScheme.onSurface.copy(alpha = 0.4f)
    }

    val statusLabel = AttendanceStatusLabel.text(entry.status, entry.absenceInformed)

    val tapAction = kioskTapAction(entry, isAdminMode)

    DropdownMenuCard(
        enabled = !isPending && !entry.isClosed,
        canTap = tapAction != null,
        onTap = { tapAction?.let(onAction) },
        contextMenuItems = if (isAdminMode && !entry.isClosed) kioskMenuItems(entry) else emptyList(),
        onMenuAction = onAction
    ) {
        Card(
            modifier = Modifier.fillMaxWidth().heightIn(min = 140.dp),
            elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)
        ) {
            Box(modifier = Modifier.fillMaxSize().padding(12.dp), contentAlignment = Alignment.Center) {
                if (isPending) {
                    CircularProgressIndicator()
                } else {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center
                    ) {
                        // A11Y-04: status indicator with contentDescription so screen readers
                        // convey meaning without relying solely on colour.
                        Surface(
                            shape = MaterialTheme.shapes.extraSmall,
                            color = statusColor,
                            modifier = Modifier
                                .size(12.dp)
                                .semantics { contentDescription = "${entry.fullName}: $statusLabel" }
                        ) {}
                        Spacer(Modifier.height(8.dp))
                        Text(
                            entry.fullName,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                            textAlign = TextAlign.Center,
                            maxLines = 2
                        )
                        Spacer(Modifier.height(4.dp))
                        Text(statusLabel, style = MaterialTheme.typography.labelSmall, color = statusColor)
                        if (entry.status != null) {
                            if (entry.markedAt != null) {
                                val zone = ZoneId.systemDefault()
                                val markedTime = remember(entry.markedAt, zone) {
                                    attendanceTimeLabel(entry.markedAt, zone)
                                }
                                markedTime?.let {
                                    Text(
                                        it,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }
                            if (tapAction == KioskAction.MarkPresent) {
                                Text(
                                    "Change to On Time…",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                        entry.closedMessage?.let {
                            Text(
                                it,
                                style = MaterialTheme.typography.labelMedium,
                                textAlign = TextAlign.Center,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun OnTimeConfirmationDialog(
    change: OnTimeChange,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
) {
    val card = change.card
    val status = AttendanceStatusLabel.text(card.status, card.absenceInformed)
    val scope = if (card.sessions.size > 1) " This change applies to all ${card.sessions.size} sessions." else ""
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Mark ${card.fullName} as On Time?") },
        text = { Text("Currently marked $status.$scope") },
        confirmButton = { Button(onClick = onConfirm) { Text("Mark as On Time") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

private fun kioskMenuItems(entry: KioskEntry) = buildList {
    if (entry.status != AttendanceStatus.late && entry.status != AttendanceStatus.absent) {
        add("Mark as Late" to KioskAction.MarkLate)
    }
    if (entry.status != null) {
        add("Clear attendance" to KioskAction.Clear)
    }
    if (entry.status != AttendanceStatus.present && entry.status != null) {
        add("Mark as On Time" to KioskAction.MarkPresent)
    }
    // Allow correcting informed/no-notice without clearing first.
    if (entry.status != AttendanceStatus.absent || entry.absenceInformed != true) {
        add("Absent — Informed" to KioskAction.MarkAbsentInformed)
    }
    if (entry.status != AttendanceStatus.absent || entry.absenceInformed != false) {
        add("Absent — Did not inform" to KioskAction.MarkAbsentNoNotice)
    }
}

// ---------------------------------------------------------------------------
// DropdownMenuCard
// ---------------------------------------------------------------------------

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun DropdownMenuCard(
    enabled: Boolean,
    canTap: Boolean,
    onTap: () -> Unit,
    contextMenuItems: List<Pair<String, KioskAction>>,
    onMenuAction: (KioskAction) -> Unit,
    content: @Composable () -> Unit
) {
    if (!enabled) {
        content()
        return
    }
    var menuExpanded by remember { mutableStateOf(false) }
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .combinedClickable(
                onClick = {
                    if (canTap) onTap()
                    else if (contextMenuItems.isNotEmpty()) menuExpanded = true
                },
                onLongClick = { if (contextMenuItems.isNotEmpty()) menuExpanded = true }
            )
    ) {
        content()
        if (contextMenuItems.isNotEmpty()) {
            DropdownMenu(expanded = menuExpanded, onDismissRequest = { menuExpanded = false }) {
                contextMenuItems.forEach { (label, action) ->
                    val destructive = action == KioskAction.MarkAbsentInformed ||
                        action == KioskAction.MarkAbsentNoNotice
                    DropdownMenuItem(
                        text = {
                            Text(
                                label,
                                color = if (destructive)
                                    MaterialTheme.colorScheme.error
                                else
                                    MaterialTheme.colorScheme.onSurface
                            )
                        },
                        onClick = { onMenuAction(action); menuExpanded = false }
                    )
                }
            }
        }
    }
}
