enum StudentAttendanceHistoryQuery {
    static let select =
        "id, status, marked_at, absence_informed, session:sessions!inner(session_date, class:classes!inner(name))"
    static let studySpaceFilterColumn = "session.class.is_study_space"
    static let studySpaceFilterValue = false
}
