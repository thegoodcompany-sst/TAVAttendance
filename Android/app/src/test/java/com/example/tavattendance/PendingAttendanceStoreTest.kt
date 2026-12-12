package com.example.tavattendance

import com.example.tavattendance.data.models.AttendanceWriteReceipt
import com.example.tavattendance.data.models.AttendanceStatus
import com.example.tavattendance.data.store.PendingAttendanceEnvelope
import com.example.tavattendance.data.store.PendingAttendanceOwnership
import com.example.tavattendance.data.store.PendingAttendanceRecord
import com.example.tavattendance.data.store.PendingQueueCipher
import com.example.tavattendance.data.store.activatePendingQueue
import com.example.tavattendance.data.store.correctedPendingRecord
import com.example.tavattendance.data.store.decodePendingQueue
import com.example.tavattendance.data.store.encodePendingQueue
import com.example.tavattendance.data.store.observedServerMarkedAt
import com.example.tavattendance.data.store.pendingRecordsBelongToOwner
import com.example.tavattendance.data.store.recordsAfterSync
import com.example.tavattendance.data.store.shouldQueueAttendanceFailure
import com.example.tavattendance.data.store.syncOfflineAttendance
import com.example.tavattendance.screens.PendingRoster
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import javax.crypto.KeyGenerator

class PendingAttendanceStoreTest {
    private val owner = "10000000-0000-0000-0000-000000000001"
    private val ownership = PendingAttendanceOwnership().apply { setOwner(owner) }
    private val ownerToken = requireNotNull(ownership.tokenFor(owner))
    private val queueKey by lazy { KeyGenerator.getInstance("AES").apply { init(256) }.generateKey() }

    private fun record(id: String, synced: Boolean = false, ownerUserId: String = owner) = PendingAttendanceRecord(
        ownerUserId = ownerUserId,
        sessionId = "session",
        studentId = "student",
        status = AttendanceStatus.present,
        clientMutationId = id,
        markedAt = "2026-07-15T00:00:00Z",
        isSynced = synced,
    )

    @Test
    fun offlineSyncChunks501Records() = runBlocking {
        val sizes = mutableListOf<Int>()
        val acknowledged = mutableListOf<Int>()
        syncOfflineAttendance((0..500).toList(), ownerToken, send = { batch ->
            require(batch.size <= 500)
            sizes.add(batch.size)
            acknowledged.addAll(batch)
            ownership.setOwner(owner)
        }, quarantine = { error("Valid record quarantined") })
        assertEquals(listOf(500, 1), sizes)
        assertEquals((0..500).toList(), acknowledged)
    }

    @Test
    fun clearingOwnerWhileFirstBatchIsPausedStopsCapturedRemainder() = runBlocking {
        val resume = CompletableDeferred<Unit>()
        val sizes = mutableListOf<Int>()
        val drain = launch(start = CoroutineStart.UNDISPATCHED) {
            syncOfflineAttendance((0..500).toList(), ownerToken, send = { batch ->
                sizes.add(batch.size)
                resume.await()
            }, quarantine = { error("Cancelled record quarantined") })
        }
        ownership.setOwner(null)
        assertNull(ownership.tokenFor(owner))
        ownership.setOwner(owner)
        assertFalse(ownerToken.isCurrent())
        assertTrue(requireNotNull(ownership.tokenFor(owner)).isCurrent())
        resume.complete(Unit)
        drain.join()
        assertTrue(drain.isCancelled)
        assertEquals(listOf(500), sizes)
    }

    @Test
    fun changedOwnerStopsFailedSplitBeforeQuarantineOrSiblingSend() = runBlocking {
        val attempts = mutableListOf<List<Int>>()
        val failure = runCatching {
            syncOfflineAttendance(listOf(1, 2), ownerToken, isPermanent = { true }, send = { batch ->
                attempts.add(batch)
                if (batch.size == 1) ownership.setOwner("20000000-0000-0000-0000-000000000002")
                throw SecurityException("permanent rejection")
            }, quarantine = { error("Cancelled record quarantined") })
        }.exceptionOrNull()
        assertTrue(failure is CancellationException)
        assertNull(ownership.tokenFor(owner))
        assertEquals(listOf(listOf(1, 2), listOf(1)), attempts)
    }

