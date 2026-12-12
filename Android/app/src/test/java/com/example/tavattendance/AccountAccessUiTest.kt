package com.example.tavattendance

import android.app.Application
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.dp
import com.example.tavattendance.auth.LoginForm
import com.example.tavattendance.screens.kiosk.KioskUnlockResult
import com.example.tavattendance.screens.kiosk.PinSetupDialog
import com.example.tavattendance.screens.kiosk.PinUnlockOverlay
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35], qualifiers = "w568dp-h320dp-land-mdpi", fontScale = 2f)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AccountAccessUiTest {
    @get:Rule val compose = createComposeRule()

    private fun SemanticsNodeInteraction.reachable(): SemanticsNodeInteraction {
        performScrollTo().assertIsDisplayed().assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
        val node = fetchSemanticsNode()
        assertEquals(node.size.width.toFloat(), node.boundsInRoot.width, 1f)
        assertEquals(node.size.height.toFloat(), node.boundsInRoot.height, 1f)
        return this
    }

    @Test
    fun loginSurvivesResizingButRestoresOnlyEmailAfterRecreation() {
        val restoration = StateRestorationTester(compose)
        val width = mutableStateOf(568.dp)
        val busy = mutableStateOf(false)
        var submissions = 0
        restoration.setContent {
            Box(Modifier.width(width.value)) {
                LoginForm(authError = "Please try again.", isLoading = busy.value) { email, entered ->
                    assertEquals("test@example.invalid", email)
                    assertEquals("sample", entered)
                    submissions++
                    busy.value = true
                }
            }
        }
        val secret = SemanticsMatcher.keyIsDefined(SemanticsProperties.Password)
        val email = compose.onNode(hasSetTextAction() and !secret)
        val passwordField = compose.onNode(hasSetTextAction() and secret)
        val submit = compose.onNodeWithText("Sign In")
        email.reachable().performTextInput("test@example.invalid")
        passwordField.reachable().performClick().performImeAction()
        submit.reachable().assertIsNotEnabled()
        assertEquals(0, submissions)
        passwordField.reachable().performTextInput("sample")
        compose.runOnIdle { width.value = 320.dp }
        submit.reachable().assertIsEnabled().performClick()
        passwordField.reachable().performClick().performImeAction()
        compose.onNodeWithText("Privacy Notice").reachable()
        assertEquals(1, submissions)

        compose.runOnIdle { busy.value = false }
        restoration.emulateSavedInstanceStateRestore()
        email.assertTextContains("test@example.invalid")
        submit.reachable().assertIsNotEnabled()
        assertEquals(1, submissions)
    }

    @Test
    fun unlockDropsPartialEntryAndShowsFailureAfterFourDigits() {
        val restoration = StateRestorationTester(compose)
        val lockout = MutableStateFlow(0L)
        var attempts = 0
        restoration.setContent {
            PinUnlockOverlay(lockout, onDismiss = {}) {
                attempts++
                KioskUnlockResult.IncorrectPin(4)
            }
        }
        compose.onNodeWithText("0").reachable().performClick()
        compose.onNodeWithContentDescription("Delete last digit").reachable().performClick()
        compose.onNodeWithContentDescription("0 of 4 PIN digits entered").assertExists()
        compose.onNodeWithText("1").reachable().performClick()
        compose.onNodeWithContentDescription("1 of 4 PIN digits entered").assertExists()
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithContentDescription("0 of 4 PIN digits entered").assertExists()
        for (digit in "258") compose.onNodeWithText(digit.toString()).reachable().performClick()
        compose.onNodeWithContentDescription("3 of 4 PIN digits entered").assertExists()
        assertEquals(0, attempts)
        compose.onNodeWithText("0").reachable().performClick()
        compose.onNodeWithText("Incorrect PIN", substring = true).assertIsDisplayed()
        assertEquals(1, attempts)
        compose.onNodeWithText("Cancel").reachable()
    }

    @Test
    @Config(qualifiers = "w320dp-h568dp-port-mdpi")
    fun pinSetupRestartsAfterRestorationAndRejectsMismatchedConfirmation() {
        val restoration = StateRestorationTester(compose)
        var saves = 0
        restoration.setContent {
            PinSetupDialog(onDismiss = {}) {
                saves++
                true
            }
        }
        fun enter(digits: String) {
            for (digit in digits) compose.onNodeWithText(digit.toString()).reachable().performClick()
        }
        enter("12345")
        compose.onNodeWithText("Confirm PIN").assertExists()
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithText("Enter new PIN").assertIsDisplayed()
        enter("6789")
        compose.onNodeWithContentDescription("0 of 4 PIN digits entered").assertExists()
        enter("6780")
        compose.onNodeWithText("PINs don't match. Try again.").assertIsDisplayed()
        assertEquals(0, saves)
    }
}
