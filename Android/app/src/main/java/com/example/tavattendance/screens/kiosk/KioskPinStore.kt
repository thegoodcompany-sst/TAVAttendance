package com.example.tavattendance.screens.kiosk

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.flow.MutableStateFlow

private const val KEY_ALIAS = "tava.kiosk.pin.aes.v1"
private const val KEYSTORE = "AndroidKeyStore"
private const val PREFIX = "gcm1:"
private const val IV_SIZE = 12
private const val CIPHER = "AES/GCM/NoPadding"

private fun kioskKeys(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

private fun kioskPinKey(create: Boolean): SecretKey {
    val keys = kioskKeys()
    if (keys.containsAlias(KEY_ALIAS)) return keys.getKey(KEY_ALIAS, null) as SecretKey
    check(create) { "Kiosk PIN key unavailable" }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    generator.init(
        KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build()
    )
    return generator.generateKey()
}

internal data class KioskPinRecord(val encrypted: String? = null, val legacy: String? = null) {
    val configured get() = encrypted != null || legacy != null
}

internal data class KioskPinSnapshot(val pin: KioskPinRecord, val lockout: KioskLockoutState)

// Only KioskPinOperations accesses disk and Keystore, under the process-wide PIN mutex.
internal class KioskPinStore(
    private val read: () -> KioskPinSnapshot,
    private val stage: (String) -> String,
    private val commit: (KioskPinSnapshot) -> Boolean,
    private val key: (create: Boolean) -> SecretKey,
) {
    val current = MutableStateFlow<KioskPinRecord?>(null)
    val lockedUntil = MutableStateFlow(0L)

    fun publish(snapshot: KioskPinSnapshot) {
        lockedUntil.value = snapshot.lockout.lockedUntilMillis
        current.value = snapshot.pin
    }

    private inline fun <T> checkedRead(block: () -> T): T = try {
        block()
    } catch (error: Exception) {
        current.value = null
        throw error
    }

    fun load(expected: KioskPinRecord? = null): KioskPinSnapshot = checkedRead {
        read().also { check(expected == null || it.pin == expected) }
    }

    private fun unchanged(expected: KioskPinSnapshot): Boolean {
        if (load() == expected) return true
        current.value = null
        return false
    }

    fun verifier(record: KioskPinRecord): String = checkedRead {
        val encrypted = record.encrypted ?: return@checkedRead checkNotNull(record.legacy)
        require(encrypted.startsWith(PREFIX))
        val body = encrypted.removePrefix(PREFIX)
        val payload = Base64.getDecoder().decode(body)
        require(payload.size == IV_SIZE + 67 + 16 && Base64.getEncoder().encodeToString(payload) == body)
        val cipher = Cipher.getInstance(CIPHER)
        cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, payload, 0, IV_SIZE))
        cipher.updateAAD(KEY_ALIAS.toByteArray())
        val hash = String(cipher.doFinal(payload, IV_SIZE, payload.size - IV_SIZE), Charsets.UTF_8)
        require(storedKioskPinDisposition(hash).isVerifier)
        hash
    }

    fun prepare(original: KioskPinRecord, hash: String): KioskPinRecord {
        require(storedKioskPinDisposition(hash).isVerifier)
        val cipher = Cipher.getInstance(CIPHER)
        cipher.init(Cipher.ENCRYPT_MODE, key(original.encrypted == null))
        cipher.updateAAD(KEY_ALIAS.toByteArray())
        check(cipher.iv.size == IV_SIZE)
        val payload = cipher.iv + cipher.doFinal(hash.toByteArray())
        // The staging slot has no authority, even after a crash. Reopen it with the
        // persisted key before replacing the active PIN in one preferences commit.
        val staged = stage(PREFIX + Base64.getEncoder().encodeToString(payload))
        val replacement = KioskPinRecord(encrypted = staged)
        check(secureEquals(hash, verifier(replacement)))
        return replacement
    }

    fun replace(original: KioskPinSnapshot, replacement: KioskPinSnapshot): Boolean {
        if (!unchanged(original)) return false
        try {
            check(commit(replacement) && load() == replacement)
            return true
        } catch (error: Exception) {
            restore(original)
            throw error
        }
    }

    // SharedPreferences mutates its in-memory map even when commit returns false.
    // If rollback also fails, revoke grants instead of publishing an uncertain state.
    fun restore(original: KioskPinSnapshot) {
        try {
            check(commit(original) && load() == original)
        } catch (error: Exception) {
            current.value = null
            throw error
        }
    }

    companion object {
        private var instance: KioskPinStore? = null

        @Synchronized
        fun shared(context: Context): KioskPinStore {
            instance?.let { return it }
            val app = context.applicationContext
            return fromPreferences(
                preferences = { app.getSharedPreferences("kiosk_settings", Context.MODE_PRIVATE) },
                key = ::kioskPinKey,
                aliasExists = { kioskKeys().containsAlias(KEY_ALIAS) },
            ).also { instance = it }
        }

        fun fromPreferences(
            preferences: () -> SharedPreferences,
            key: (create: Boolean) -> SecretKey,
            aliasExists: () -> Boolean,
        ): KioskPinStore {
            val prefs by lazy(preferences)
            return KioskPinStore(
                read = {
                    val pin = KioskPinRecord(prefs.getString("pin_encrypted", null), prefs.getString("pin", null))
                    check(pin.encrypted != null || !prefs.getBoolean("pin_protected", false))
                    val lockout = KioskLockoutState(
                        prefs.getInt("failed_attempts", 0),
                        prefs.getInt("lockout_stage", 0),
                        prefs.getLong("locked_until", 0L),
                    )
                    if (!pin.configured && !prefs.contains("pin_protected")) {
                        // A surviving key without a PIN or explicit removal means preferences
                        // were lost. Record a fresh install before setup can create a key.
                        check(!aliasExists())
                        if (!prefs.edit().putBoolean("pin_protected", false).commit()) {
                            check(prefs.edit().remove("pin_protected").commit())
                            error("Could not initialize kiosk PIN settings")
                        }
                        check(!prefs.getBoolean("pin_protected", true))
                    }
                    KioskPinSnapshot(pin, lockout)
                },
                stage = {
                    check(prefs.edit().putString("pin_staged", it).commit())
                    checkNotNull(prefs.getString("pin_staged", null))
                },
                commit = { (pin, lockout) ->
                    prefs.edit()
                        .putString("pin_encrypted", pin.encrypted)
                        .putBoolean("pin_protected", pin.encrypted != null)
                        .putString("pin", pin.legacy)
                        .remove("pin_staged")
                        .putInt("failed_attempts", lockout.failedAttempts)
                        .putInt("lockout_stage", lockout.lockoutStage)
                        .putLong("locked_until", lockout.lockedUntilMillis)
                        .commit()
                },
                key = key,
            )
        }
    }
}
