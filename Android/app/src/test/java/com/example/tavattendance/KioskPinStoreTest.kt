package com.example.tavattendance

import android.app.Application
import android.content.Context
import com.example.tavattendance.screens.kiosk.KioskPinOperations
import com.example.tavattendance.screens.kiosk.KioskPinStore
import com.example.tavattendance.screens.kiosk.KioskUnlockResult
import com.example.tavattendance.screens.kiosk.hasKioskAdminAccess
import com.example.tavattendance.screens.kiosk.hashPinPbkdf2
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class KioskPinStoreTest {
    private val caller = Thread.currentThread()
    private val prefs = RuntimeEnvironment.getApplication().getSharedPreferences("kiosk_settings", Context.MODE_PRIVATE)
    private var key: SecretKeySpec? = null
    private var failAfterCreation = false
    private fun store() = KioskPinStore.fromPreferences(
        preferences = {
            assertNotSame(caller, Thread.currentThread())
            prefs
        },
        key = { create ->
            assertNotSame(caller, Thread.currentThread())
            if (key == null && create) {
                key = SecretKeySpec(ByteArray(32), "AES")
                check(!failAfterCreation)
            }
            checkNotNull(key)
        },
        aliasExists = {
            assertNotSame(caller, Thread.currentThread())
            key != null
        },
    )

    private fun operations(store: KioskPinStore) = KioskPinOperations(store) { "device" }

    @Test
    fun lostPreferencesOrMissingCiphertextCannotReopenAProtectedKiosk() {
        val original = store()
        runBlocking {
            operations(original).initialize()
            assertTrue(operations(original).changePin("1234", { true }) {})
        }
        assertTrue(prefs.edit().remove("pin_encrypted").commit())
        assertThrows(IllegalStateException::class.java) { runBlocking { operations(original).initialize() } }
        assertNull(original.current.value)
        assertTrue(prefs.edit().remove("pin_protected").remove("failed_attempts")
            .remove("lockout_stage").remove("locked_until").commit())
        assertTrue(prefs.all.isEmpty())
        val restored = store()
        assertThrows(IllegalStateException::class.java) { runBlocking { operations(restored).initialize() } }
        assertNull(restored.current.value)
        assertFalse(prefs.contains("pin_protected"))
    }

    @Test
    fun interruptedInitialSetupAndConfirmedRemovalRemainUnconfigured() {
        val first = store()
        runBlocking { operations(first).initialize() }
        assertFalse(prefs.getBoolean("pin_protected", true))
        failAfterCreation = true
        assertThrows(IllegalStateException::class.java) {
            runBlocking { operations(first).changePin("1234", { true }) {} }
        }
        failAfterCreation = false
        runBlocking {
            val retry = store()
            operations(retry).initialize()
            assertTrue(hasKioskAdminAccess(retry.current.value, null))
            assertTrue(operations(retry).changePin("1234", { true }) {})
            assertTrue(prefs.getBoolean("pin_protected", false))
            assertTrue(operations(retry).changePin(null, { true }) {})
            val removed = store()
            operations(removed).initialize()
            assertTrue(hasKioskAdminAccess(removed.current.value, null))
            assertFalse(prefs.contains("pin_encrypted"))
            assertFalse(prefs.contains("pin"))
        }
    }

    @Test
    fun survivingLegacyStateIsProtectedOnLoadAndMixedStateUsesAuthenticatedCopy() = runBlocking {
        key = SecretKeySpec(ByteArray(32), "AES")
        assertTrue(prefs.edit().putString("pin", "1234").commit())
        val store = store()
        val screen = operations(store)
        screen.initialize()
        val ciphertext = checkNotNull(prefs.getString("pin_encrypted", null))
        assertTrue(ciphertext.startsWith("gcm1:"))
        assertFalse(prefs.contains("pin"))
        assertFalse(prefs.contains("pin_staged"))
        assertTrue(prefs.edit().putString("pin", hashPinPbkdf2("9999", "device")).commit())
        screen.initialize()
        assertFalse(prefs.contains("pin"))
        assertEquals(ciphertext, prefs.getString("pin_encrypted", null))
        assertEquals(KioskUnlockResult.IncorrectPin(4), screen.tryUnlock("9999", { true }) { error("Legacy used") })
        assertEquals(KioskUnlockResult.Unlocked, screen.tryUnlock("1234", { true }) {})
    }

    @Test
    fun liveKeyFailureRevokesTheGrantEvenIfTheSameCiphertextLoadsLater() {
        val store = store()
        val screen = operations(store)
        runBlocking {
            screen.initialize()
            assertTrue(screen.changePin("1234", { true }) {})
        }
        val grant = checkNotNull(store.current.value)
        val originalKey = key
        key = null
        assertThrows(IllegalStateException::class.java) {
            runBlocking { screen.changePin(null, { true }) { error("Removed unreadable PIN") } }
        }
        assertNull(store.current.value)
        assertNull(key)
        key = originalKey
        runBlocking { screen.initialize() }
        assertEquals(grant, store.current.value)
        assertFalse(hasKioskAdminAccess(store.current.value, grant))
        runBlocking {
            assertEquals(KioskUnlockResult.Unlocked, screen.tryUnlock("1234", { true }) {
                assertTrue(hasKioskAdminAccess(store.current.value, it))
            })
        }
    }

    @Test
    fun unreadablePinOrLockoutClearsAPreviouslyUnconfiguredSnapshot() {
        val store = store()
        for (field in listOf("pin", "locked_until")) {
            runBlocking { operations(store).initialize() }
            assertTrue(hasKioskAdminAccess(store.current.value, null))
            assertTrue(prefs.edit().putBoolean(field, true).commit())
            assertThrows(ClassCastException::class.java) { runBlocking { operations(store).initialize() } }
            assertNull(store.current.value)
            assertTrue(prefs.edit().remove(field).commit())
        }
    }
}
