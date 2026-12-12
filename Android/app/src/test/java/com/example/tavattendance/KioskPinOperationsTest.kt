package com.example.tavattendance

import com.example.tavattendance.screens.kiosk.KioskLockoutState
import com.example.tavattendance.screens.kiosk.KioskPinOperations
import com.example.tavattendance.screens.kiosk.KioskUnlockResult
import com.example.tavattendance.screens.kiosk.hashPinLegacy
import com.example.tavattendance.screens.kiosk.hashPinPbkdf2
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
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
    private var stored = hashPinPbkdf2("1234", salt)
    private var state = KioskLockoutState()
    private var granted = false
    private var currentOwner = true
    private var beforeHash: () -> Unit = {}
    private var beforeCommit: () -> Unit = {}

    private fun operations() = KioskPinOperations(
        storedPin = { stored },
        deviceSalt = {
            assertNotSame(caller, Thread.currentThread())
            beforeHash()
            salt
        },
        readLockout = { state },
        persistLockout = {
            assertNotSame(caller, Thread.currentThread())
            beforeCommit()
            state = it
        },
    )

    private suspend fun KioskPinOperations.enter(pin: String) = tryUnlock(pin, { currentOwner }) { upgrade ->
        assertSame(caller, Thread.currentThread())
        granted = true
        if (upgrade != null) stored = upgrade
    }

    @Test
    fun separateScreensShareTheAttemptLimitAndSkipHashingDuringLockout() = runBlocking {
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
            stored = old
            state = KioskLockoutState(failedAttempts = 4, lockoutStage = 2)
            assertEquals(KioskUnlockResult.Unlocked, operations().enter("1234"))
            assertEquals(hashPinPbkdf2("1234", salt), stored)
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
        for (change in listOf<() -> Unit>(screen::invalidate, { currentOwner = false }, { stored = "5678" })) {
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
        stored = "1234"
        val screen = operations()
        val pause = Pause()
        beforeCommit = pause::blockWorker
        val result = async { screen.enter("1234") }
        pause.whileBlocked(screen::invalidate)
        assertEquals(KioskUnlockResult.Unavailable, result.await())
        assertEquals("1234", stored)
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
        assertTrue(screen.changePin("5678", { true }) { stored = checkNotNull(it) })
        assertEquals(hashPinPbkdf2("5678", salt), stored)
        state = KioskLockoutState(failedAttempts = 2)
        assertTrue(screen.changePin(null, { true }) { stored = it.orEmpty() })
        assertEquals("", stored)
        assertEquals(KioskLockoutState(), state)
    }
}