    @Test
    fun staleOwnerCannotStartSending() = runBlocking {
        ownership.setOwner(null)
        val failure = runCatching {
            syncOfflineAttendance(listOf(1), ownerToken,
                send = { error("Stale batch sent") },
                quarantine = { error("Cancelled record quarantined") },
            )
        }.exceptionOrNull()
        assertTrue(failure is CancellationException)
    }

    @Test
    fun cancelledCoroutineStopsEvenWhenSendReturnsNormally() = runBlocking {
        var attempts = 0
        val drain = launch {
            syncOfflineAttendance((0..500).toList(), ownerToken, send = {
                attempts++
                cancel()
            }, quarantine = { error("Cancelled record quarantined") })
        }
        drain.join()
        assertTrue(drain.isCancelled)
        assertEquals(1, attempts)
    }

    @Test
    fun offlineSyncIsolatesPermanentRejectionAndContinues() = runBlocking {
        val acknowledged = mutableListOf<Int>()
        val rejected = mutableListOf<Int>()
        syncOfflineAttendance((0..500).toList(), ownerToken, isPermanent = { it is SecurityException }, send = { batch ->
            if (7 in batch) throw SecurityException("permanent rejection")
            acknowledged.addAll(batch)
        }, quarantine = { rejected.add(it) })
        assertEquals(listOf(7), rejected)
        assertEquals((0..500).filter { it != 7 }, acknowledged)
    }

    @Test
    fun offlineSyncTransportFailureRetainsUnacknowledgedRemainder() = runBlocking {
        val acknowledged = mutableListOf<Int>()
        var attempts = 0
        try {
            syncOfflineAttendance((0..1000).toList(), ownerToken, send = { batch ->
                attempts++
                if (attempts == 2) throw java.io.IOException("offline")
                acknowledged.addAll(batch)
            }, quarantine = { error("Transport failure quarantined") })
            error("Expected transport failure")
        } catch (_: java.io.IOException) {
            assertEquals(2, attempts)
            assertEquals((0..499).toList(), acknowledged)
        }
    }

    @Test
    fun quarantineSurvivesReloadAndOnlyAcknowledgedIdsAreRemoved() {
        val rejected = record("rejected").copy(isQuarantined = true)
        val records = listOf(rejected, record("saved"), record("new-tap"))
        val reloaded = requireNotNull(decodePendingQueue(requireNotNull(encodePendingQueue(owner, records)), owner))
        val remaining = recordsAfterSync(reloaded, setOf("saved", "old-tap"))
        assertEquals(listOf("rejected", "new-tap"), remaining.map { it.clientMutationId })
        assertTrue(remaining.first().isQuarantined)
        val corrected = requireNotNull(correctedPendingRecord(rejected, AttendanceStatus.late, null, null, "retry", "later"))
        assertFalse(corrected.isQuarantined)
    }

    @Test
    fun failedOnlineCorrectionAndClearKeepQuarantineAfterReopening() {
        val rejected = record("rejected").copy(isQuarantined = true)
        for (status in listOf(AttendanceStatus.late, null)) {
            val fallback = correctedPendingRecord(
                rejected, status, null, null, "retry", "later", afterTransportFailure = true,
            )
            assertNull(fallback)
            val saved = requireNotNull(encodePendingQueue(owner, listOf(fallback ?: rejected)))
            val reopened = requireNotNull(decodePendingQueue(saved, owner))
            assertEquals(rejected, reopened.single())
            val pending = PendingRoster.forSession(rejected.sessionId, reopened)
            assertTrue(pending.hasQuarantinedAttendance)
            assertFalse(pending.hasSyncableAttendance)
            assertEquals(AttendanceStatus.present, pending.byStudent[rejected.studentId]?.status)

            val retry = requireNotNull(correctedPendingRecord(
                rejected.copy(isQuarantined = false), status, null, null, "retry", "later",
                afterTransportFailure = true,
            ))
            assertEquals(status, retry.status)
            assertEquals("retry", retry.clientMutationId)
        }
    }

