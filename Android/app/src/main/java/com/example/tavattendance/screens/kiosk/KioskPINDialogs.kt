package com.example.tavattendance.screens.kiosk

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun KioskSettingsSheet(vm: GlobalKioskViewModel, onDismiss: () -> Unit) {
    val pinConfigured by vm.pinConfigured.collectAsState()
    var showPinSetup by remember { mutableStateOf(false) }
    var removing by remember { mutableStateOf(false) }
    var removeFailed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(modifier = Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
            Text("Kiosk Settings", style = MaterialTheme.typography.titleLarge)
            Spacer(Modifier.height(16.dp))

            if (!pinConfigured) {
                Text("No PIN set — kiosk is always in admin mode", color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.height(8.dp))
                OutlinedButton(onClick = { showPinSetup = true }, modifier = Modifier.fillMaxWidth()) {
                    Text("Set Kiosk PIN…")
                }
            } else {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Surface(shape = MaterialTheme.shapes.extraSmall, color = Color(0xFF34C759), modifier = Modifier.size(10.dp)) {}
                    Spacer(Modifier.width(8.dp))
                    Text("PIN configured")
                }
                Spacer(Modifier.height(8.dp))
                OutlinedButton(enabled = !removing, onClick = { showPinSetup = true }, modifier = Modifier.fillMaxWidth()) {
                    Text("Change PIN…")
                }
                Spacer(Modifier.height(4.dp))
                Button(enabled = !removing, onClick = { vm.lockKiosk(); onDismiss() }, modifier = Modifier.fillMaxWidth()) {
                    Text("Lock Kiosk Now")
                }
                Spacer(Modifier.height(4.dp))
                OutlinedButton(
                    enabled = !removing,
                    onClick = {
                        if (!removing) {
                            removing = true
                            removeFailed = false
                            scope.launch {
                                if (vm.changePin(null)) onDismiss() else removeFailed = true
                                removing = false
                            }
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error)
                ) {
                    Text(if (removing) "Removing PIN…" else "Remove PIN")
                }
                if (removeFailed) Text("Could not remove PIN. Try again.", color = MaterialTheme.colorScheme.error)
            }
            Spacer(Modifier.height(32.dp))
        }
    }

    if (showPinSetup) {
        PinSetupDialog(
            onDismiss = { showPinSetup = false },
            onSave = { pin -> vm.changePin(pin) }
        )
    }
}

// ---------------------------------------------------------------------------
// PIN setup dialog
// ---------------------------------------------------------------------------

@Composable
internal fun PinSetupDialog(onDismiss: () -> Unit, onSave: suspend (String) -> Boolean) {
    val scope = rememberCoroutineScope()
    var saving by remember { mutableStateOf(false) }
    var firstPin by remember { mutableStateOf("") }
    var secondPin by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    val confirming = firstPin.length == 4

    PinDialog(
        title = when {
            saving -> "Saving PIN…"
            confirming -> "Confirm PIN"
            else -> "Enter new PIN"
        },
        error = error,
        onDismiss = onDismiss,
        canCancel = !saving
    ) {
        PinProgress(if (confirming) secondPin.length else firstPin.length)
        NumberPad(
            enabled = !saving,
            onDigit = { digit ->
                error = ""
                if (firstPin.length < 4) {
                    firstPin += digit
                } else if (secondPin.length < 4) {
                    secondPin += digit
                    if (secondPin.length == 4) {
                        if (firstPin == secondPin) {
                            val pin = firstPin
                            saving = true
                            scope.launch {
                                if (onSave(pin)) onDismiss()
                                else {
                                    firstPin = ""
                                    secondPin = ""
                                    error = "Could not save PIN. Try again."
                                    saving = false
                                }
                            }
                        } else {
                            error = "PINs don't match. Try again."
                            firstPin = ""
                            secondPin = ""
                        }
                    }
                }
            },
            onDelete = {
                if (saving) return@NumberPad
                error = ""
                if (secondPin.isEmpty()) firstPin = firstPin.dropLast(1)
                else secondPin = secondPin.dropLast(1)
            }
        )
    }
}

// ---------------------------------------------------------------------------
// PIN unlock overlay  (SEC-02: reads/writes lockout state from ViewModel prefs)
// ---------------------------------------------------------------------------

