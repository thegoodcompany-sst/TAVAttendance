package com.example.tavattendance

import com.example.tavattendance.data.models.AttendanceStatus
import com.example.tavattendance.data.models.KioskSession
import com.example.tavattendance.data.service.KioskAttendanceDataSource.decodeKioskEntries
import com.example.tavattendance.data.service.KioskAttendanceDataSource.fetchKioskEntries
import com.example.tavattendance.data.service.KioskAttendanceDataSource.singaporeDateIso
import io.github.jan.supabase.createSupabaseClient
import io.github.jan.supabase.exceptions.RestException
import io.github.jan.supabase.logging.LogLevel
import io.github.jan.supabase.postgrest.Postgrest
import io.github.jan.supabase.postgrest.postgrest
import io.ktor.client.engine.HttpClientEngineBase
import io.ktor.client.engine.HttpClientEngineConfig
import io.ktor.client.engine.callContext
import io.ktor.client.plugins.HttpTimeoutCapability
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpProtocolVersion
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.OutgoingContent
import io.ktor.http.headersOf
import io.ktor.util.date.GMTDate
import io.ktor.utils.io.ByteReadChannel
import io.ktor.utils.io.InternalAPI
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.format.DateTimeParseException
import java.util.Date

class KioskClassRostersTest {
    private val midnight = Date.from(Instant.parse("2026-12-11T16:00:00Z"))
    private val first = "10000000-0000-0000-0000-000000000001"
    private val second = "10000000-0000-0000-0000-000000000002"
    private val shared = "a0000000-0000-0000-0000-000000000001"
    private val other = "a0000000-0000-0000-0000-000000000002"
    private val unmarked = """
        {"student_id":"$shared","full_name":"Shared","status":null,"marked_at":null,
         "absence_informed":null,"avatar_url":null,"late_reason":null,"dismissed_at":null}
    """.trimIndent()
    private val session = """{"id":"$first","schedule_time":null,"started_at":null,"ended_at":null,"roster":[$unmarked]}"""

    private fun snapshot(sessions: String, day: String = "2026-12-12") =
        """{"session_date":"$day","sessions":[$sessions]}"""

    @Test
    fun mergesInSessionOrderAndKeepsLatestMarkByInstant() {
        val late = """
            {"student_id":"$shared","full_name":"Shared","status":"late",
             "marked_at":"2026-12-12T19:15:00+08:00","absence_informed":null,"avatar_url":"picture",
             "late_reason":"Traffic","dismissed_at":"2026-12-12T21:00:00+08:00"}
        """
        val absent = """
            {"student_id":"${shared.uppercase()}","full_name":"Changed","status":"absent",
             "marked_at":"2026-12-12T11:15:00.123456+00:00","absence_informed":false,
             "avatar_url":null,"late_reason":null,"dismissed_at":null}
        """
        val another = unmarked.replace(shared, other).replace("Shared", "Another")
        val entries = decodeKioskEntries(snapshot("""
            {"id":"$second","schedule_time":"19:00","started_at":"2026-12-12T11:00:00Z","ended_at":"2026-12-12T13:00:00Z","roster":[$late]},
            {"id":"$first","schedule_time":"20:00:00","started_at":null,"ended_at":null,"roster":[$another,$absent]}
        """), midnight)
        assertEquals(listOf(other, shared), entries.map { it.studentId })
        assertNull(entries.first().status)
        val merged = entries.last()
        assertTrue(merged.isClosed)
        assertTrue(!entries.first().isClosed)
        assertEquals("Shared", merged.fullName)
        assertEquals("picture", merged.avatarUrl)
        assertEquals(AttendanceStatus.late, merged.status)
        assertEquals("2026-12-12T11:15:00.123456+00:00", merged.markedAt)
        assertEquals(false, merged.absenceInformed)
        assertEquals(
            listOf(
                KioskSession(second, "19:00", "2026-12-12T11:00:00Z", AttendanceStatus.late, "2026-12-12T19:15:00+08:00", "2026-12-12T13:00:00Z"),
                KioskSession(first, "20:00:00", null, AttendanceStatus.absent, "2026-12-12T11:15:00.123456+00:00"),
            ),
            merged.sessions,
        )
    }

    @Test
    fun identicalNamesAcrossClassesStayDistinctAndOrderedById() {
        val another = session.replace(first, second).replace(shared, other)
        val entries = decodeKioskEntries(snapshot("$another,$session"), midnight)
        assertEquals(listOf(shared, other), entries.map { it.studentId })
    }

    @Test
    fun emptySessionsOrRostersAreValidOnlyForTodayInSingapore() {
        assertTrue(decodeKioskEntries(snapshot(""), midnight).isEmpty())
        assertTrue(decodeKioskEntries(snapshot(session.replace(unmarked, "")), midnight).isEmpty())
        assertThrows(IllegalArgumentException::class.java) {
            decodeKioskEntries(snapshot(session), Date(midnight.time - 1))
        }
        assertThrows(IllegalArgumentException::class.java) {
            decodeKioskEntries(snapshot("", "2026-12-11"), midnight)
        }
    }

