package com.example.tavattendance.data.service

object StudentAttendanceHistoryQuery {
    // ClassSummary decodes strictly. Filter the flag without adding it to the payload.
    const val SELECT =
        "id, status, marked_at, absence_informed, session:sessions!inner(session_date, class:classes!inner(name))"
    const val STUDY_SPACE_FILTER_COLUMN = "session.class.is_study_space"
    const val STUDY_SPACE_FILTER_VALUE = false
}
