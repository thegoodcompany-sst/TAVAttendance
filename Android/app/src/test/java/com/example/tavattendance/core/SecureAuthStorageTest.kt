package com.example.tavattendance.core

import android.app.Application
import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [35])
class SecureAuthStorageTest {
    @Test
    fun legacySettingsKeyMatchesSupabaseKtDefault() {
        assertEquals(
            "sb-https:--example-supabase-co-session",
            legacySupabaseSettingsKey("https://example.supabase.co", "session"),
        )
        assertEquals(
            "sb-https:--example-supabase-co-supabase_code_verifier",
            legacySupabaseSettingsKey(
                "https://example.supabase.co/",
                "supabase_code_verifier",
            ),
        )
    }

    @Test
    fun sessionDeletionSuspendsUntilStorageCompletes() = checkDeletion("session.v1") { context, store ->
        EncryptedSessionManager(context, "https://example.invalid", store).deleteSession()
    }

    @Test
    fun verifierDeletionSuspendsUntilStorageCompletes() = checkDeletion("code_verifier.v1") { context, store ->
        EncryptedCodeVerifierCache(context, "https://example.invalid", store).deleteCodeVerifier()
    }

    private fun checkDeletion(key: String, delete: suspend (Context, KeystoreStringStore) -> Unit) = runBlocking {
        val app = RuntimeEnvironment.getApplication()
        val prefs = app.getSharedPreferences("tava_secure_auth", Context.MODE_PRIVATE)
        assertTrue(prefs.edit().putString(key, "placeholder").commit())
        val caller = Thread.currentThread()
        val started = CompletableDeferred<Unit>()
        val resume = CountDownLatch(1)
        val context = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this

            override fun getSharedPreferences(name: String, mode: Int): SharedPreferences {
                assertNotSame(caller, Thread.currentThread())
                if (name == "tava_secure_auth") {
                    started.complete(Unit)
                    check(resume.await(5, TimeUnit.SECONDS))
                }
                return super.getSharedPreferences(name, mode)
            }
        }
        val store = KeystoreStringStore(context)
        val deletion = async { delete(context, store) }
        try {
            withTimeout(5_000) { started.await() }
            assertFalse(deletion.isCompleted)
            assertTrue(prefs.contains(key))
        } finally {
            resume.countDown()
        }
        deletion.await()
        assertFalse(prefs.contains(key))
    }
}
