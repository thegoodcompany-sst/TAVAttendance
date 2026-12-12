package com.example.tavattendance

import com.example.tavattendance.data.models.Session
import com.example.tavattendance.data.service.startTodaySession
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class TodaySessionTest {
    private val today = Session("listed", "class", "2026-12-10", subTutorId = "substitute")
    private val calls = mutableListOf<String>()

    private suspend fun start(listed: List<Session>, server: Session = today): Session =
        startTodaySession(
            today.classId, today.sessionDate, listed,
            getOrCreate = { calls += "get:$it"; server },
            start = { calls += "start:$it" },
        )

    @Test
    fun preCreatedSessionStillRequiresLifecycleApprovalWithoutAnotherLookup() = runBlocking {
        assertSame(today, start(listOf(today)))
        assertEquals(listOf("start:listed"), calls)
    }

    @Test
    fun otherClassesAndEarlierSingaporeDatesCannotSupplyTheId() = runBlocking {
        val sessions = listOf(today.copy(classId = "other"), today.copy(sessionDate = "2026-12-09"))
        val created = today.copy(id = "created")
        assertSame(created, start(sessions, created))
        assertEquals(listOf("get:class", "start:created"), calls)
    }

    @Test
    fun anotherTutorMayHaveAlreadyStartedOrEndedTheNewlyDiscoveredSession() = runBlocking {
        val live = today.copy(startedAt = "19:00")
        val ended = live.copy(endedAt = "21:00")
        assertSame(live, start(emptyList(), live))
        assertSame(ended, start(emptyList(), ended))
        assertEquals(listOf("get:class", "get:class"), calls)
    }

    @Test
    fun rejectedListedSessionDoesNotFallBackToCreatingOrOpeningAnotherSession() = runBlocking {
        val rejected = SecurityException("Session is no longer eligible")
        val result = runCatching {
            startTodaySession(
                today.classId, today.sessionDate, listOf(today),
                getOrCreate = { error("Unexpected lookup") },
                start = { throw rejected },
            )
        }
        assertSame(rejected, result.exceptionOrNull())
    }
}
