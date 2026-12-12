package com.example.tavattendance.auth

import android.content.Context
import android.content.ContextWrapper
import android.os.Build
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.fragment.app.Fragment
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner

object BiometricPrefs {
    private const val KEY = "biometric_unlock"

    private fun prefs(context: Context) =
        context.getSharedPreferences("biometric", Context.MODE_PRIVATE)

    fun isEnabled(context: Context) = prefs(context).getBoolean(KEY, false)

    fun setEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit { putBoolean(KEY, enabled) }
    }

    private fun availability(context: Context) =
        BiometricManager.from(context).canAuthenticate(unlockMethods(Build.VERSION.SDK_INT))

    fun isAvailable(context: Context) = availability(context) == BiometricManager.BIOMETRIC_SUCCESS

    internal fun afterSignOut(context: Context, sessionCleared: Boolean, status: () -> Int = { availability(context) }) {
        if (!sessionCleared || !isEnabled(context)) return
        when (status()) {
            BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE,
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED,
            BiometricManager.BIOMETRIC_ERROR_UNSUPPORTED -> setEnabled(context, false)
        }
    }
}

// Only Android 11+ supports the combined prompt without launching a separate activity.
internal fun unlockMethods(api: Int) =
    if (api >= Build.VERSION_CODES.R) BIOMETRIC_STRONG or DEVICE_CREDENTIAL else BIOMETRIC_STRONG

private tailrec fun Context.fragmentActivityOrNull(): FragmentActivity? = when (this) {
    is FragmentActivity -> this
    is ContextWrapper -> baseContext.fragmentActivityOrNull()
    else -> null
}

private const val PROMPT_HOST = "tava.biometric"

private fun showBiometricPrompt(
    activity: FragmentActivity,
    title: String,
    onResult: (Boolean) -> Unit,
): () -> Unit {
    val manager = activity.supportFragmentManager
    if (manager.isStateSaved || !BiometricPrefs.isAvailable(activity)) {
        onResult(false)
        return {}
    }
    // AndroidX shares the latest callback across all prompts on one host. Give
    // each request its own host so a previous request cannot answer a new one.
    val host = Fragment()
    manager.beginTransaction().apply {
        manager.findFragmentByTag(PROMPT_HOST)?.let { remove(it) }
        add(host, PROMPT_HOST)
    }.commitNow()
    var active = true
    fun finish(granted: Boolean) {
        if (!active) return
        active = false
        manager.beginTransaction().remove(host).commitAllowingStateLoss()
        onResult(granted)
    }
    val prompt = BiometricPrompt(
        host,
        ContextCompat.getMainExecutor(activity),
        object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                finish(true)
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                finish(false)
            }
        }
    )
    val methods = unlockMethods(Build.VERSION.SDK_INT)
    val info = BiometricPrompt.PromptInfo.Builder()
        .setTitle(title)
        .setAllowedAuthenticators(methods)
        .apply { if (methods == BIOMETRIC_STRONG) setNegativeButtonText("Cancel") }
        .build()
    prompt.authenticate(info)
    return {
        if (active) {
            finish(false)
            prompt.cancelAuthentication()
        }
    }
}

@Composable
internal fun BiometricMenuItem(onDismiss: () -> Unit) {
    val context = LocalContext.current
    if (!BiometricPrefs.isAvailable(context)) return
    val activity = context.fragmentActivityOrNull() ?: return
    val enabled = BiometricPrefs.isEnabled(context)
    DropdownMenuItem(
        text = { Text(if (enabled) "Disable biometric unlock" else "Enable biometric unlock") },
        onClick = {
            onDismiss()
            if (enabled) {
                BiometricPrefs.setEnabled(context, false)
            } else {
                showBiometricPrompt(activity, "Enable biometric unlock") { granted ->
                    if (granted) BiometricPrefs.setEnabled(context, true)
                }
            }
        }
    )
}

@Composable
fun BiometricGate(accountId: String, onSignOut: () -> Unit, content: @Composable () -> Unit) {
    val context = LocalContext.current
    val activity = context.fragmentActivityOrNull()
    if (activity == null) {
        if (BiometricPrefs.isEnabled(context)) {
            LaunchedEffect(accountId) { onSignOut() }
        } else {
            content()
        }
        return
    }
    BiometricGateContent(accountId, onSignOut, { callback ->
        showBiometricPrompt(activity, "Unlock TAVA Attendance", callback)
    }, content)
}

private class DeviceAccess {
    var unlocked by mutableStateOf(false)
        private set
    private var request by mutableStateOf<Any?>(null)
    private var cancel: (() -> Unit)? = null
    val pending get() = request != null

    fun unlock(prompt: ((Boolean) -> Unit) -> (() -> Unit)) {
        if (pending || unlocked) return
        val attempt = Any()
        request = attempt
        val dismiss = prompt { granted ->
            if (request === attempt) {
                request = null
                cancel = null
                unlocked = granted
            }
        }
        if (request === attempt) cancel = dismiss
    }

    fun lock() {
        request = null
        unlocked = false
        cancel?.invoke()
        cancel = null
    }
}

@Composable
internal fun BiometricGateContent(
    accountId: String,
    onSignOut: () -> Unit,
    prompt: ((Boolean) -> Unit) -> (() -> Unit),
    content: @Composable () -> Unit,
) = key(accountId) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val lifecycle = owner.lifecycle
    val screens = rememberSaveableStateHolder()
    val access = remember(owner) { DeviceAccess() }
    var enabled by remember(owner) { mutableStateOf(BiometricPrefs.isEnabled(context)) }
    var confirmingSignOut by remember(owner) { mutableStateOf(false) }
    var signingOut by remember { mutableStateOf(false) }

    DisposableEffect(owner) {
        var promptOnStart = true
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> if (promptOnStart && enabled && !signingOut && !confirmingSignOut) {
                    access.unlock(prompt)
                }
                Lifecycle.Event.ON_STOP -> {
                    // An interrupted prompt needs a deliberate retry.
                    promptOnStart = !access.pending
                    access.lock()
                    // The account menu can change the preference while content is visible.
                    enabled = BiometricPrefs.isEnabled(context)
                }
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            access.lock()
        }
    }

    if (!enabled || access.unlocked) {
        screens.SaveableStateProvider(accountId, content)
    } else {
        Surface(modifier = Modifier.fillMaxSize()) {
            AccountAccessLayout {
                Text("TAVA Attendance", style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
                if (!signingOut && !access.pending && !BiometricPrefs.isAvailable(context)) {
                    val advice = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        "Check your screen lock or biometrics in device settings, then try again."
                    } else {
                        "Check that a supported biometric is set up in device settings, then try again."
                    }
                    Text(advice, textAlign = TextAlign.Center)
                    Text("If this device no longer supports unlock, sign out and sign in with your password.",
                        style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
                }
                Button(enabled = !access.pending && !signingOut, onClick = {
                    if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) access.unlock(prompt)
                }) {
                    Text("Unlock")
                }
                TextButton(enabled = !signingOut, onClick = {
                    access.lock()
                    confirmingSignOut = true
                }) { Text("Sign Out") }
            }
        }
        if (confirmingSignOut) {
            ConfirmSignOut(onCancel = { confirmingSignOut = false }, onSignOut = {
                confirmingSignOut = false
                signingOut = true
                onSignOut()
            })
        }
    }
}
