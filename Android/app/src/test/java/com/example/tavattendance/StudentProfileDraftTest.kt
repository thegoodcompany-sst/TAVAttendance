package com.example.tavattendance

import com.example.tavattendance.screens.MessageDraft
import com.example.tavattendance.screens.ResultDraft
import com.example.tavattendance.screens.profileStateKey
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class StudentProfileDraftTest {
    @Test
    fun differentGuardiansOfSameChildDoNotShareProfileState() {
        assertNotEquals(
            profileStateKey("child", true, false, "first"),
            profileStateKey("child", true, false, "second")
        )
    }

    @Test
    fun unconfirmedSendKeepsDraftAndRequiresManualRetry() = runBlocking {
        val draft = MessageDraft()
        draft.subject = "Question"
        draft.body = "When is the next lesson?"
        var attempts = 0
        draft.send.submit(write = {
            attempts++
            error("private server details")
        }) { fail("Unconfirmed send cleared the form") }
        assertEquals(1, attempts)
        assertEquals("Question", draft.subject)
        assertEquals("When is the next lesson?", draft.body)
        assertFalse(draft.send.busy)
        assertTrue(draft.send.error!!.contains("Refresh messages"))
        assertFalse(draft.send.error!!.contains("private"))
        draft.send.submit(write = { attempts++ }) { fail("Resent without checking") }
        assertEquals(1, attempts)
        draft.send.refreshed()
        var confirmed = false
        draft.send.submit(write = { attempts++ }) { confirmed = true }
        assertTrue(confirmed)
        assertNull(draft.send.error)
        assertEquals(2, attempts)
    }

    @Test
    fun doubleTapMakesOneRequestAndUnconfirmedSavePreservesInput() = runBlocking {
        val draft = ResultDraft()
        draft.examName = "Practice"
        draft.scoreText = "19"
        draft.maxScoreText = "20"
        val response = CompletableDeferred<Unit>()
        val request = launch(start = CoroutineStart.UNDISPATCHED) {
            draft.save.submit(write = { response.await() }) { fail("Unconfirmed save cleared the form") }
        }
        assertTrue(draft.save.busy)
        var duplicate = false
        draft.save.submit(write = { duplicate = true }) { duplicate = true }
        assertFalse(duplicate)
        response.completeExceptionally(IllegalStateException("private server details"))
        request.join()
        assertFalse(draft.save.busy)
        assertTrue(draft.save.needsRefresh)
        assertEquals("Practice", draft.examName)
        assertEquals("19", draft.scoreText)
        assertEquals("20", draft.maxScoreText)
        assertTrue(draft.save.error!!.contains("Check the slips"))
        assertFalse(draft.save.error!!.contains("private"))
    }

    @Test
    fun cancellationReleasesWriteAndPropagates() = runBlocking {
        val draft = MessageDraft()
        try {
            draft.send.submit(write = { throw CancellationException() }) { fail() }
            fail("Cancellation swallowed")
        } catch (_: CancellationException) {
            assertFalse(draft.send.busy)
            assertNull(draft.send.error)
        }
    }
}
