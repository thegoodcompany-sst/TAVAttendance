package com.example.tavattendance

import com.example.tavattendance.core.Analytics
import com.example.tavattendance.core.AnalyticsEventType
import com.example.tavattendance.core.AppEvent
import com.example.tavattendance.data.models.Profile
import com.example.tavattendance.data.service.FeatureFlags
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Buffer + drop-on-failure behaviour of the analytics buffer. Pure JVM — never
 * touches Android or Supabase. Mirrors the iOS XCTest for the same seam: a failed
 * flush must discard the batch (no offline queue), and the buffer must stay bounded.
 */
class AnalyticsTest {
    private val admin = Profile("one", "A", "admin")

    @Before
    fun signIn() {
        FeatureFlags.replace(mapOf(FeatureFlags.ANALYTICS to true))
        Analytics.setAccount(admin)
    }

    @After
    fun reset() {
        Analytics.setAccount(null)
        FeatureFlags.clear()
    }

    @Test
    fun accountChangeDropsBufferedEventsAndCancelsOutstandingSends() = runBlocking {
        val entered = CompletableDeferred<Unit>()
        Analytics.track(AnalyticsEventType.OPS, "sending")
        val sending = requireNotNull(Analytics.flush {
            entered.complete(Unit)
            awaitCancellation()
        })
        withTimeout(2_000) { entered.await() }
        Analytics.track(AnalyticsEventType.OPS, "buffered")
        val oldSession = Analytics.buffer.single().sessionId
        Analytics.setAccount(admin)
        assertEquals(oldSession, Analytics.buffer.single().sessionId)

        Analytics.setAccount(null)
        Analytics.track(AnalyticsEventType.OPS, "signed_out")
        assertTrue(Analytics.buffer.isEmpty())
        assertNull(Analytics.flushNow())
        withTimeout(2_000) { sending.join() }
        assertTrue(sending.isCancelled)

        Analytics.setAccount(admin)
        Analytics.track(AnalyticsEventType.OPS, "new_session")
        assertNotEquals(oldSession, Analytics.buffer.single().sessionId)
        Analytics.setAccount(Profile("two", "B", "tutor"))
        assertTrue(Analytics.buffer.isEmpty())
    }

    @Test
    fun cancellingTheSenderCancelsTheFlushWithoutRequeueing() = runBlocking {
        Analytics.track(AnalyticsEventType.OPS, "app_launch")
        val send = requireNotNull(Analytics.flush { throw CancellationException() })
        send.join()
        assertTrue(send.isCancelled)
        assertTrue(Analytics.buffer.isEmpty())
    }

    @Test
    fun flush_dropsBatch_evenWhenSinkFails() = runBlocking {
        Analytics.track(AnalyticsEventType.OPS, "app_launch")
        Analytics.track(AnalyticsEventType.OPS, "kiosk_load")
        assertEquals(2, Analytics.buffer.size)

        var received: List<AppEvent>? = null
        Analytics.flush { batch ->
            received = batch
            throw RuntimeException("offline")
        }?.join()

        assertEquals(2, received?.size)              // the sink saw the batch
        assertTrue(Analytics.buffer.isEmpty())        // dropped despite the failure
    }

    @Test
    fun flush_isNoOp_whenBufferEmpty() = runBlocking {
        var called = false
        Analytics.flush { called = true }?.join()
        assertTrue(!called)
    }

    @Test
    fun record_capsBufferAtMax_sheddingOldest() {
        repeat(Analytics.MAX_BUFFERED + 10) { i ->
            Analytics.track(AnalyticsEventType.OPS, "e$i")
        }
        assertEquals(Analytics.MAX_BUFFERED, Analytics.buffer.size)
        // The 10 oldest were shed, so the first survivor is e10.
        assertEquals("e10", Analytics.buffer.first().name)
    }

    @Test
    fun analyticsTextRedactsPersonalIdentifiersAndBoundsLength() {
        val raw = "child@example.com S1234567D 123e4567-e89b-12d3-a456-426614174000 " + "x".repeat(250)
        val redacted = Analytics.redactText(raw)

        assertTrue("[email]" in redacted)
        assertTrue("[identifier]" in redacted)
        assertTrue("[id]" in redacted)
        assertTrue(redacted.length <= 200)
    }
}