    @Test
    fun onlineCorrectionAcknowledgesQuarantineWithoutRemovingNewerMutation() {
        val rejected = record("rejected").copy(isQuarantined = true)
        val unrelated = record("other").copy(studentId = "other-student")
        val capturedIds = setOf(rejected.clientMutationId)
        assertEquals(listOf(unrelated), recordsAfterSync(listOf(rejected, unrelated), capturedIds))
        val newer = requireNotNull(correctedPendingRecord(rejected, null, null, null, "new-clear", "later"))
        assertEquals(listOf(newer, unrelated), recordsAfterSync(listOf(newer, unrelated), capturedIds))
    }

    @Test
    fun syncedAndLegacySyncedRecordsAreRemovedFromDeviceCache() {
        val remaining = recordsAfterSync(
            listOf(record("uploaded"), record("pending"), record("legacy", synced = true)),
            setOf("uploaded"),
        )

        assertEquals(listOf("pending"), remaining.map { it.clientMutationId })
    }

    @Test
    fun queueRoundTripRequiresMatchingEnvelopeAndRecordOwner() {
        val encoded = requireNotNull(encodePendingQueue(owner, listOf(record("pending"))))

        assertEquals(listOf("pending"), decodePendingQueue(encoded, owner)?.map { it.clientMutationId })
        assertNull(decodePendingQueue(encoded, "20000000-0000-0000-0000-000000000002"))
    }

    @Test
    fun activationValidatesCurrentCiphertextWithoutRewritingIt() {
        val pending = record("pending").copy(isQuarantined = true, didObserveRow = true)
        val raw = PendingQueueCipher.seal(requireNotNull(encodePendingQueue(owner, listOf(pending))), queueKey)
        var reads = 0
        assertTrue(activatePendingQueue(raw, owner,
            decrypt = {
                reads++
                PendingQueueCipher.open(it, queueKey)
            },
            save = { error("Rewrote a current queue") },
            remove = { error("Removed an owned queue") },
        ))
        assertEquals(1, reads)
    }

    @Test
    fun activationMigratesPlaintextAndOlderCiphertextAndReportsWriteFailures() {
        val pending = record("pending")
        val plaintext = (2..4).map { Json.encodeToString(PendingAttendanceEnvelope(it, owner, listOf(pending))) }
        val encryptedLegacy = plaintext.take(2).map { PendingQueueCipher.seal(it, queueKey) }
        for (raw in plaintext + encryptedLegacy) {
            var writes = 0
            fun migrate(writeSucceeded: Boolean) = activatePendingQueue(raw, owner,
                decrypt = { PendingQueueCipher.open(it, queueKey) },
                save = {
                    writes++
                    assertEquals(listOf(pending), it)
                    writeSucceeded
                },
                remove = { error("Removed queue after failed migration") },
            )
            assertFalse(migrate(false))
            assertTrue(migrate(true))
            assertEquals(2, writes)
        }
    }

    @Test
    fun activationPurgesForeignAndMixedOwnerCiphertext() {
        val foreign = "20000000-0000-0000-0000-000000000002"
        val mine = record("pending")
        val theirs = record("foreign", ownerUserId = foreign)
        val queues = listOf(
            PendingAttendanceEnvelope(4, foreign, listOf(theirs)),
            PendingAttendanceEnvelope(4, foreign, listOf(mine)),
            PendingAttendanceEnvelope(4, owner, listOf(mine, theirs)),
        )
        for (queue in queues) {
            val raw = PendingQueueCipher.seal(Json.encodeToString(queue), queueKey)
            var removals = 0
            fun purge(commitSucceeded: Boolean) = activatePendingQueue(raw, owner,
                decrypt = { PendingQueueCipher.open(it, queueKey) },
                save = { error("Rewrote another account's queue") },
                remove = {
                    removals++
                    commitSucceeded
                },
            )
            assertFalse(purge(false))
            assertTrue(purge(true))
            assertEquals(2, removals)
        }
    }

