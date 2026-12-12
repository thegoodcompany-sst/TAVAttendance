package com.example.tavattendance

import com.example.tavattendance.data.models.AttendanceStatus
import com.example.tavattendance.data.models.RosterEntry
import com.example.tavattendance.data.models.StudentResult
import com.example.tavattendance.data.models.ResultSubject
import com.example.tavattendance.data.store.PendingAttendanceOwnership
import com.example.tavattendance.data.store.PendingAttendanceRecord
import com.example.tavattendance.screens.PendingRoster
import com.example.tavattendance.screens.RosterAttendance
import com.example.tavattendance.screens.RosterControls
import com.example.tavattendance.screens.RosterMark
import com.example.tavattendance.screens.SessionNotesDraft
import com.example.tavattendance.screens.attendanceTimeLabel
import com.example.tavattendance.screens.gradesByStudent
import com.example.tavattendance.screens.readOnlyText
import com.example.tavattendance.screens.rosterControls
import com.example.tavattendance.screens.sessionDateLabel
import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RosterPresentationTest {
    private val row = RosterEntry("s", "Student", status = AttendanceStatus.absent, absenceInformed = true, markedAt = "2026-12-10T11:00:00Z")
    private val record = PendingAttendanceRecord(
        ownerUserId = "owner",
        sessionId = "today",
        studentId = row.studentId,
        status = AttendanceStatus.absent,
        absenceInformed = null,
        clientMutationId = "mutation",
        markedAt = "2026-12-10T12:00:00Z",
    )

    @Test
    fun onlyConfirmedReadOnlySessionsReplaceAttendanceControls() {
        assertEquals(RosterControls.DISABLED, rosterControls(loaded = false, editable = false, busy = false))
        assertEquals(RosterControls.DISABLED, rosterControls(loaded = true, editable = true, busy = true))
        assertEquals(RosterControls.EDITABLE, rosterControls(loaded = true, editable = true, busy = false))
        assertEquals(RosterControls.READ_ONLY, rosterControls(loaded = true, editable = false, busy = false))
        assertEquals(RosterControls.READ_ONLY, rosterControls(loaded = true, editable = false, busy = true))
    }

    @Test
    fun readOnlyRowsSpellOutStatusAndUnsyncedClears() {
        assertEquals("Present", RosterMark(AttendanceStatus.present, null).readOnlyText(false))
        assertEquals("Late", RosterMark(AttendanceStatus.late, null).readOnlyText(false))
        assertEquals("Absent", RosterMark(AttendanceStatus.absent, null).readOnlyText(false))
        assertEquals("Absent (informed)", RosterMark(AttendanceStatus.absent, true).readOnlyText(false))
        assertEquals("Absent (no notice)", RosterMark(AttendanceStatus.absent, false).readOnlyText(false))
        assertEquals("Unmarked", RosterMark(null, null).readOnlyText(false))
        val pending = PendingRoster.forSession("today", listOf(record.copy(status = null)))
        val cleared = RosterAttendance(pending, emptyMap()).mark(row)
        assertEquals("Unmarked · Pending sync", cleared.readOnlyText(true))
    }

    @Test
    fun notesDraftSurvivesSameAccountRefreshButCannotFollowAnotherSessionOrSignIn() {
        val owner = "10000000-0000-0000-0000-000000000001"
        val ownership = PendingAttendanceOwnership().apply { setOwner(owner) }
        val draft = SessionNotesDraft("today", requireNotNull(ownership.tokenFor(owner)), "Saved")
        draft.text = "Unsaved edits"
        draft.saveFailed = true
        ownership.setOwner(owner)
        assertTrue(draft.isCurrent("today"))
        assertEquals("Unsaved edits", draft.text)
        assertTrue(draft.saveFailed)
        assertFalse(draft.isCurrent("other"))
        ownership.setOwner(null)
        assertFalse(draft.isCurrent("today"))
        ownership.setOwner(owner)
        assertFalse(draft.isCurrent("today"))
    }

    @Test
    fun pendingAndLocalClearsWinOverEarlierMarks() {
        val pending = PendingRoster.forSession("today", listOf(record.copy(status = null)))
        val attendance = RosterAttendance(pending, emptyMap())
        assertTrue(attendance.isUnmarked(row))
        assertNull(attendance.mark(row).status)
        assertNull(attendance.mark(row).markedAt)
        assertEquals(row.markedAt, RosterAttendance(PendingRoster(), emptyMap()).mark(row).markedAt)
        assertTrue(row.studentId in pending.byStudent)

        val local = RosterAttendance(pending, mapOf(row.studentId to RosterMark(AttendanceStatus.present, null)))
        assertFalse(local.isUnmarked(row))
        assertEquals(AttendanceStatus.present, local.mark(row).status)

        val localClear = RosterAttendance(PendingRoster(), mapOf(row.studentId to RosterMark(null, null)))
        assertTrue(localClear.isUnmarked(row))
        assertNull(localClear.mark(row).status)
        assertNull(localClear.mark(row).markedAt)
    }

    @Test
    fun absentNoticeCanBeExplicitlyUnspecified() {
        val pending = PendingRoster.forSession("today", listOf(record))
        val mark = RosterAttendance(pending, emptyMap()).mark(row)
        assertNull(mark.absenceInformed)
        assertEquals(record.markedAt, mark.markedAt)
        val local = RosterAttendance(pending, mapOf(row.studentId to RosterMark(AttendanceStatus.absent, false)))
        assertEquals(false, local.mark(row).absenceInformed)
    }

    @Test
    fun endClassNeedsAReadableQueueWithNoChangesForThisSession() {
        assertFalse(PendingRoster(unavailable = true).canEndSession)
        assertFalse(PendingRoster.forSession("today", listOf(record.copy(status = null))).canEndSession)
        assertFalse(PendingRoster.forSession("today", listOf(record.copy(isQuarantined = true))).canEndSession)
        assertTrue(PendingRoster.forSession("today", listOf(record.copy(sessionId = "other"))).canEndSession)
        assertTrue(PendingRoster.forSession("today", emptyList()).canEndSession)
    }

    @Test
    fun anotherSessionCanBeSyncedWithoutOverridingThisRoster() {
        val pending = PendingRoster.forSession("today", listOf(record.copy(sessionId = "other")))
        assertTrue(pending.hasSyncableAttendance)
        assertFalse(pending.hasQuarantinedAttendance)
        assertTrue(pending.byStudent.isEmpty())
        assertEquals(row.markedAt, RosterAttendance(pending, emptyMap()).mark(row).markedAt)
        assertFalse(PendingRoster.forSession("today", emptyList()).hasSyncableAttendance)
    }

    @Test
    fun quarantinedMarksAreVisibleEvenWithoutSyncableAttendance() {
        val pending = PendingRoster.forSession("today", listOf(record.copy(sessionId = "other", isQuarantined = true)))
        assertTrue(pending.byStudent.isEmpty())
        assertTrue(pending.hasQuarantinedAttendance)
        assertFalse(pending.hasSyncableAttendance)
        assertEquals(true, RosterAttendance(pending, emptyMap()).mark(row).absenceInformed)
        assertFalse(PendingRoster.forSession("today", emptyList()).hasQuarantinedAttendance)
    }

    @Test
    fun countAndRowLookupsReadTheQueueInOnePass() {
        val records = object : AbstractList<PendingAttendanceRecord>() {
            var visits = 0
            override val size = 60
            override fun get(index: Int): PendingAttendanceRecord {
                visits++
                return record.copy(studentId = index.toString())
            }
        }
        val roster = List(120) { RosterEntry(it.toString(), "Student") }
        val pending = PendingRoster.forSession("today", records)
        val attendance = RosterAttendance(pending, emptyMap())
        repeat(3) {
            assertEquals(60, roster.count(attendance::isUnmarked))
            assertEquals(60, roster.count { attendance.mark(it).status == AttendanceStatus.absent })
            assertEquals(60, roster.count { it.studentId in pending.byStudent })
        }
        assertEquals(records.size, records.visits)
    }

    @Test
    fun labelsRespectTheDeviceZoneAndIgnoreMalformedTimes() {
        val zone = ZoneId.of("Asia/Singapore")
        val timestamp = "2026-12-10T11:03:00.000Z"
        assertEquals("7:03 PM", attendanceTimeLabel(timestamp, zone))
        assertEquals("8:03 PM", attendanceTimeLabel(timestamp, zone, Instant.parse(timestamp).plusSeconds(3600)))
        assertNull(attendanceTimeLabel("unknown", zone))
        assertEquals("Dec 10, 2026", sessionDateLabel("2026-12-10"))
        assertEquals("unknown", sessionDateLabel("unknown"))
    }

    @Test
    fun gradeIndexKeepsLastKnownGradePerStudentAndSubject() {
        val grades = gradesByStudent(listOf(
            StudentResult("1", "s", "Math", "B"),
            StudentResult("2", "s", "Math", "A"),
            StudentResult("3", "s", "English", "C"),
            StudentResult("4", "other", "Math", "B"),
            StudentResult("5", "excluded", "Unknown", "A"),
        ))
        assertEquals(mapOf(ResultSubject.MATH to "A", ResultSubject.ENGLISH to "C"), grades["s"])
        assertEquals(mapOf(ResultSubject.MATH to "B"), grades["other"])
        assertFalse("excluded" in grades)
    }
}
