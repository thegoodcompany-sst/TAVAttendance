package com.example.tavattendance.screens

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private val displayDate = DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.US)
private val displayTime = DateTimeFormatter.ofPattern("h:mm a", Locale.US)

internal fun sessionDateLabel(isoDate: String): String =
    runCatching { LocalDate.parse(isoDate).format(displayDate) }.getOrDefault(isoDate)

internal fun attendanceTimeLabel(
    timestamp: String?,
    zone: ZoneId,
    local: Instant? = null,
): String? {
    val instant = local ?: timestamp?.let { runCatching { Instant.parse(it) }.getOrNull() }
    return instant?.atZone(zone)?.format(displayTime)
}