    @Test
    fun failedDecryptionPreservesCiphertextForRetry() {
        assertFalse(activatePendingQueue("enc-v1:locked", owner,
            decrypt = { null },
            save = { error("Rewrote unreadable ciphertext") },
            remove = { error("Removed unreadable ciphertext") },
        ))
    }

    @Test
    fun clearMutationRoundTripsWithNullStatus() {
        val encoded = requireNotNull(encodePendingQueue(owner, listOf(record("clear").copy(status = null))))

        assertNull(decodePendingQueue(encoded, owner)?.single()?.status)
    }

    @Test
    fun versionTwoQueueMigratesKnownMarksAndUnknownStatusToClear() {
        val legacy = """{
            "version":2,
            "ownerUserId":"$owner",
            "records":[
                {"ownerUserId":"$owner","sessionId":"s1","studentId":"a","status":"present","clientMutationId":"m1","markedAt":"2026-07-15T00:00:00Z"},
                {"ownerUserId":"$owner","sessionId":"s1","studentId":"b","status":"retired","clientMutationId":"m2","markedAt":"2026-07-15T00:00:00Z"}
            ]
        }""".trimIndent()

        val migrated = requireNotNull(decodePendingQueue(legacy, owner))
        assertEquals(AttendanceStatus.present, migrated[0].status)
        assertNull(migrated[1].status)
    }

    @Test
    fun legacyUnownedArrayAndMixedOwnerQueueFailClosed() {
        val foreign = record("foreign", ownerUserId = "20000000-0000-0000-0000-000000000002")
        assertNull(decodePendingQueue("[]", owner))
        assertNull(encodePendingQueue(owner, listOf(foreign)))
        assertEquals(false, pendingRecordsBelongToOwner(listOf(foreign), owner))
    }

    @Test
    fun observedMarkedAtRoundTripsIsoAndJsonNull() {
        val observed = record("observed").copy(
            observedMarkedAt = "2026-08-23T12:00:00Z",
            didObserveRow = true,
        )
        val none = record("none").copy(observedMarkedAt = null, didObserveRow = true)

        val encodedObserved = requireNotNull(encodePendingQueue(owner, listOf(observed)))
        val encodedNone = requireNotNull(encodePendingQueue(owner, listOf(none)))
        val envelope = Json.parseToJsonElement(encodedNone).jsonObject
        assertEquals(4, envelope["version"]?.jsonPrimitive?.int)

        assertEquals("2026-08-23T12:00:00Z", decodePendingQueue(encodedObserved, owner)?.single()?.observedMarkedAt)
        val decodedNone = requireNotNull(decodePendingQueue(encodedNone, owner)?.single())
        assertNull(decodedNone.observedMarkedAt)
        assertTrue(decodedNone.didObserveRow)
        val noneJson = envelope["records"]!!.jsonArray[0].jsonObject
        assertTrue(noneJson.containsKey("observedMarkedAt"))
        assertEquals(JsonNull, noneJson["observedMarkedAt"])
        assertEquals(true, noneJson["didObserveRow"]?.jsonPrimitive?.boolean)
    }

    @Test
    fun versionThreeQueueOmitsObservationAsUnknown() {
        val legacy = """{
            "version":3,
            "ownerUserId":"$owner",
            "records":[
                {"ownerUserId":"$owner","sessionId":"s1","studentId":"a","status":"present","clientMutationId":"m1","markedAt":"2026-07-15T00:00:00Z","isSynced":false}
            ]
        }""".trimIndent()

        val migrated = requireNotNull(decodePendingQueue(legacy, owner)).single()
        assertEquals(AttendanceStatus.present, migrated.status)
        assertEquals("m1", migrated.clientMutationId)
        assertNull(migrated.observedMarkedAt)
        assertFalse(migrated.didObserveRow)
    }