@Composable
internal fun PinUnlockOverlay(
    lockedUntil: StateFlow<Long>,
    onDismiss: () -> Unit,
    onAttempt: suspend (String) -> KioskUnlockResult,
) {
    val scope = rememberCoroutineScope()
    var checking by remember { mutableStateOf(false) }
    val lockedUntilVal by lockedUntil.collectAsState()

    var entered by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    var secondsRemaining by remember { mutableIntStateOf(0) }

    // Restart the countdown whenever a failed attempt establishes a new window.
    // Keying this effect to Unit would retain the pre-attempt timestamp and
    // overwrite the new countdown with stale state.
    LaunchedEffect(lockedUntilVal) {
        while (true) {
            val remainingMillis = lockedUntilVal - System.currentTimeMillis()
            val remainingSeconds = remainingMillis / 1_000L +
                if (remainingMillis > 0 && remainingMillis % 1_000L != 0L) 1L else 0L
            secondsRemaining = remainingSeconds.coerceIn(0L, Int.MAX_VALUE.toLong()).toInt()
            if (remainingMillis <= 0) break
            kotlinx.coroutines.delay(1_000)
        }
    }

    val isLockedOut = secondsRemaining > 0 || System.currentTimeMillis() < lockedUntilVal
    PinDialog(
        title = when {
            isLockedOut -> "Too many attempts"
            checking -> "Checking PIN…"
            else -> "Enter PIN to unlock"
        },
        error = error,
        onDismiss = onDismiss,
        dismissible = false
    ) {
        if (isLockedOut) {
            Text(
                "Try again in ${secondsRemaining}s",
                style = MaterialTheme.typography.titleLarge,
                textAlign = TextAlign.Center
            )
        } else {
            PinProgress(entered.length)
            NumberPad(
                enabled = !checking,
                onDigit = { d ->
                    if (!checking && System.currentTimeMillis() >= lockedUntilVal && entered.length < 4) {
                        error = ""
                        entered += d
                        if (entered.length == 4) {
                            val pin = entered
                            checking = true
                            scope.launch {
                                when (val result = onAttempt(pin)) {
                                    KioskUnlockResult.Unlocked -> onDismiss()
                                    is KioskUnlockResult.IncorrectPin -> {
                                        val left = result.attemptsRemaining
                                        error = "Incorrect PIN — $left attempt${if (left == 1) "" else "s"} left"
                                    }
                                    is KioskUnlockResult.LockedOut -> Unit
                                    KioskUnlockResult.NotConfigured -> error = "No kiosk PIN is configured"
                                    KioskUnlockResult.Unavailable -> error = "Could not check PIN. Try again."
                                }
                                entered = ""
                                checking = false
                            }
                        }
                    }
                },
                onDelete = { if (!checking) entered = entered.dropLast(1) }
            )
        }
    }
}

@Composable
private fun PinDialog(
    title: String,
    error: String,
    onDismiss: () -> Unit,
    dismissible: Boolean = true,
    canCancel: Boolean = true,
    content: @Composable () -> Unit
) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            dismissOnBackPress = dismissible && canCancel,
            dismissOnClickOutside = dismissible && canCancel,
            usePlatformDefaultWidth = false
        )
    ) {
        Surface(
            modifier = Modifier.widthIn(max = 360.dp).fillMaxWidth().padding(12.dp),
            shape = MaterialTheme.shapes.extraLarge,
            color = MaterialTheme.colorScheme.surfaceContainerHigh
        ) {
            val scroll = rememberScrollState()
            LaunchedEffect(title) { scroll.scrollTo(0) }
            Column(
                modifier = Modifier.verticalScroll(scroll).padding(16.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Text(
                    title,
                    style = MaterialTheme.typography.titleLarge,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.semantics {
                        heading()
                        liveRegion = LiveRegionMode.Polite
                    }
                )
                if (error.isNotEmpty()) {
                    LaunchedEffect(error) { scroll.scrollTo(0) }
                    Text(
                        error,
                        color = MaterialTheme.colorScheme.error,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
                    )
                }
                content()
                TextButton(onClick = onDismiss, enabled = canCancel) { Text("Cancel") }
            }
        }
    }
}

@Composable
private fun PinProgress(count: Int) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        modifier = Modifier.semantics {
            contentDescription = "$count of 4 PIN digits entered"
            liveRegion = LiveRegionMode.Polite
        }
    ) {
        repeat(4) { index ->
            Surface(
                shape = MaterialTheme.shapes.extraSmall,
                color = if (count > index) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                modifier = Modifier.size(18.dp)
            ) {}
        }
    }
}

@Composable
private fun NumberPad(enabled: Boolean, onDigit: (String) -> Unit, onDelete: () -> Unit) {
    Column(
        modifier = Modifier.widthIn(max = 232.dp).fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        listOf("123", "456", "789", " 0⌫").forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                row.forEach { key ->
                    val modifier = Modifier.weight(1f).heightIn(min = 56.dp)
                    if (key == ' ') {
                        Spacer(modifier)
                    } else {
                        FilledTonalButton(
                            enabled = enabled,
                            onClick = { if (key == '⌫') onDelete() else onDigit(key.toString()) },
                            modifier = modifier,
                            contentPadding = PaddingValues(0.dp)
                        ) {
                            Text(
                                key.toString(),
                                style = MaterialTheme.typography.headlineMedium,
                                modifier = if (key == '⌫') Modifier.clearAndSetSemantics {
                                    contentDescription = "Delete last digit"
                                } else Modifier
                            )
                        }
                    }
                }
            }
        }
    }
}
