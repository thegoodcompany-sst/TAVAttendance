package com.example.tavattendance

import android.app.Application
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.example.tavattendance.auth.AccountMenu
import com.example.tavattendance.auth.BiometricGateContent
import com.example.tavattendance.auth.BiometricPrefs
import com.example.tavattendance.auth.unlockMethods
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class BiometricGateTest {
    @get:Rule val compose = createComposeRule()
    private val account = mutableStateOf("first")
    private val callbacks = mutableListOf<(Boolean) -> Unit>()
    private class TestOwner : LifecycleOwner {
        override val lifecycle = LifecycleRegistry(this)
    }
    private var owner = TestOwner()
    private var cancellations = 0
    private var signOuts = 0

    private fun showGate(enabled: Boolean = true): StateRestorationTester {
        BiometricPrefs.setEnabled(RuntimeEnvironment.getApplication(), enabled)
        compose.runOnUiThread { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        val restoration = StateRestorationTester(compose)
        restoration.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                BiometricGateContent(account.value, onSignOut = { signOuts++ }, prompt = { callback ->
                    callbacks += callback
                    { cancellations++ }
                }) {
                    val route = rememberSaveable { mutableStateOf("Classes") }
                    Text("Protected")
                    Button(onClick = { route.value = "Kiosk" }) { Text(route.value) }
                }
            }
        }
        return restoration
    }

    @Test
    fun promptOnlyOffersTheDeviceCredentialWhenSupported() {
        for (api in 26..29) assertEquals(BIOMETRIC_STRONG, unlockMethods(api))
        for (api in 30..36) assertEquals(BIOMETRIC_STRONG or DEVICE_CREDENTIAL, unlockMethods(api))
    }

    @Test
    fun unsupportedLegacyUnlockIsResetOnlyAfterVerifiedSignOut() {
        val context = RuntimeEnvironment.getApplication()
        BiometricPrefs.setEnabled(context, true)
        BiometricPrefs.afterSignOut(context, false) { BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE }
        assertEquals(true, BiometricPrefs.isEnabled(context))
        for (status in listOf(BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE, BiometricManager.BIOMETRIC_SUCCESS)) {
            BiometricPrefs.afterSignOut(context, true) { status }
            assertEquals(true, BiometricPrefs.isEnabled(context))
        }
        for (status in listOf(BiometricManager.BIOMETRIC_ERROR_UNSUPPORTED,
            BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE, BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED)) {
            BiometricPrefs.setEnabled(context, true)
            BiometricPrefs.afterSignOut(context, true) { status }
            assertEquals(false, BiometricPrefs.isEnabled(context))
        }
    }

    @Test
    fun rotationRestoresTheRouteForTheCurrentAccountOnly() {
        val restoration = showGate(enabled = false)
        compose.onNodeWithText("Classes").performClick()
        compose.runOnIdle {
            owner = TestOwner().apply { lifecycle.currentState = Lifecycle.State.RESUMED }
        }
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithText("Kiosk").assertExists()
        compose.runOnIdle { account.value = "second" }
        compose.onNodeWithText("Classes").assertExists()
    }

    @Test
    fun foregroundRequiresAuthenticationBeforeRestoringTheRoute() {
        showGate()
        compose.runOnIdle { callbacks.single()(true) }
        compose.onNodeWithText("Classes").performClick()
        compose.runOnIdle { owner.lifecycle.currentState = Lifecycle.State.CREATED }
        compose.onNodeWithText("Kiosk").assertDoesNotExist()
        compose.runOnIdle { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
        compose.onNodeWithText("Kiosk").assertDoesNotExist()
        compose.runOnIdle { callbacks[1](true) }
        compose.onNodeWithText("Kiosk").assertExists()
    }

    @Test
    fun restorationAndAccountSwitchBothRequireFreshAuthentication() {
        val restoration = showGate()
        compose.runOnIdle { callbacks.single()(true) }
        compose.onNodeWithText("Protected").assertIsDisplayed()
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithText("Protected").assertDoesNotExist()
        compose.runOnIdle { account.value = "second" }
        compose.runOnIdle {
            assertEquals(1, cancellations)
            callbacks[1](true)
        }
        compose.onNodeWithText("Protected").assertDoesNotExist()
        compose.runOnIdle { callbacks[2](true) }
        compose.onNodeWithText("Protected").assertIsDisplayed()
        compose.runOnIdle { account.value = "first" }
        compose.onNodeWithText("Protected").assertDoesNotExist()
    }

    @Test
    fun dismissalAllowsRetryAndSignOutInvalidatesPendingSuccess() {
        showGate()
        compose.onNodeWithText("Unlock").assertIsNotEnabled()
        compose.runOnIdle { callbacks.single()(false) }
        compose.onNodeWithText("Unlock").assertIsEnabled().performClick()
        compose.runOnIdle { callbacks.first()(true) }
        compose.onNodeWithText("Protected").assertDoesNotExist()
        compose.onNodeWithText("Sign Out").performClick()
        compose.runOnIdle {
            assertEquals(0, signOuts)
            assertEquals(1, cancellations)
            callbacks[1](true)
        }
        compose.onNodeWithText("Protected").assertDoesNotExist()
        compose.onNodeWithText("Cancel").performClick()
        compose.onNodeWithText("Unlock").assertIsEnabled()
        compose.onNodeWithText("Sign Out").performClick()
        compose.onNodeWithText("Sign Out and Remove Marks").performClick()
        compose.runOnIdle { assertEquals(1, signOuts) }
    }

    @Test
    fun accountMenuWarnsBeforeDiscardingAnUnreadableQueue() {
        val prefs = RuntimeEnvironment.getApplication().getSharedPreferences("pending_attendance", 0)
        prefs.edit().putString("records", "unreadable").apply()
        compose.setContent { AccountMenu { signOuts++ } }
        compose.onNodeWithText("Account").performClick()
        compose.onNodeWithText("Sign Out").performClick()
        compose.onNodeWithText("Cancel").performClick()
        compose.runOnIdle {
            assertEquals(0, signOuts)
            assertEquals("unreadable", prefs.getString("records", null))
            prefs.edit().remove("records").apply()
        }
        compose.onNodeWithText("Account").performClick()
        compose.onNodeWithText("Sign Out").performClick()
        compose.runOnIdle { assertEquals(1, signOuts) }
    }

    @Test
    fun backgroundRevokesBothAnUnfinishedPromptAndAnExistingGrant() {
        showGate()
        compose.runOnIdle {
            owner.lifecycle.currentState = Lifecycle.State.CREATED
            assertEquals(1, cancellations)
            owner.lifecycle.currentState = Lifecycle.State.RESUMED
        }
        compose.onNodeWithText("Unlock").assertIsEnabled().performClick()
        compose.runOnIdle { callbacks.first()(true) }
        compose.onNodeWithText("Protected").assertDoesNotExist()
        compose.runOnIdle { callbacks[1](true) }
        compose.onNodeWithText("Protected").assertIsDisplayed()
        compose.runOnIdle { owner.lifecycle.currentState = Lifecycle.State.CREATED }
        compose.onNodeWithText("Protected").assertDoesNotExist()
    }

    @Test
    fun optInTakesEffectOnNextForeground() {
        showGate(enabled = false)
        compose.onNodeWithText("Protected").assertIsDisplayed()
        compose.runOnIdle {
            assertEquals(0, callbacks.size)
            BiometricPrefs.setEnabled(RuntimeEnvironment.getApplication(), true)
            owner.lifecycle.currentState = Lifecycle.State.CREATED
            owner.lifecycle.currentState = Lifecycle.State.RESUMED
        }
        compose.onNodeWithText("Protected").assertDoesNotExist()
        compose.runOnIdle { assertEquals(1, callbacks.size) }
    }
}