    @Test
    fun acknowledgedTimestampSurvivesOfflineCorrectionWithoutRounding() {
        val receipt = Json.decodeFromString<AttendanceWriteReceipt>(
            """{"marked_at":"2026-09-05T11:01:00.654321+00:00"}"""
        )
        val original = record("m1").copy(
            observedMarkedAt = receipt.markedAt, didObserveRow = true
        )
        val correction = requireNotNull(correctedPendingRecord(original, AttendanceStatus.late, null, null, "m2", "later"))
        val decoded = decodePendingQueue(encodePendingQueue(owner, listOf(correction))!!, owner)!!.single()
        assertEquals("2026-09-05T11:01:00.654321+00:00", decoded.observedMarkedAt)
    }

    @Test
    fun onlyTransportFailuresAreQueued() {
        assertTrue(shouldQueueAttendanceFailure(java.io.IOException("offline")))
        assertTrue(shouldQueueAttendanceFailure(java.net.SocketTimeoutException("timeout")))
        assertFalse(shouldQueueAttendanceFailure(SecurityException("denied")))
        assertFalse(shouldQueueAttendanceFailure(IllegalStateException("session ended")))
        assertFalse(shouldQueueAttendanceFailure(java.util.concurrent.CancellationException()))
    }

    @Test
    fun observedServerMarkedAtCapturesRosterTimestampOnlyWhenStatusPresent() {
        assertEquals(
            "2026-08-23T12:00:00Z",
            observedServerMarkedAt(AttendanceStatus.present, "2026-08-23T12:00:00Z"),
        )
        assertNull(observedServerMarkedAt(null, "2026-08-23T12:00:00Z"))
        assertNull(observedServerMarkedAt(AttendanceStatus.late, null))
    }

    @Test
    fun inPlaceCorrectionKeepsObservedMarkedAtAndRotatesMutationId() {
        val original = record("m1").copy(
            status = AttendanceStatus.present,
            observedMarkedAt = "2026-08-23T12:00:00Z",
            didObserveRow = true,
        )
        val corrected = requireNotNull(correctedPendingRecord(
            existing = original,
            status = AttendanceStatus.late,
            notes = null,
            absenceInformed = null,
            clientMutationId = "m2",
            markedAt = "2026-08-23T12:05:00Z",
        ))

        assertEquals("2026-08-23T12:00:00Z", corrected.observedMarkedAt)
        assertTrue(corrected.didObserveRow)
        assertEquals("m2", corrected.clientMutationId)
        assertEquals("2026-08-23T12:05:00Z", corrected.markedAt)
        assertEquals(AttendanceStatus.late, corrected.status)
        assertFalse(corrected.isSynced)
    }

    @Test
    fun observedMarkedAtDoesNotWeakenForeignOrMixedOwnerFailClosed() {
        val foreign = record("foreign", ownerUserId = "20000000-0000-0000-0000-000000000002")
            .copy(observedMarkedAt = "2026-08-23T12:00:00Z")
        assertNull(encodePendingQueue(owner, listOf(foreign)))
        assertEquals(false, pendingRecordsBelongToOwner(listOf(foreign), owner))
    }

    @Test
    fun queueEncryptionRejectsTampering() {
        val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        val plaintext = requireNotNull(encodePendingQueue(owner, listOf(record("private"))))
        val encrypted = PendingQueueCipher.seal(plaintext, key)

        assertNotEquals(plaintext, encrypted)
        assertEquals(plaintext, PendingQueueCipher.open(encrypted, key))

        val replacement = if (encrypted.last() == 'A') 'B' else 'A'
        val tampered = encrypted.dropLast(1) + replacement
        assertThrows(Exception::class.java) {
            PendingQueueCipher.open(tampered, key)
        }
    }
}
