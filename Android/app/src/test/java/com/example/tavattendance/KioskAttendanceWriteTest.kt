package com.example.tavattendance

import com.example.tavattendance.data.models.AttendanceStatus
import com.example.tavattendance.data.models.KioskAction
import com.example.tavattendance.data.models.KioskEntry
import com.example.tavattendance.data.models.KioskSession
import com.example.tavattendance.data.service.KioskAttendanceDataSource.Write
import com.example.tavattendance.data.service.KioskAttendanceDataSource.decodeKioskEntries
import io.github.jan.supabase.auth.Auth
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.auth.minimalConfig
import io.github.jan.supabase.auth.user.UserInfo
import io.github.jan.supabase.auth.user.UserSession
import io.github.jan.supabase.createSupabaseClient
import io.github.jan.supabase.exceptions.RestException
import io.github.jan.supabase.logging.LogLevel
import io.github.jan.supabase.postgrest.Postgrest
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.time.Instant
import java.util.Date
import java.util.UUID

class KioskAttendanceWriteTest {
    private val owner = "10000000-0000-0000-0000-000000000001"
    private val student = "20000000-0000-0000-0000-000000000001"
    private val first = "30000000-0000-0000-0000-000000000001"
    private val second = "30000000-0000-0000-0000-000000000002"
    private val firstTime = "2026-12-12T11:05:43.123456+00:00"
    private val secondTime = "2026-12-12T11:05:43.123457+00:00"
    private val card = KioskEntry(
        student, "Student", null, listOf(KioskSession(first, "19:00", null), KioskSession(second, "20:00", null)),
    )
    private val transport = KioskTransport("[]")
    private val client = createSupabaseClient("https://example.invalid", "synthetic") {
        defaultLogLevel = LogLevel.NONE
        httpEngine = transport
        install(Auth) { minimalConfig() }
        install(Postgrest)
    }

    private fun session(id: String, token: String) = UserSession(
        accessToken = token,
        refreshToken = "synthetic",
        expiresIn = 3600,
        tokenType = "bearer",
        user = UserInfo(id = id, aud = "authenticated"),
    )

    @Before
    fun login() = runBlocking {
        client.auth.awaitInitialization()
        client.auth.importSession(session(owner, "first"))
    }

    @After
    fun close() = runBlocking {
        client.close()
        transport.close()
    }

    private fun row(id: String, status: String?, time: String?, informed: Boolean? = null) = buildJsonObject {
        put("session_id", id)
        put("status", status)
        put("marked_at", time)
        put("absence_informed", informed)
        put("late_reason", JsonNull)
    }

    private val onTime = row(first, "present", firstTime)
    private val late = row(second, "late", secondTime)
    private val cleared = "[${row(first, null, null)},${row(second, null, null)}]"
    private val mutations = mutableSetOf<String>()

    private fun verifyRequest(action: String, informed: Boolean?, firstAt: String?, secondAt: String?) {
        val params = transport.params
        assertEquals(setOf("p_student_id", "p_sessions", "p_action", "p_absence_informed"), params.keys)
        assertEquals(JsonPrimitive(student), params["p_student_id"])
        assertEquals(JsonPrimitive(action), params["p_action"])
        assertEquals(JsonPrimitive(informed), params["p_absence_informed"])
        val rows = params.getValue("p_sessions").jsonArray
        assertEquals(2, rows.size)
        for ((i, item) in rows.withIndex()) {
            val fields = item.jsonObject
            assertEquals(setOf("session_id", "observed_marked_at", "client_mutation_id"), fields.keys)
            assertEquals(JsonPrimitive(if (i == 0) first else second), fields["session_id"])
            assertEquals(JsonPrimitive(if (i == 0) firstAt else secondAt), fields["observed_marked_at"])
            val mutation = fields.getValue("client_mutation_id").jsonPrimitive.content
            assertEquals(UUID.fromString(mutation).toString(), mutation)
            assertTrue(mutations.add(mutation))
        }
    }

    @Test
    fun aClosedSessionBlocksTheWholeWriteBeforeSending() {
        val mixed = card.copy(sessions = listOf(card.sessions.first(), card.sessions.last().copy(endedAt = secondTime)))
        for (action in KioskAction.entries) {
            assertThrows(IllegalArgumentException::class.java) { Write(owner, mixed, action, client) }
        }
        assertTrue(transport.requests.isEmpty())
    }

