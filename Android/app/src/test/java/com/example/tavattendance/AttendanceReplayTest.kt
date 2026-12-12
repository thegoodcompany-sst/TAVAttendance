package com.example.tavattendance

import com.example.tavattendance.core.Analytics
import com.example.tavattendance.core.AnalyticsEventType
import com.example.tavattendance.data.models.Profile
import com.example.tavattendance.data.models.Session
import com.example.tavattendance.data.models.TAVClass
import com.example.tavattendance.data.service.AttendanceReplay
import com.example.tavattendance.data.service.FeatureFlags
import com.example.tavattendance.data.service.SessionAttendanceDataSource
import com.example.tavattendance.data.service.SessionEndResult
import com.example.tavattendance.data.service.autoEndIfExpired
import com.example.tavattendance.data.store.PendingAttendanceOwnership
import com.example.tavattendance.data.store.PendingAttendanceRecord
import com.example.tavattendance.data.store.isPermanentAttendanceRejection
import com.example.tavattendance.data.store.recordsAfterSync
import com.example.tavattendance.data.store.syncOfflineAttendance
import io.github.jan.supabase.auth.Auth
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.auth.minimalConfig
import io.github.jan.supabase.auth.user.UserInfo
import io.github.jan.supabase.auth.user.UserSession
import io.github.jan.supabase.createSupabaseClient
import io.github.jan.supabase.exceptions.RestException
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
import io.ktor.http.content.OutgoingContent
import io.ktor.http.headersOf
import io.ktor.util.date.GMTDate
import io.ktor.utils.io.ByteReadChannel
import io.ktor.utils.io.InternalAPI
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test
import java.time.Instant
import java.util.Date

class AttendanceReplayTest {
    private val owner = "10000000-0000-0000-0000-000000000001"
    private val other = "20000000-0000-0000-0000-000000000002"
    private val ownership = PendingAttendanceOwnership().apply { setOwner(owner) }
    private val token = requireNotNull(ownership.tokenFor(owner))
    private val records = listOf(
        PendingAttendanceRecord(owner, "session", "student", null,
            clientMutationId = "mutation", markedAt = "2026-07-15T00:00:00Z")
    )
    private val transport = ReplayTransport()
    private val client = createSupabaseClient("https://example.invalid", "synthetic") {
        defaultLogLevel = LogLevel.NONE
        httpEngine = transport
        install(Auth) { minimalConfig() }
        install(Postgrest)
    }

    @After
    fun close() = runBlocking {
        Analytics.setAccount(null)
        FeatureFlags.clear()
        client.close()
        transport.close()
    }

    @Test
    fun switchBetweenValidationAndSendCannotSubstituteTheNewAccount() = runBlocking {
        client.auth.awaitInitialization()
        assertThrows(SecurityException::class.java) { AttendanceReplay(client, records) }
        client.auth.importSession(session(owner, "first"))
        val replay = AttendanceReplay(client, records)
        client.auth.importSession(session(other, "second"))
        assertThrows(SecurityException::class.java) { AttendanceReplay(client, records) }

        assertEquals(1, replay.send().synced)
        assertEquals("/rest/v1/rpc/sync_attendance", transport.path)
        val record = transport.params.getValue("records").jsonArray.single().jsonObject
        assertEquals("mutation", record.getValue("client_mutation_id").jsonPrimitive.content)
        assertFalse("ownerUserId" in record)
        assertEquals(listOf("Bearer first"), transport.authorization)
        assertEquals(other, client.auth.currentUserOrNull()?.id)
    }

    @Test
    fun expiredBearerRemainsRetryableWithAFreshSessionForTheOwner() = runBlocking {
        client.auth.awaitInitialization()
        client.auth.importSession(session(owner, "expired"))
        val failure = runCatching {
            AttendanceReplay(client, records).send()
        }.exceptionOrNull()
        assertEquals(401, (failure as RestException).statusCode)
        assertFalse(isPermanentAttendanceRejection(failure))

        client.auth.importSession(session(owner, "refreshed"))
        AttendanceReplay(client, records).send()
        assertEquals(listOf("Bearer refreshed"), transport.authorization)
    }

    @Test
    fun endChecksCurrentAccountAndReadableQueueBeforeSending() = runBlocking {
        client.auth.awaitInitialization()
        client.auth.importSession(session(owner, "first"))
        suspend fun end(queue: List<PendingAttendanceRecord>?) =
            SessionAttendanceDataSource.endSession("session", token, { queue }, client)

        assertEquals(SessionEndResult.UNAVAILABLE, end(null))
        assertEquals(SessionEndResult.UNAVAILABLE, end(listOf(records.single().copy(ownerUserId = other))))
        assertEquals(SessionEndResult.PENDING, end(records))
        assertEquals(SessionEndResult.PENDING, end(listOf(records.single().copy(isQuarantined = true))))
        client.auth.importSession(session(other, "second"))
        assertEquals(SessionEndResult.UNAVAILABLE, end(emptyList()))
        client.auth.importSession(session(owner, "third"))
        ownership.setOwner(null)
        ownership.setOwner(owner)
        assertEquals(SessionEndResult.UNAVAILABLE, end(emptyList()))
        assertEquals(0, transport.requests)
    }

