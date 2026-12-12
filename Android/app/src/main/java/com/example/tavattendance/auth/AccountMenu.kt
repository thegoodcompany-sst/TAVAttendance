package com.example.tavattendance.auth

import androidx.compose.foundation.layout.Box
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import com.example.tavattendance.screens.PrivacyNoticeScreen

@Composable
internal fun AccountMenu(onSignOut: () -> Unit) {
    var expanded by remember { mutableStateOf(false) }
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
                    onSignOut()
                }
            )
        }
    }

    if (showNotice) PrivacyNoticeScreen(onBack = { showNotice = false })
}