    @Test
    fun eachTapIsOnePostAndUsesThePreviousServerObservationsEvenWhenRepliesReverseOrder() = runBlocking {
        val observed = "2026-12-12T19:01:05.654321+08:00"
        val loaded = decodeKioskEntries("""
            {"session_date":"2026-12-12","sessions":[
              {"id":"$first","schedule_time":"19:00","started_at":null,"ended_at":null,"roster":[
                {"student_id":"$student","full_name":"Student","status":null,"marked_at":null,
                 "absence_informed":null,"avatar_url":null,"late_reason":null,"dismissed_at":null}]},
              {"id":"$second","schedule_time":"20:00","started_at":null,"ended_at":null,"roster":[
                {"student_id":"$student","full_name":"Student","status":"absent","marked_at":"$observed",
                 "absence_informed":true,"avatar_url":null,"late_reason":null,"dismissed_at":null}]}]}
        """, Date.from(Instant.parse("2026-12-12T11:00:00Z"))).single()

        transport.response = cleared
        val empty = Write(owner, loaded, KioskAction.Clear, client).send()
        verifyRequest("clear", null, null, observed)
        assertEquals(card, empty)
        transport.response = "[$late,$onTime]"
        val arrived = Write(owner, empty, KioskAction.SignIn, client).send()
        verifyRequest("sign_in", null, null, null)
        assertEquals(AttendanceStatus.late, arrived.status)
        assertEquals(secondTime, arrived.markedAt)
        assertEquals(listOf(AttendanceStatus.present, AttendanceStatus.late), arrived.sessions.map { it.status })
        assertEquals(listOf(firstTime, secondTime), arrived.sessions.map { it.observedMarkedAt })

        transport.response = "[${row(first, "absent", firstTime, false)},${row(second, "absent", secondTime, false)}]"
        val absent = Write(owner, arrived, KioskAction.MarkAbsentNoNotice, client).send()
        verifyRequest("absent", false, firstTime, secondTime)
        assertEquals(false, absent.absenceInformed)
        assertEquals(AttendanceStatus.absent, absent.status)
        assertEquals(List(3) { "POST /rest/v1/rpc/apply_kiosk_attendance" }, transport.requests)
    }

    @Test
    fun manualActionsHonorTheRequestedStatusAndFlag() = runBlocking {
        for ((action, status, flag) in listOf(
            Triple(KioskAction.MarkPresent, "present", null),
            Triple(KioskAction.MarkLate, "late", null),
            Triple(KioskAction.MarkAbsentInformed, "absent", true),
        )) {
            transport.response = "[${row(first, status, firstTime, flag)},${row(second, status, secondTime, flag)}]"
            val saved = Write(owner, card, action, client).send()
            verifyRequest(status, flag, null, null)
            assertEquals(status, saved.status?.name)
            assertEquals(flag, saved.absenceInformed)
            assertEquals(secondTime, saved.markedAt)
        }
    }

    @Test
    fun malformedOrPartialResponsesNeverConfirmAnySession() = runBlocking {
        val invalid = listOf(
            "null", "[]", "[$onTime]", "[$onTime,$onTime]", "[$onTime,$late,$late]",
            "[$onTime,${row(owner, "late", secondTime)}]",
            "[$onTime,${row(second, "absent", secondTime)}]",
            "[$onTime,${row(second, "late", null)}]",
            "[$onTime,${row(second, "late", "invalid")}]",
            "[$onTime,${row(second, "late", secondTime, false)}]",
            "[$onTime,$late]".replace("\"marked_at\":\"$firstTime\",", ""),
            "[$onTime,$late]".replace("\"late_reason\":null", "\"missing\":null"),
        )
        for (response in invalid) {
            transport.response = response
            assertTrue(runCatching { Write(owner, card, KioskAction.SignIn, client).send() }.isFailure)
        }
        transport.response = "[${row(first, null, firstTime)},${row(second, null, null)}]"
        assertTrue(runCatching { Write(owner, card, KioskAction.Clear, client).send() }.isFailure)
        transport.response = "[$onTime,$late]"
        assertTrue(runCatching { Write(owner, card, KioskAction.MarkPresent, client).send() }.isFailure)
        transport.response = "[${row(first, "absent", firstTime, true)},${row(second, "absent", secondTime, false)}]"
        assertTrue(runCatching { Write(owner, card, KioskAction.MarkAbsentInformed, client).send() }.isFailure)
        assertEquals(invalid.size + 3, transport.requests.size)
        assertNull(card.status)
        assertTrue(card.sessions.all { it.observedMarkedAt == null })
    }

    @Test
    fun switchBeforeSendCannotSubstituteTheNewAccountsBearer() = runBlocking {
        transport.response = "[$onTime,$late]"
        val write = Write(owner, card, KioskAction.SignIn, client)
        client.auth.importSession(session("40000000-0000-0000-0000-000000000001", "second"))
        assertThrows(SecurityException::class.java) { Write(owner, card, KioskAction.SignIn, client) }
        write.send()
        assertEquals(listOf("Bearer first"), transport.authorization)
        assertEquals(1, transport.requests.size)
    }

    @Test
    fun conflictsDenialsAndLostResponsesPropagateWithoutRetryOrFallback() = runBlocking {
        for ((status, code) in listOf(HttpStatusCode.Conflict to "TA002", HttpStatusCode.Forbidden to "42501")) {
            transport.status = status
            transport.response = """{"code":"$code","message":"failed"}"""
            val failure = runCatching { Write(owner, card, KioskAction.SignIn, client).send() }.exceptionOrNull()
            assertEquals(status.value, (failure as RestException).statusCode)
        }
        transport.lostResponse = true
        assertTrue(runCatching { Write(owner, card, KioskAction.SignIn, client).send() }.isFailure)
        assertEquals(List(3) { "POST /rest/v1/rpc/apply_kiosk_attendance" }, transport.requests)
    }
}
