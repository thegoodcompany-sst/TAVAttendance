package com.example.tavattendance.screens

import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.text.style.TextAlign
import com.example.tavattendance.auth.AccountAccessLayout

@Composable
fun ArrivalStationLockedScreen(onSignOut: () -> Unit) {
    AccountAccessLayout {
        Text(
            text = "Arrival station account",
            style = MaterialTheme.typography.headlineSmall,
            textAlign = TextAlign.Center,
        )
        Text(
            text = "This login belongs on the Linux arrival box, not this phone. Sign out and use a staff account.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Button(onClick = onSignOut) {
            Text("Sign out")
        }
    }
}
