package com.example.tavattendance.auth

import androidx.compose.foundation.layout.Box
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import com.example.tavattendance.data.store.PendingAttendanceStore
import com.example.tavattendance.screens.PrivacyNoticeScreen

@Composable
internal fun AccountMenu(onSignOut: () -> Unit) {
    val context = LocalContext.current
    val marks = remember(context) { PendingAttendanceStore(context) }
    var expanded by remember { mutableStateOf(false) }
    var confirmingSignOut by remember { mutableStateOf(false) }
    var showNotice by rememberSaveable { mutableStateOf(false) }

    Box {
        TextButton(onClick = { expanded = true }) { Text("Account") }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            DropdownMenuItem(
                text = { Text("Privacy Notice") },
                onClick = {
                    expanded = false
                    showNotice = true
                }
            )
            BiometricMenuItem(onDismiss = { expanded = false })
            DropdownMenuItem(
                text = { Text("Sign Out") },
                onClick = {
                    expanded = false
                    if (marks.mayHaveUnsyncedMarks()) confirmingSignOut = true else onSignOut()
                }
            )
        }
    }

    if (showNotice) PrivacyNoticeScreen(onBack = { showNotice = false })
    if (confirmingSignOut) {
        ConfirmSignOut(onCancel = { confirmingSignOut = false }, onSignOut = onSignOut)
    }
}

@Composable
internal fun ConfirmSignOut(onCancel: () -> Unit, onSignOut: () -> Unit) {
    AlertDialog(
        onDismissRequest = onCancel,
        title = { Text("Sign out of this device?") },
        text = { Text("Signing out removes any unsynced marks. To keep them, cancel and sync attendance first.") },
        dismissButton = { TextButton(onClick = onCancel) { Text("Cancel") } },
        confirmButton = {
            TextButton(onClick = onSignOut) {
                Text("Sign Out and Remove Marks", color = MaterialTheme.colorScheme.error)
            }
        },
    )
}
