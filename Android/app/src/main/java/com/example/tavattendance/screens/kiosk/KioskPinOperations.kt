package com.example.tavattendance.screens.kiosk

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

// All kiosk screens use the same preferences. Suspend other callers through the
// entire read/check/commit, including PIN changes, without blocking Main.
private val pinMutex = Mutex()

internal class KioskPinOperations(
    private val storedPin: () -> String,
    private val deviceSalt: () -> String,
    private val readLockout: () -> KioskLockoutState,
    private val persistLockout: (KioskLockoutState) -> Unit,
) {
    private var prompt = Any()

    fun invalidate() {
        prompt = Any()
    }

    suspend fun tryUnlock(
        pin: String,
        canUnlock: () -> Boolean,
        grant: (upgradedHash: String?) -> Unit,
    ): KioskUnlockResult {
        val request = prompt
        val stored = storedPin()
        fun current() = request === prompt && canUnlock() && storedPin() == stored

        return pinMutex.withLock {
            if (!current()) return KioskUnlockResult.Unavailable
            if (stored.isEmpty()) return KioskUnlockResult.NotConfigured

            val (result, upgrade) = withContext(Dispatchers.IO) {
                val state = readLockout()
                if (isKioskUnlockBlocked(state, System.currentTimeMillis())) {
                    return@withContext KioskUnlockResult.LockedOut(state.lockedUntilMillis) to null
                }
                val matches = when {
                    stored.startsWith("v2:") -> secureEquals(hashPinPbkdf2(pin, deviceSalt()), stored)
                    stored.startsWith("v1:") -> secureEquals(hashPinLegacy(pin, deviceSalt()), stored)
                    else -> secureEquals(pin, stored)
                }
                val (next, outcome) = transitionKioskUnlockState(state, matches, System.currentTimeMillis())
                // Once checked, a wrong guess must count even if the dialog closes.
                if (outcome != KioskUnlockResult.Unlocked) persistLockout(next)
                val upgradedHash = if (outcome == KioskUnlockResult.Unlocked && !stored.startsWith("v2:")) {
                    hashPinPbkdf2(pin, deviceSalt())
                } else null
                outcome to upgradedHash
            }

            if (!current()) return KioskUnlockResult.Unavailable
            if (result == KioskUnlockResult.Unlocked) {
                withContext(Dispatchers.IO) { persistLockout(KioskLockoutState()) }
                if (!current()) return KioskUnlockResult.Unavailable
                grant(upgrade)
            }
            result
        }
    }

    suspend fun changePin(
        pin: String?,
        canChange: () -> Boolean,
        save: (hash: String?) -> Unit,
    ): Boolean {
        val request = prompt
        val stored = storedPin()
        fun current() = request === prompt && canChange() && storedPin() == stored

        return pinMutex.withLock {
            if (!current()) return false
            val hash = withContext(Dispatchers.IO) {
                if (pin != null) hashPinPbkdf2(pin, deviceSalt())
                else {
                    persistLockout(KioskLockoutState())
                    null
                }
            }
            if (!current()) return false
            save(hash)
            true
        }
    }
}