    @Test
    fun missingFieldsOrUnknownStatusCannotBecomeAnEmptyOrUnmarkedRoster() {
        for (body in listOf(
            "null", "[]", "{}", "[${snapshot(session)}]",
            snapshot(session.replace(",\"roster\":[$unmarked]", "")),
            snapshot(session.replace("\"ended_at\":null,", "")),
            snapshot(session.replace("\"started_at\":null,", "")),
            snapshot(session.replace("\"status\":null,", "")),
            snapshot(session.replace("\"status\":null", "\"status\":\"away\"")),
        )) {
            assertThrows(SerializationException::class.java) { decodeKioskEntries(body, midnight) }
        }
    }

    @Test
    fun malformedIdsAndRepeatedMembershipRejectTheEntireSnapshot() {
        for (sessions in listOf(
            session.replace(first, "invalid"),
            session.replace(shared, "invalid"),
            session.replace("Shared", " "),
            "$session,$session",
            session.replace(unmarked, "$unmarked,$unmarked"),
        )) {
            assertThrows(IllegalArgumentException::class.java) {
                decodeKioskEntries(snapshot(sessions), midnight)
            }
        }
    }

    @Test
    fun absenceRequiresABooleanOrNull() {
        val absent = session.replace("\"status\":null", "\"status\":\"absent\"")
            .replace("\"marked_at\":null", "\"marked_at\":\"2026-12-12T11:00:00Z\"")
        fun withFlag(flag: String) = snapshot(absent.replace("\"absence_informed\":null", "\"absence_informed\":$flag"))
        for (invalid in listOf("\"false\"", "1")) {
            assertThrows(IllegalArgumentException::class.java) { decodeKioskEntries(withFlag(invalid), midnight) }
        }
        assertEquals(true, decodeKioskEntries(withFlag("true"), midnight).single().absenceInformed)
        assertNull(decodeKioskEntries(withFlag("null"), midnight).single().absenceInformed)
    }

    @Test
    fun malformedTimesCannotSilentlyChangeSignInOrDisplayedMarks() {
        for (field in listOf("schedule_time", "started_at", "ended_at", "marked_at", "dismissed_at")) {
            assertThrows(DateTimeParseException::class.java) {
                decodeKioskEntries(snapshot(session.replace("\"$field\":null", "\"$field\":\"invalid\"")), midnight)
            }
        }
    }

    @Test
    fun onePostLoadsTheScalarResponseAndADenialDoesNotFallBack() = runBlocking {
        val transport = KioskTransport(snapshot("$session,${session.replace(first, second)}", singaporeDateIso()))
        val client = createSupabaseClient("https://example.invalid", "synthetic") {
            defaultLogLevel = LogLevel.NONE
            httpEngine = transport
            install(Postgrest)
        }
        try {
            val entry = fetchKioskEntries(client.postgrest).single()
            assertEquals(listOf(first, second), entry.sessions.map { it.id })
            val request = "POST /rest/v1/rpc/prepare_kiosk_roster"
            assertEquals(listOf(request), transport.requests)
            transport.status = HttpStatusCode.Forbidden
            transport.response = """{"code":"42501","message":"denied"}"""
            val failure = runCatching { fetchKioskEntries(client.postgrest) }.exceptionOrNull()
            assertEquals(403, (failure as RestException).statusCode)
            assertEquals(listOf(request, request), transport.requests)
        } finally {
            client.close()
            transport.close()
        }
    }

}

@OptIn(InternalAPI::class)
internal class KioskTransport(var response: String) : HttpClientEngineBase("kiosk-test") {
    override val config = HttpClientEngineConfig()
    override val supportedCapabilities = setOf(HttpTimeoutCapability)
    val requests = mutableListOf<String>()
    var authorization: List<String>? = null
    var status = HttpStatusCode.OK
    var lostResponse = false
    lateinit var params: JsonObject

    override suspend fun execute(data: HttpRequestData): HttpResponseData {
        requests += "${data.method.value} ${data.url.encodedPath}"
        authorization = data.headers.getAll("Authorization")
        if (data.url.encodedPath.endsWith("/apply_kiosk_attendance")) {
            val content = data.body as OutgoingContent.ByteArrayContent
            params = Json.parseToJsonElement(content.bytes().decodeToString()).jsonObject
        }
        if (lostResponse) throw java.io.IOException("Lost response")
        return HttpResponseData(
            status, GMTDate(), headersOf("Content-Type", "application/json"), HttpProtocolVersion.HTTP_1_1,
            ByteReadChannel(response), callContext(),
        )
    }
}
