package com.example.tavattendance.screens.kiosk

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

// Serialize the entire read/check/commit across kiosk screens, including migration.
private val pinMutex = Mutex()

internal class KioskPinOperations(
    private val store: KioskPinStore,
    private val deviceSalt: () -> String,
) {
    private var prompt = Any()

    fun invalidate() {
        prompt = Any()
    }

    suspend fun initialize() = pinMutex.withLock {
        withContext(Dispatchers.IO) {
            try {
                val original = store.load()
                val pin = original.pin
                val legacy = pin.legacy
                val replacement = when {
                    pin.encrypted != null -> {
                        store.verifier(pin)
                        pin.copy(legacy = null)
                    }
                    legacy == null -> pin
                    else -> when (storedKioskPinDisposition(legacy)) {
                        StoredKioskPinDisposition.CurrentHash, StoredKioskPinDisposition.LegacyHash -> store.prepare(pin, legacy)
                        StoredKioskPinDisposition.LegacyPlaintext -> store.prepare(pin, hashPinPbkdf2(legacy, deviceSalt()))
                        else -> error("Malformed kiosk PIN")
                    }
                }
                val next = original.copy(pin = replacement)
                if (next != original) check(store.replace(original, next))
                store.publish(next)
            } catch (error: Exception) {
                store.current.value = null
                throw error
            }
        }
    }

    suspend fun tryUnlock(
        pin: String,
        canUnlock: () -> Boolean,
        grant: (KioskPinRecord) -> Unit,
    ): KioskUnlockResult {
        val request = prompt
        val expected = store.current.value ?: return KioskUnlockResult.Unavailable
        fun current() = request === prompt && canUnlock() && store.current.value === expected

        return pinMutex.withLock {
            if (!current() || !isKioskPin(pin)) return KioskUnlockResult.Unavailable
            if (!expected.configured) return KioskUnlockResult.NotConfigured
            val original = withContext(Dispatchers.IO) { store.load(expected) }
            if (!current()) return KioskUnlockResult.Unavailable
            val state = original.lockout
            if (isKioskUnlockBlocked(state, System.currentTimeMillis())) {
                return KioskUnlockResult.LockedOut(state.lockedUntilMillis)
            }

            val (result, replacement) = withContext(Dispatchers.IO) {
                val stored = store.verifier(expected)
                val kind = storedKioskPinDisposition(stored)
                val matches = when (kind) {
                    StoredKioskPinDisposition.CurrentHash -> secureEquals(hashPinPbkdf2(pin, deviceSalt()), stored.lowercase())
                    StoredKioskPinDisposition.LegacyHash -> secureEquals(hashPinLegacy(pin, deviceSalt()), stored.lowercase())
                    else -> return@withContext KioskUnlockResult.Unavailable to original
                }
                val (next, outcome) = transitionKioskUnlockState(state, matches, System.currentTimeMillis())
                if (outcome != KioskUnlockResult.Unlocked) {
                    // Once checked, a wrong guess must count even if the dialog closes.
                    val failed = original.copy(lockout = next)
                    check(store.replace(original, failed))
                    store.publish(failed)
                    outcome to failed
                } else {
                    val upgraded = if (kind == StoredKioskPinDisposition.LegacyHash) {
                        store.prepare(expected, hashPinPbkdf2(pin, deviceSalt()))
                    } else expected
                    outcome to KioskPinSnapshot(upgraded, next)
                }
            }
            if (!current()) return KioskUnlockResult.Unavailable
            if (result == KioskUnlockResult.Unlocked && !publish(original, replacement, ::current, grant)) {
                return KioskUnlockResult.Unavailable
            }
            result
        }
    }

    suspend fun changePin(
        pin: String?,
        canChange: () -> Boolean,
        saved: (KioskPinRecord) -> Unit,
    ): Boolean {
        val request = prompt
        val expected = store.current.value ?: return false
        fun current() = request === prompt && canChange() && store.current.value === expected

        return pinMutex.withLock {
            if (!current() || (pin != null && !isKioskPin(pin))) return false
            val original = withContext(Dispatchers.IO) { store.load(expected) }
            if (!current()) return false
            val replacement = withContext(Dispatchers.IO) {
                if (expected.configured) {
                    val kind = storedKioskPinDisposition(store.verifier(expected))
                    if (!kind.isVerifier) return@withContext null
                }
                if (pin != null) original.copy(pin = store.prepare(expected, hashPinPbkdf2(pin, deviceSalt())))
                else KioskPinSnapshot(KioskPinRecord(), KioskLockoutState())
            } ?: return false
            publish(original, replacement, ::current, saved)
        }
    }

    // Authorization belongs to the caller thread. Finish or undo a started disk
    // commit even if the dialog or its coroutine disappears while it is in flight.
    private suspend fun publish(
        original: KioskPinSnapshot,
        replacement: KioskPinSnapshot,
        current: () -> Boolean,
        complete: (KioskPinRecord) -> Unit,
    ): Boolean {
        val caller = currentCoroutineContext()
        if (!caller.isActive || !current()) return false
        return withContext(NonCancellable) {
            val saved = withContext(Dispatchers.IO) { store.replace(original, replacement) }
            if (!saved) return@withContext false
            if (!caller.isActive || !current()) {
                withContext(Dispatchers.IO) { store.restore(original) }
                return@withContext false
            }
            store.publish(replacement)
            complete(replacement.pin)
            true
        }
    }
}