    @Test
    fun expiredClassWaitsForSuccessfulReplayOnReconnectAndIgnoresOtherSessions() = runBlocking {
        client.auth.awaitInitialization()
        client.auth.importSession(session(owner, "expired"))
        val cls = TAVClass("class", "Math", scheduleTime = "19:00", canOperateTodaySession = true)
        val today = Session("session", cls.id, "2026-07-15", startedAt = "2026-07-15T11:00:00Z")
        val now = Date.from(Instant.parse("2026-07-15T12:05:00Z"))
        val unrelated = records.single().copy(sessionId = "other", clientMutationId = "keep", isQuarantined = true)
        var queue = records + unrelated
        suspend fun autoEnd() = autoEndIfExpired(cls, listOf(today), now) { id ->
            SessionAttendanceDataSource.endSession(id, token, { queue }, client)
        }
        suspend fun sync() = syncOfflineAttendance(queue.filterNot { it.isQuarantined }, token, send = { batch ->
            AttendanceReplay(client, batch).send()
            queue = recordsAfterSync(queue, batch.map { it.clientMutationId }.toSet())
        }, quarantine = { error("Retryable failure quarantined") })

        assertEquals(SessionEndResult.PENDING, autoEnd())
        assertEquals(0, transport.requests)
        assertEquals(401, (runCatching { sync() }.exceptionOrNull() as RestException).statusCode)
        assertEquals(SessionEndResult.PENDING, autoEnd())
        assertEquals(1, transport.requests)

        client.auth.importSession(session(owner, "refreshed"))
        sync()
        assertEquals(listOf(unrelated), queue)
        assertEquals(SessionEndResult.ENDED, autoEnd())
        assertEquals(3, transport.requests)
        assertEquals("/rest/v1/rpc/set_session_lifecycle", transport.path)
        assertEquals("session", transport.params.getValue("p_session_id").jsonPrimitive.content)
        assertEquals("end", transport.params.getValue("p_action").jsonPrimitive.content)
        assertEquals(listOf("Bearer refreshed"), transport.authorization)
    }

    @Test
    fun analyticsDropsOldEventsWhenSdkChangesBeforeOrDuringFlush() = runBlocking {
        client.auth.awaitInitialization()
        client.auth.importSession(session(owner, "first"))
        FeatureFlags.replace(mapOf(FeatureFlags.ANALYTICS to true))
        Analytics.setAccount(Profile(owner, "A", "admin"))
        repeat(101) { Analytics.track(AnalyticsEventType.OPS, "example") }
        transport.onRequest = { client.auth.importSession(session(other, "second")) }
        requireNotNull(Analytics.flushNow { client }).join()
        assertEquals(1, transport.requests)
        assertEquals("/rest/v1/rpc/submit_app_events", transport.path)
        assertEquals(100, transport.params.getValue("p_events").jsonArray.size)
        assertEquals(listOf("Bearer first"), transport.authorization)

        Analytics.track(AnalyticsEventType.OPS, "stale")
        requireNotNull(Analytics.flushNow { client }).join()
        assertEquals(1, transport.requests)
        assertEquals(0, Analytics.buffer.size)
    }

    private fun session(id: String, token: String) = UserSession(
        accessToken = token,
        refreshToken = "synthetic",
        expiresIn = 3600,
        tokenType = "bearer",
        user = UserInfo(id = id, aud = "authenticated"),
    )

    @OptIn(InternalAPI::class)
    private class ReplayTransport : HttpClientEngineBase("attendance-test") {
        override val config = HttpClientEngineConfig()
        override val supportedCapabilities = setOf(HttpTimeoutCapability)
        var authorization: List<String>? = null
        var requests = 0
        var path = ""
        var params = Json.parseToJsonElement("{}").jsonObject
        var onRequest: suspend () -> Unit = {}

        override suspend fun execute(data: HttpRequestData): HttpResponseData {
            requests++
            path = data.url.encodedPath
            authorization = data.headers.getAll("Authorization")
            val content = data.body as OutgoingContent.ByteArrayContent
            params = Json.parseToJsonElement(content.bytes().decodeToString()).jsonObject
            onRequest()
            val expired = authorization == listOf("Bearer expired")
            val body = if (expired) """{"code":"PGRST303","message":"JWT expired"}""" else """{"synced":1}"""
            return HttpResponseData(
                if (expired) HttpStatusCode.Unauthorized else HttpStatusCode.OK,
                GMTDate(), headersOf("Content-Type", "application/json"), HttpProtocolVersion.HTTP_1_1,
                ByteReadChannel(body), callContext(),
            )
        }
    }
}
