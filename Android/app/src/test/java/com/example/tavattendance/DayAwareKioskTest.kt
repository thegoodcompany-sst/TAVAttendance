package com.example.tavattendance

import com.example.tavattendance.data.models.AttendanceStatus
import com.example.tavattendance.data.service.AttendanceService
import com.example.tavattendance.data.service.KioskAttendanceDataSource
import java.time.Instant
import java.util.Date
import java.util.TimeZone
import org.junit.Assert.*
import org.junit.Test

class DayAwareKioskTest {
    @Test
    fun worstStatusUsesThreeStoredValuesAndHandlesUnmarkedStudents() {
        assertEquals(AttendanceStatus.late, AttendanceService.worstStatus(AttendanceStatus.present, AttendanceStatus.late))
        assertEquals(AttendanceStatus.present, AttendanceService.worstStatus(AttendanceStatus.present, AttendanceStatus.absent))
        assertEquals(AttendanceStatus.absent, AttendanceService.worstStatus(null, AttendanceStatus.absent))
        assertNull(AttendanceService.worstStatus(null, null))
    }

    @Test
    fun kioskClockUsesSingaporeWhenDeviceTimezoneIsUtc() {
        val previous = TimeZone.getDefault()
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
        try {
            // Singapore Monday 01:30 = UTC Sunday 17:30.
            val mondayMorning = Date.from(Instant.parse("2026-08-23T17:30:00Z"))
            assertEquals("2026-08-24", KioskAttendanceDataSource.singaporeDateIso(mondayMorning))

            val end = KioskAttendanceDataSource.scheduledEndTime(
                "19:00:00",
                120,
                Date.from(Instant.parse("2026-08-24T13:30:00Z")),
            )
            assertNotNull(end)
            assertTrue(Date.from(Instant.parse("2026-08-24T13:30:00Z")).after(end))
        } finally {
            TimeZone.setDefault(previous)
        }
    }
}
