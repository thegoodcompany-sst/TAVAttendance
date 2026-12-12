package com.example.tavattendance

import com.example.tavattendance.auth.AccountSession
import com.example.tavattendance.auth.signInError
import com.example.tavattendance.auth.signOutSession
import com.example.tavattendance.core.Analytics
import com.example.tavattendance.core.AnalyticsEventType
import com.example.tavattendance.data.models.Profile
import com.example.tavattendance.data.service.FeatureFlags
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AccountSessionTest {
    @Test
    fun signInOffersRecoveryWithoutDisplayingProviderDetails() {
        assertEquals("Invalid email or password", signInError(Exception("invalid_credentials")))
        assertEquals("Network error. Check your connection.", signInError(Exception("Connection interrupted")))
        assertEquals(
            "Confirm your email address before signing in.",
            signInError(Exception("email_not_confirmed")),
        )
        assertEquals(
            "Sign in failed. Please try again.",
            signInError(Exception("Internal provider response for fixture@example.invalid")),
        )
    }

    private val admin = Profile("one", "A", "admin")
    private val tutor = Profile("two", "B", "tutor")
    private val enabled = mapOf(FeatureFlags.TEST_MODE to true, FeatureFlags.ANALYTICS to true)
    private var currentUser: String? = admin.id

    private fun CoroutineScope.account(
        profile: suspend (String) -> Profile = { admin },
        flags: suspend () -> Map<String, Boolean> = { enabled },
        ready: suspend () -> Unit = {},
    ) = AccountSession(
        scope = this,
        currentUserId = { currentUser },
        fetchProfile = profile,
        loadFlags = { FeatureFlags.load(fetch = flags) },
        onProfileError = {},
        onProfileReady = ready,
    )

    private suspend fun CoroutineScope.awaitRequests() {
        val requests = coroutineContext.job.children.toList()
        withTimeout(5_000) { requests.joinAll() }
    }

    private suspend fun CompletableDeferred<Unit>.awaitIgnoringCancellation() {
        withContext(NonCancellable) { withTimeout(5_000) { await() } }
    }

    @After
    fun reset() {
        FeatureFlags.clear()
        Analytics.setAccount(null)
    }

    @Test
    fun offlineSignOutClearsOnlyTheDepartingSession() = runBlocking {
        var clears = 0
        val offline: suspend () -> Unit = { error("offline") }
        signOutSession(admin.id, { admin.id }, offline) { clears++ }
        assertEquals(1, clears)
        signOutSession(admin.id, { null }, offline) { clears++ }
        assertEquals(2, clears)
        var current = admin.id
        signOutSession(admin.id, { current }, {
            current = tutor.id
            error("offline")
        }) { clears++ }
        signOutSession(admin.id, { current }, { throw AssertionError("Wrong session") }) { clears++ }
        signOutSession(admin.id, { admin.id }, {}) { clears++ }
        assertEquals(2, clears)
    }

    @Test
    fun profileAndFlagsOverlapAndNeitherIsPublishedAlone() = runBlocking {
        val flagRead = CompletableDeferred<Unit>()
        val releaseProfile = CompletableDeferred<Unit>()
        var started = false
        val session = account(
            profile = {
                releaseProfile.await()
                admin
            },
            flags = {
                flagRead.complete(Unit)
                enabled
            },
            ready = {
                assertTrue(FeatureFlags.isEnabled(FeatureFlags.TEST_MODE))
                assertEquals(admin.id, Analytics.userId)
                started = true
            },
        )
        session.activate(admin.id)
        withTimeout(2_000) { flagRead.await() }
        assertTrue(FeatureFlags.flags.value.isEmpty())
        assertNull(session.currentProfile.value)
        assertNull(Analytics.userId)
        assertFalse(started)
        releaseProfile.complete(Unit)
        awaitRequests()
        assertEquals(admin, session.currentProfile.value)
        assertTrue(started)
    }

    @Test
    fun lateFlagsCannotOverwriteAnotherAccountOrTriggerStartup() = runBlocking {
        val reading = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val tutorFlags = mapOf(FeatureFlags.QR_SIGN_IN to true, FeatureFlags.ANALYTICS to true)
        var starts = 0
        val session = account(
            profile = { if (it == admin.id) admin else tutor },
            flags = {
                if (currentUser == admin.id) {
                    reading.complete(Unit)
                    release.awaitIgnoringCancellation()
                    enabled
                } else tutorFlags
            },
            ready = { starts++ },
        )
        session.activate(admin.id)
        withTimeout(2_000) { reading.await() }
        assertNull(session.currentProfile.value)
        assertNull(Analytics.role)
        currentUser = tutor.id
        session.activate(tutor.id)
        assertNull(session.currentProfile.value)
        assertNull(Analytics.role)
        assertEquals(tutor, withTimeout(2_000) { session.currentProfile.filterNotNull().first() })
        release.complete(Unit)
        awaitRequests()
        assertEquals(tutor, session.currentProfile.value)
        assertEquals(tutorFlags, FeatureFlags.flags.value)
        assertEquals(tutor.role, Analytics.role)
        assertEquals(1, starts)
    }

    @Test
    fun sdkAccountChangeBeforeAuthEventDiscardsTheWholeSnapshot() = runBlocking {
        val reading = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val session = account(
            flags = {
                reading.complete(Unit)
                release.await()
                enabled
            },
            ready = { throw AssertionError("Started a stale account") },
        )
        session.activate(admin.id)
        withTimeout(2_000) { reading.await() }
        currentUser = tutor.id
        release.complete(Unit)
        awaitRequests()
        assertNull(session.currentProfile.value)
        assertNull(session.profileError.value)
        assertNull(Analytics.userId)
        assertTrue(FeatureFlags.flags.value.isEmpty())
    }

    @Test
    fun timedOutFlagsStayOff() = runBlocking {
        val snapshot = withTimeout(2_000) {
            FeatureFlags.load(timeoutMillis = 10) { awaitCancellation() }
        }
        assertTrue(snapshot.isEmpty())
    }

    @Test
    fun failedProfileCancelsFlagRequestAndAllowsRetry() = runBlocking {
        val reading = CompletableDeferred<Unit>()
        var cancelled = false
        var offline = true
        val session = account(
            profile = {
                if (offline) {
                    reading.await()
                    error("offline")
                }
                admin
            },
            flags = {
                if (offline) {
                    reading.complete(Unit)
                    try {
                        awaitCancellation()
                    } finally {
                        cancelled = true
                    }
                }
                enabled
            },
        )
        session.activate(admin.id)
        awaitRequests()
        assertTrue(cancelled)
        assertNotNull(session.profileError.value)
        assertNull(session.currentProfile.value)
        assertTrue(FeatureFlags.flags.value.isEmpty())
        offline = false
        session.retry()
        awaitRequests()
        assertNull(session.profileError.value)
        assertEquals(admin, session.currentProfile.value)
        assertEquals(enabled, FeatureFlags.flags.value)
    }

    @Test
    fun lateRetryCannotRestoreProfileOrFlagsAfterSignOut() = runBlocking {
        val release = CompletableDeferred<Unit>()
        var reads = 0
        val session = account(profile = {
            if (++reads == 1) error("offline")
            release.awaitIgnoringCancellation()
            admin
        })

        session.activate(admin.id)
        awaitRequests()
        assertNotNull(session.profileError.value)
        session.retry()
        yield()
        session.activate(null)
        session.retry()
        release.complete(Unit)
        awaitRequests()
        assertEquals(2, reads)
        assertNull(session.currentProfile.value)
        assertNull(session.profileError.value)
        assertNull(Analytics.userId)
        assertTrue(FeatureFlags.flags.value.isEmpty())
    }

    @Test
    fun refreshKeepsSameAccountVisibleButFailuresDisableFlags() = runBlocking {
        var offline = false
        val session = account(flags = { if (offline) error("offline") else enabled })
        session.activate(admin.id)
        awaitRequests()
        assertEquals(enabled, FeatureFlags.flags.value)
        Analytics.track(AnalyticsEventType.OPS, "buffered")
        assertEquals(1, Analytics.buffer.size)
        offline = true
        session.activate(admin.id)
        assertEquals(admin, session.currentProfile.value)
        awaitRequests()
        assertEquals(admin, session.currentProfile.value)
        assertTrue(FeatureFlags.flags.value.isEmpty())
        assertTrue(Analytics.buffer.isEmpty())
        assertNull(Analytics.userId)

        offline = false
        session.activate(admin.id)
        awaitRequests()
        assertEquals(enabled, FeatureFlags.flags.value)
        session.refreshFailed()
        assertTrue(FeatureFlags.flags.value.isEmpty())
        assertEquals(admin, session.currentProfile.value)
    }

    @Test
    fun sameUserRefreshDropsRevokedRoleWhileNewFlagsArePending() = runBlocking {
        val release = CompletableDeferred<Unit>()
        val updated = admin.copy(role = "tutor")
        var refreshed = false
        val session = account(
            profile = { if (refreshed) updated else admin },
            flags = {
                if (refreshed) {
                    release.await()
                    emptyMap()
                } else enabled
            },
        )
        session.activate(admin.id)
        awaitRequests()
        assertEquals(admin, session.currentProfile.value)
        refreshed = true
        session.activate(admin.id)
        yield()
        assertNull(session.currentProfile.value)
        assertNull(Analytics.role)
        assertTrue(FeatureFlags.flags.value.isEmpty())
        release.complete(Unit)
        awaitRequests()
        assertEquals(updated, session.currentProfile.value)
        assertNull(Analytics.role)
    }

    @Test
    fun olderSameUserProfileCannotUndoNewerRefresh() = runBlocking {
        val release = CompletableDeferred<Unit>()
        val updated = admin.copy(role = "parent")
        var reads = 0
        var starts = 0
        val session = account(
            profile = {
                if (++reads == 1) {
                    release.awaitIgnoringCancellation()
                    admin
                } else updated
            },
            flags = { if (reads == 1) enabled else emptyMap() },
            ready = { starts++ },
        )
        session.activate(admin.id)
        yield()
        session.activate(admin.id)
        assertEquals(updated, withTimeout(2_000) { session.currentProfile.filterNotNull().first() })
        release.complete(Unit)
        awaitRequests()
        assertEquals(updated, session.currentProfile.value)
        assertNull(Analytics.role)
        assertTrue(FeatureFlags.flags.value.isEmpty())
        assertEquals(1, starts)
    }

    @Test
    fun switchingAccountsImmediatelyDropsCachedFlagsAndRejectsWrongProfile() = runBlocking {
        val session = account()
        session.activate(admin.id)
        awaitRequests()
        assertEquals(enabled, FeatureFlags.flags.value)
        currentUser = tutor.id
        session.activate(tutor.id)
        assertTrue(FeatureFlags.flags.value.isEmpty())
        assertNull(session.currentProfile.value)
        awaitRequests()
        assertNotNull(session.profileError.value)
        assertNull(session.currentProfile.value)
        assertNull(Analytics.userId)
        assertTrue(FeatureFlags.flags.value.isEmpty())
    }
}
