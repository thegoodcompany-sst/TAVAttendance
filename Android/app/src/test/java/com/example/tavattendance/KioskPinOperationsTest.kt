package com.example.tavattendance

import com.example.tavattendance.screens.kiosk.KioskLockoutState
import com.example.tavattendance.screens.kiosk.KioskPinOperations
import com.example.tavattendance.screens.kiosk.KioskPinRecord
import com.example.tavattendance.screens.kiosk.KioskPinSnapshot
import com.example.tavattendance.screens.kiosk.KioskPinStore
import com.example.tavattendance.screens.kiosk.KioskUnlockResult
import com.example.tavattendance.screens.kiosk.hashPinLegacy
import com.example.tavattendance.screens.kiosk.hashPinPbkdf2
import java.security.GeneralSecurityException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class KioskPinOperationsTest {
    private val caller = Thread.currentThread()
    private val salt = "test-device"
    private var stored = KioskPinRecord(legacy = hashPinPbkdf2("1234", salt))
    private var key: SecretKeySpec? = SecretKeySpec(ByteArray(32), "AES")
    private var stage: (String) -> String = { it }
    private var commit: (KioskPinRecord) -> Boolean = { true }
    private val store = KioskPinStore(
        read = {
            assertNotSame(caller, Thread.currentThread())
            KioskPinSnapshot(stored, state)
        },
        stage = {
            assertNotSame(caller, Thread.currentThread())
            stage(it)
        },
        commit = {
            assertNotSame(caller, Thread.currentThread())
            // Match SharedPreferences: even a failed commit changes the in-memory value.
            beforeCommit()
            stored = it.pin
            state = it.lockout
            commit(it.pin)
        },
        key = { create ->
            assertNotSame(caller, Thread.currentThread())
            checkNotNull(key) { if (create) "Unexpected key creation" else "Missing key" }
        },
    ).also { it.current.value = stored }

    private var state = KioskLockoutState()
    private var granted = false
    private var currentOwner = true
    private var beforeHash: () -> Unit = {}
    private var beforeCommit: () -> Unit = {}

    private fun operations() = KioskPinOperations(
        store = store,
        deviceSalt = {
            assertNotSame(caller, Thread.currentThread())
            beforeHash()
            salt
        },
    )

    private suspend fun KioskPinOperations.enter(pin: String) = tryUnlock(pin, { currentOwner }) { record ->
        assertSame(caller, Thread.currentThread())
        granted = true
        assertEquals(stored, record)
    }

    @Test
    fun separateScreensShareTheAttemptLimitAndSkipHashingDuringLockout() = runBlocking {
        operations().initialize()
        val results = List(8) { async { operations().enter("0000") } }.awaitAll()
        assertEquals(4, results.count { it is KioskUnlockResult.IncorrectPin })
        assertEquals(4, results.count { it is KioskUnlockResult.LockedOut })
        assertEquals(1, state.lockoutStage)
        beforeHash = { error("Locked attempts must not hash") }
        assertEquals(KioskUnlockResult.LockedOut(state.lockedUntilMillis), operations().enter("1234"))
        assertFalse(granted)
    }

    @Test
    fun successfulVerificationUpgradesLegacyFormatsAndResetsTheCounter() = runBlocking {
        for (old in listOf("1234", hashPinLegacy("1234", salt), hashPinPbkdf2("1234", salt))) {
            stored = KioskPinRecord(legacy = old)
            operations().initialize()
            assertEquals(null, stored.legacy)
            assertTrue(checkNotNull(stored.encrypted).startsWith("gcm1:"))
            state = KioskLockoutState(failedAttempts = 4, lockoutStage = 2)
            assertEquals(KioskUnlockResult.Unlocked, operations().enter("1234"))
            assertEncrypted("1234")
            assertEquals(KioskLockoutState(), state)
        }
    }

    private class Pause {
        private val started = CompletableDeferred<Unit>()
        private val resume = CountDownLatch(1)

        fun blockWorker() {
            started.complete(Unit)
            check(resume.await(5, TimeUnit.SECONDS))
        }

        suspend fun whileBlocked(action: () -> Unit) {
            try {
                withTimeout(5_000) { started.await() }
                action()
            } finally {
                resume.countDown()
            }
        }
    }

    @Test
    fun reopeningDialogOrChangingOwnerOrPinWhileHashingCannotGrantAccess() = runBlocking {
        val screen = operations()
        val original = stored
        for (change in listOf<() -> Unit>(screen::invalidate, { currentOwner = false }, { stored = KioskPinRecord(legacy = "5678") })) {
            currentOwner = true
            stored = original
            state = KioskLockoutState(failedAttempts = 3)
            val pause = Pause()
            beforeHash = pause::blockWorker
            val result = async { screen.enter("1234") }
            pause.whileBlocked(change)
            assertEquals(KioskUnlockResult.Unavailable, result.await())
            assertEquals(3, state.failedAttempts)
            assertFalse(granted)
        }
    }

    @Test
    fun backgroundingDuringCommitPreventsGrantAndLegacyUpgrade() = runBlocking {
        val hash = hashPinLegacy("1234", salt)
        stored = KioskPinRecord(legacy = hash)
        state = KioskLockoutState(failedAttempts = 4, lockoutStage = 2)
        operations().initialize()
        val original = stored
        assertEquals(null, original.legacy)
        assertEquals(hash, withContext(Dispatchers.IO) { store.verifier(original) })
        val screen = operations()
        val pause = Pause()
        beforeCommit = pause::blockWorker
        val result = async { screen.enter("1234") }
        pause.whileBlocked(screen::invalidate)
        assertEquals(KioskUnlockResult.Unavailable, result.await())
        assertEquals(original, stored)
        assertEquals(KioskLockoutState(failedAttempts = 4, lockoutStage = 2), state)
        assertFalse(granted)
    }

    @Test
    fun cancellingDialogDuringCheckStillCountsWrongGuess() = runBlocking {
        val pause = Pause()
        beforeHash = pause::blockWorker
        val result = async { operations().enter("0000") }
        pause.whileBlocked { result.cancel() }
        result.join()
        assertEquals(1, state.failedAttempts)
        assertFalse(granted)
    }

    @Test
    fun persistenceFailureNeverGrantsAccess() {
        beforeCommit = { error("Write failed") }
        assertThrows(IllegalStateException::class.java) { runBlocking { operations().enter("1234") } }
        assertFalse(granted)
    }

    @Test
    fun setupAndRemovalRequireLiveAuthorization() = runBlocking {
        val screen = operations()
        val pause = Pause()
        beforeHash = pause::blockWorker
        val result = async { screen.changePin("5678", { true }) { error("Stale save") } }
        pause.whileBlocked(screen::invalidate)
        assertFalse(result.await())
        assertFalse(screen.changePin(null, { false }) { error("Unauthorized clear") })
        beforeHash = {}
        assertTrue(screen.changePin("5678", { true }) { assertSame(caller, Thread.currentThread()) })
        assertEncrypted("5678")
        state = KioskLockoutState(failedAttempts = 2)
        assertTrue(screen.changePin(null, { true }) { assertSame(caller, Thread.currentThread()) })
        assertFalse(stored.configured)
        assertEquals(KioskLockoutState(), state)
    }

    private suspend fun assertEncrypted(pin: String) {
        assertEquals(null, stored.legacy)
        assertTrue(checkNotNull(stored.encrypted).startsWith("gcm1:"))
        assertEquals(hashPinPbkdf2(pin, salt), withContext(Dispatchers.IO) { store.verifier(stored) })
    }

    @Test
    fun coldStartMigratesV2BeforeUnlockAndRetainsLockoutAcrossScreens() = runBlocking {
        state = KioskLockoutState(failedAttempts = 4, lockoutStage = 2)
        store.current.value = null
        val screen = operations()
        assertEquals(KioskUnlockResult.Unavailable, screen.enter("1234"))
        screen.initialize()
        assertEncrypted("1234")
        val saved = stored
        operations().initialize()
        assertEquals(saved, stored)
        assertEquals(KioskLockoutState(failedAttempts = 4, lockoutStage = 2), state)
        assertFalse(granted)
        assertEquals(KioskUnlockResult.Unlocked, screen.enter("1234"))
        assertEquals(saved, stored)
    }

    @Test
    fun newSetupUsesRandomizedEncryptionAndOnlyConfirmedRemovalAllowsNoPin() = runBlocking {
        stored = KioskPinRecord()
        val screen = operations()
        screen.initialize()
        assertEquals(KioskUnlockResult.NotConfigured, screen.enter("1234"))
        assertFalse(screen.changePin("xxxx", { true }) { error("Malformed PIN saved") })
        assertTrue(screen.changePin("1234", { true }) {})
        assertEncrypted("1234")
        val first = stored
        assertTrue(screen.changePin("1234", { true }) {})
        assertEncrypted("1234")
        assertFalse(first == stored)
        assertTrue(screen.changePin(null, { true }) {})
        operations().initialize()
        assertEquals(KioskUnlockResult.NotConfigured, screen.enter("1234"))
    }

    @Test
    fun missingKeyCorruptionAndWrongKeyNeverFallBackToLegacy() {
        runBlocking { operations().initialize() }
        val good = checkNotNull(stored.encrypted)
        val originalKey = key
        for (value in listOf("", "future:bad", good.dropLast(5), good.dropLast(5) + "AAAA=")) {
            stored = KioskPinRecord(value, "1234")
            assertThrows(Exception::class.java) { runBlocking { operations().initialize() } }
            assertEquals(KioskUnlockResult.Unavailable, runBlocking { operations().enter("1234") })
            assertEquals(KioskPinRecord(value, "1234"), stored)
            assertFalse(granted)
        }
        stored = KioskPinRecord(good, "1234")
        key = null
        assertThrows(IllegalStateException::class.java) { runBlocking { operations().initialize() } }
        assertFalse(runBlocking { operations().changePin(null, { true }) {} })
        key = SecretKeySpec(ByteArray(32) { 1 }, "AES")
        assertThrows(GeneralSecurityException::class.java) { runBlocking { operations().initialize() } }
        assertFalse(granted)
        assertEquals(KioskPinRecord(good, "1234"), stored)
        key = originalKey
        runBlocking { operations().initialize() }
        assertEquals(KioskPinRecord(good), stored)
        assertEquals(KioskUnlockResult.Unlocked, runBlocking { operations().enter("1234") })
    }

    @Test
    fun failedStagingOrPromotionPreservesTheOldVerifier() {
        val original = stored
        stage = { "corrupt" }
        assertThrows(IllegalArgumentException::class.java) { runBlocking { operations().initialize() } }
        assertEquals(original, stored)
        stage = { it }
        commit = { it == original }
        assertThrows(IllegalStateException::class.java) { runBlocking { operations().initialize() } }
        assertEquals(original, stored)
        assertFalse(granted)
        commit = { true }
        runBlocking { operations().initialize() }
        val encrypted = stored
        val blocked = KioskLockoutState(lockoutStage = 2, lockedUntilMillis = Long.MAX_VALUE)
        state = blocked
        commit = { it == encrypted }
        for (pin in listOf("5678", null)) {
            assertThrows(IllegalStateException::class.java) {
                runBlocking { operations().changePin(pin, { true }) { error("Failed change accepted") } }
            }
            assertEquals(encrypted, stored)
            assertEquals(encrypted, store.current.value)
            assertEquals(blocked, state)
        }
        assertEquals(KioskUnlockResult.LockedOut(Long.MAX_VALUE), runBlocking { operations().enter("1234") })
    }

    @Test
    fun revokingAuthorizationDuringRemovalRestoresTheOriginalPin() = runBlocking {
        val screen = operations()
        val blocked = KioskLockoutState(lockoutStage = 2, lockedUntilMillis = Long.MAX_VALUE)
        state = blocked
        screen.initialize()
        val original = stored
        val pause = Pause()
        commit = {
            if (!it.configured) pause.blockWorker()
            true
        }
        val removal = async { screen.changePin(null, { currentOwner }) { error("Stale removal") } }
        pause.whileBlocked { currentOwner = false }
        assertFalse(removal.await())
        assertEquals(original, stored)
        assertEquals(original, store.current.value)
        assertEquals(blocked, state)
        assertEquals(Long.MAX_VALUE, store.lockedUntil.value)
    }
}
