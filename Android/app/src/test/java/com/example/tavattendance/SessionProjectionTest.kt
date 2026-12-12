package com.example.tavattendance

import com.example.tavattendance.data.models.Session
import com.example.tavattendance.data.service.SessionAttendanceDataSource
import io.github.jan.supabase.createSupabaseClient
import io.github.jan.supabase.logging.LogLevel
import io.github.jan.supabase.postgrest.Postgrest
import io.ktor.client.engine.HttpClientEngineBase
import io.ktor.client.engine.HttpClientEngineConfig
import io.ktor.client.engine.callContext
import io.ktor.client.plugins.HttpTimeoutCapability
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpProtocolVersion
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import io.ktor.util.date.GMTDate
import io.ktor.utils.io.ByteReadChannel
import io.ktor.utils.io.InternalAPI
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class SessionProjectionTest {
    @OptIn(InternalAPI::class)
    @Test
    fun listOmitsNotesAndSubstituteButOpeningTheSessionLoadsBoth() = runBlocking {
        val fields = """
            "id":"s1","class_id":"c1","session_date":"2026-12-10","topic":"Fractions",
            "started_at":"2026-12-10T11:00:00Z","ended_at":"2026-12-10T12:00:00Z"
        """
        val transport = object : HttpClientEngineBase("session-test") {
            override val config = HttpClientEngineConfig()
            override val supportedCapabilities = setOf(HttpTimeoutCapability)
            val requests = mutableListOf<HttpRequestData>()

            override suspend fun execute(data: HttpRequestData): HttpResponseData {
                requests += data
                val body = if (data.url.parameters["id"] != null) {
                    """[{$fields,"notes":"Review halves","sub_tutor_id":"t1"}]"""
                } else {
                    """[{$fields}]"""
                }
                return HttpResponseData(
                    HttpStatusCode.OK, GMTDate(), headersOf("Content-Type", "application/json"),
                    HttpProtocolVersion.HTTP_1_1, ByteReadChannel(body), callContext(),
                )
            }
        }
        val client = createSupabaseClient("https://example.invalid", "synthetic") {
            defaultLogLevel = LogLevel.NONE
            httpEngine = transport
            install(Postgrest)
        }
        try {
            val listed = SessionAttendanceDataSource.fetchSessions("c1", client).single()
            val detail = SessionAttendanceDataSource.fetchSession(listed.id, client)
            assertEquals(
                Session(
                    "s1", "c1", "2026-12-10", "Fractions",
                    startedAt = "2026-12-10T11:00:00Z", endedAt = "2026-12-10T12:00:00Z",
                ),
                listed,
            )
            assertEquals(listed.copy(notes = "Review halves", subTutorId = "t1"), detail)

            assertEquals(2, transport.requests.size)
            val (listQuery, detailQuery) = transport.requests.map {
                assertEquals("GET", it.method.value)
                assertEquals("/rest/v1/sessions", it.url.encodedPath)
                it.url.parameters
            }
            val listColumns = setOf("id", "class_id", "session_date", "topic", "started_at", "ended_at")
            assertEquals(listColumns, listQuery["select"]?.split(',')?.toSet())
            assertEquals("eq.c1", listQuery["class_id"])
            assertEquals("session_date.desc", listQuery["order"]?.substringBefore(".nulls"))
            assertEquals(listColumns + setOf("notes", "sub_tutor_id"), detailQuery["select"]?.split(',')?.toSet())
            assertEquals("eq.s1", detailQuery["id"])
        } finally {
            client.close()
            transport.close()
        }
    }
}
