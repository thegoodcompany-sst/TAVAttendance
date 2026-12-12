import Foundation
import Supabase

struct SyncAttendancePayload: Encodable {
    let sessionId: UUID
    let studentId: UUID
    let status: AttendanceStatus?
    let notes: String
    let clientMutationId: String
    let markedAt: String
    let absenceInformed: Bool?
    /// ISO-8601 timestamptz of the last **server** `marked_at` the client had,
    /// or nil when the client observed no attendance row. Ignored when
    /// `didObserveRow` is false (migrated v3 queue entries).
    let observedMarkedAt: String?
    let didObserveRow: Bool

    enum CodingKeys: String, CodingKey {
        case status, notes
        case sessionId = "session_id"
        case studentId = "student_id"
        case clientMutationId = "client_mutation_id"
        case markedAt = "marked_at"
        case absenceInformed = "absence_informed"
        case observedMarkedAt = "observed_marked_at"
    }

    init(
        sessionId: UUID,
        studentId: UUID,
        status: AttendanceStatus?,
        notes: String,
        clientMutationId: String,
        markedAt: String,
        absenceInformed: Bool?,
        observedMarkedAt: String? = nil,
        didObserveRow: Bool = false
    ) {
        self.sessionId = sessionId
        self.studentId = studentId
        self.status = status
        self.notes = notes
        self.clientMutationId = clientMutationId
        self.markedAt = markedAt
        self.absenceInformed = absenceInformed
        self.observedMarkedAt = observedMarkedAt
        self.didObserveRow = didObserveRow
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(sessionId, forKey: .sessionId)
        try container.encode(studentId, forKey: .studentId)
        if let status {
            try container.encode(status, forKey: .status)
        } else {
            try container.encodeNil(forKey: .status)
        }
        try container.encode(notes, forKey: .notes)
        try container.encode(clientMutationId, forKey: .clientMutationId)
        try container.encode(markedAt, forKey: .markedAt)
        try container.encodeIfPresent(absenceInformed, forKey: .absenceInformed)
        if didObserveRow {
            if let observedMarkedAt {
                try container.encode(observedMarkedAt, forKey: .observedMarkedAt)
            } else {
                try container.encodeNil(forKey: .observedMarkedAt)
            }
        }
    }
}

extension AttendanceService {
    // MARK: - Sessions

    private static let sessionColumns = "id, class_id, session_date, topic, notes, started_at, ended_at, sub_tutor_id"

    func fetchSessions(for classId: UUID) async throws -> [Session] {
        if DemoMode.isActive { return DemoStore.shared.fetchSessions(for: classId) }
        return try await db.from("sessions")
            .select(Self.sessionColumns)
            .eq("class_id", value: classId).order("session_date", ascending: false)
            .execute().value
    }

    private func fetchSession(_ session: Session) async throws -> Session {
        if DemoMode.isActive { return try DemoStore.shared.fetchSession(id: session.id) }
        return try await db.from("sessions").select(Self.sessionColumns)
            .eq("id", value: session.id).eq("class_id", value: session.classId)
            .eq("session_date", value: session.sessionDate)
            .single().execute().value
    }

    func getOrCreateTodaySession(classId: UUID) async throws -> Session {
        if DemoMode.isActive { return DemoStore.shared.getOrCreateTodaySession(classId: classId) }
        // The database derives the Singapore civil date and handles the unique
        // create race. For substitutes it returns only their pre-assigned row;
        // it never turns a substitution into class-wide session-create authority.
        return try await db.rpc(
            "get_or_create_today_session",
            params: ["p_class_id": classId.uuidString]
        ).execute().value
    }

    private func startSession(id: UUID) async throws -> Session {
        if DemoMode.isActive { return try DemoStore.shared.startSession(id: id) }
        return try await db.rpc("set_session_lifecycle", params: [
            "p_session_id": id.uuidString,
            "p_action": "start",
        ]).execute().value
    }

    @MainActor
    @discardableResult
    func endSession(id: UUID, ownerUserId: UUID) async throws -> Session {
        try Task.checkCancellation()
        guard currentUserId == ownerUserId else { throw SessionError.unavailable }
        try PendingAttendanceStore.shared.checkSessionEnd(ownerUserId: ownerUserId, sessionId: id)
        if DemoMode.isActive { return try DemoStore.shared.endSession(id: id) }
        guard let client = SupabaseManager.shared.sessionClient(ownerUserId: ownerUserId) else {
            throw SessionError.unavailable
        }
        return try await client.rpc("set_session_lifecycle", params: [
            "p_session_id": id.uuidString,
            "p_action": "end",
        ]).execute().value
    }

    enum TodaySessionAction {
        case start(Session?)
        case open(Session)
        case end(Session)
    }

    enum SessionError: Error { case unavailable }

    func performSessionAction(
        _ action: TodaySessionAction, for cls: TAVClass, ownerUserId: UUID
    ) async throws -> Session {
        let day = Self.ymdFormatter.string(from: Date())
        func validate(_ session: Session, matching id: UUID? = nil) throws {
            guard id == nil || id == session.id, session.classId == cls.id, session.sessionDate == day,
                  day == Self.ymdFormatter.string(from: Date()), currentUserId == ownerUserId else {
                throw SessionError.unavailable
            }
        }
        func end(_ session: Session) async throws -> Session {
            let ended = try await endSession(id: session.id, ownerUserId: ownerUserId)
            try validate(ended, matching: session.id)
            guard ended.startedAt != nil, ended.endedAt != nil else { throw SessionError.unavailable }
            return ended
        }
        guard cls.isActive, cls.canOperateTodaySession == true, currentUserId == ownerUserId else {
            throw SessionError.unavailable
        }

        switch action {
        case .start(let existing):
            // The kiosk can pre-create today's row. The lifecycle RPC still locks
            // it and verifies the caller, Singapore date and ended state.
            let target: Session
            if let existing, existing.classId == cls.id, existing.sessionDate == day {
                target = existing
            } else {
                target = try await getOrCreateTodaySession(classId: cls.id)
            }
            try validate(target)
            guard target.endedAt == nil else { throw SessionError.unavailable }
            let fresh = try await startSession(id: target.id)
            try validate(fresh, matching: target.id)
            guard fresh.startedAt != nil, fresh.endedAt == nil else { throw SessionError.unavailable }
            if Self.shouldAutoEnd(fresh, for: cls) { return try await end(fresh) }
            return fresh
        case .open(let selected):
            try validate(selected)
            let fresh = try await fetchSession(selected)
            try validate(fresh, matching: selected.id)
            guard fresh.startedAt != nil, selected.endedAt == nil || fresh.endedAt != nil else {
                throw SessionError.unavailable
            }
            return fresh
        case .end(let selected):
            try validate(selected)
            guard selected.startedAt != nil else { throw SessionError.unavailable }
            return try await end(selected)
        }
    }

    static func shouldAutoEnd(_ session: Session, for cls: TAVClass, now: Date = Date()) -> Bool {
        guard cls.isActive, cls.canOperateTodaySession == true, session.classId == cls.id,
              session.sessionDate == ymdFormatter.string(from: now), session.endedAt == nil,
              let startedAt = session.startedAt, let schedule = cls.scheduleTime else { return false }
        let parts = schedule.split(separator: ":")
        guard parts.count >= 2, let hour = Int(parts[0]), let minute = Int(parts[1]),
              let start = singaporeCalendar.date(bySettingHour: hour, minute: minute, second: 0, of: now)
        else { return false }
        let end = start.addingTimeInterval(TimeInterval(cls.durationMinutes * 60))
        // A makeup class started after its normal end time stays open.
        return startedAt < end && now > end
    }

    /// Saves the tutor's free-text note on a session (flag `session_notes`).
    /// An empty note is stored as SQL NULL, sent explicitly (the SDK omits nil properties).
    func updateSessionNotes(id: UUID, notes: String?) async throws {
        if DemoMode.isActive { return try DemoStore.shared.updateSessionNotes(id: id, notes: notes) }
        struct Params: Encodable {
            let sessionId: UUID
            let notes: String?
            enum CodingKeys: String, CodingKey {
                case sessionId = "p_session_id"
                case notes = "p_notes"
            }
            func encode(to encoder: Encoder) throws {
                var container = encoder.container(keyedBy: CodingKeys.self)
                try container.encode(sessionId, forKey: .sessionId)
                if let notes {
                    try container.encode(notes, forKey: .notes)
                } else {
                    try container.encodeNil(forKey: .notes)
                }
            }
        }
        try await db.rpc(
            "update_session_note",
            params: Params(sessionId: id, notes: notes)
        ).execute()
    }

    private struct CreateRetrospectiveSessionParams: Encodable {
        let classId: UUID
        let sessionDate: String
        let topic: String?
        let notes: String?
        let subTutorId: UUID?

        enum CodingKeys: String, CodingKey {
            case topic, notes
            case classId = "class_id"
            case sessionDate = "session_date"
            case subTutorId = "sub_tutor_id"
        }
    }

    private struct UpdateRetrospectiveSessionParams: Encodable {
        let sessionId: UUID
        let topic: String?
        let notes: String?
        let subTutorId: UUID?

        enum CodingKeys: String, CodingKey {
            case topic, notes
            case sessionId = "session_id"
            case subTutorId = "sub_tutor_id"
        }
    }

    func createRetrospectiveSession(
        classId: UUID, sessionDate: String, topic: String?, notes: String?, subTutorId: UUID?
    ) async throws -> Session {
        if DemoMode.isActive { return try DemoStore.shared.createRetrospectiveSession(classId: classId, sessionDate: sessionDate, topic: topic, notes: notes, subTutorId: subTutorId) }
        return try await db.rpc(
            "create_retrospective_session",
            params: CreateRetrospectiveSessionParams(
                classId: classId, sessionDate: sessionDate, topic: topic,
                notes: notes, subTutorId: subTutorId)
        ).execute().value
    }

    func updateRetrospectiveSession(
        sessionId: UUID, topic: String?, notes: String?, subTutorId: UUID?
    ) async throws -> Session {
        if DemoMode.isActive { return try DemoStore.shared.updateRetrospectiveSession(sessionId: sessionId, topic: topic, notes: notes, subTutorId: subTutorId) }
        return try await db.rpc(
            "update_retrospective_session",
            params: UpdateRetrospectiveSessionParams(
                sessionId: sessionId, topic: topic, notes: notes,
                subTutorId: subTutorId)
        ).execute().value
    }

    // MARK: - Roster & Attendance

    func fetchRoster(sessionId: UUID) async throws -> [RosterEntry] {
        if DemoMode.isActive { return try DemoStore.shared.fetchRoster(sessionId: sessionId) }
        return try await db
            .rpc("get_session_roster", params: ["p_session_id": sessionId.uuidString])
            .execute().value
    }

    func fetchRetrospectiveRoster(sessionId: UUID) async throws -> [RosterEntry] {
        if DemoMode.isActive { return try DemoStore.shared.fetchRoster(sessionId: sessionId) }
        struct Params: Encodable {
            let sessionId: UUID
            enum CodingKeys: String, CodingKey { case sessionId = "session_id" }
        }
        return try await db
            .rpc("get_retrospective_session_roster", params: Params(sessionId: sessionId))
            .execute().value
    }

    func markRetrospectiveAttendance(
        sessionId: UUID, studentId: UUID, status: AttendanceStatus?,
        absenceInformed: Bool? = nil
    ) async throws {
        if DemoMode.isActive { return try DemoStore.shared.markRetrospectiveAttendance(sessionId: sessionId, studentId: studentId, status: status, absenceInformed: absenceInformed) }
        struct Params: Encodable {
            let sessionId: UUID
            let studentId: UUID
            let status: String?
            let absenceInformed: Bool?
            enum CodingKeys: String, CodingKey {
                case status
                case sessionId = "session_id"
                case studentId = "student_id"
                case absenceInformed = "absence_informed"
            }

            func encode(to encoder: Encoder) throws {
                var container = encoder.container(keyedBy: CodingKeys.self)
                try container.encode(sessionId, forKey: .sessionId)
                try container.encode(studentId, forKey: .studentId)
                if let status {
                    try container.encode(status, forKey: .status)
                } else {
                    try container.encodeNil(forKey: .status)
                }
                try container.encodeIfPresent(absenceInformed, forKey: .absenceInformed)
            }
        }
        try await db.rpc(
            "mark_retrospective_attendance",
            params: Params(
                sessionId: sessionId, studentId: studentId,
                status: status?.rawValue, absenceInformed: absenceInformed)
        ).execute()
    }

    @discardableResult
    func markAttendance(
        sessionId: UUID, studentId: UUID, status: AttendanceStatus,
        notes: String? = nil, lateReason: String? = nil,
        absenceInformed: Bool? = nil
    ) async throws -> AttendanceWriteReceipt {
        if DemoMode.isActive { return try DemoStore.shared.markAttendance(sessionId: sessionId, studentId: studentId, status: status, notes: notes, lateReason: lateReason, absenceInformed: absenceInformed) }
        let record = AttendanceInsert(
            sessionId: sessionId, studentId: studentId, status: status,
            notes: notes, lateReason: lateReason,
            absenceInformed: absenceInformed,
            clientMutationId: UUID().uuidString)
        return try await db.from("attendance_records")
            .upsert(record, onConflict: "session_id,student_id")
            .select("marked_at").single().execute().value
    }

    func clearAttendance(sessionId: UUID, studentId: UUID, clientMutationId: String = UUID().uuidString) async throws {
        if DemoMode.isActive { return DemoStore.shared.clearAttendance(sessionId: sessionId, studentId: studentId) }
        struct Params: Encodable {
            let sessionId: UUID
            let studentId: UUID
            let clientMutationId: String
            enum CodingKeys: String, CodingKey {
                case sessionId = "p_session_id"
                case studentId = "p_student_id"
                case clientMutationId = "p_client_mutation_id"
            }
        }
        try await db.rpc(
            "clear_attendance",
            params: Params(sessionId: sessionId, studentId: studentId, clientMutationId: clientMutationId)
        ).execute()
    }

    func fetchStudentAttendanceHistory(studentId: UUID, limit: Int = 100, since: Date? = nil) async throws -> [AttendanceHistoryRecord] {
        if DemoMode.isActive { return DemoStore.shared.fetchStudentAttendanceHistory(studentId: studentId, limit: limit, since: since) }
        // QA-05: the `since` window must filter on the session date (the real class
        // date), not marked_at. An offline record marked weeks ago but synced today
        // belongs in the window for its session date. `!inner` makes session an INNER
        // join so the embedded `session_date` filter applies to the top-level rows.
        var filterBuilder = db
            .from("attendance_records")
            .select(StudentAttendanceHistoryQuery.select)
            .eq("student_id", value: studentId)
            // Study Space attendance is internal-only — never show it in student history.
            .eq(StudentAttendanceHistoryQuery.studySpaceFilterColumn, value: StudentAttendanceHistoryQuery.studySpaceFilterValue)

        if let since {
            let fmt = DateFormatter()
            fmt.dateFormat = "yyyy-MM-dd"
            fmt.locale = Locale(identifier: "en_US_POSIX")
            filterBuilder = filterBuilder.gte("session.session_date", value: fmt.string(from: since))
        }

        return try await filterBuilder
            .order("marked_at", ascending: false)
            .limit(limit)
            .execute()
            .value
    }

    /// Replay validates ownership and transmits with the same session snapshot.
    @MainActor
    func syncPending(_ records: [PendingAttendanceRecord]) async throws -> (
        synced: Int, skipped: Int, blockedEndedSession: Int, skippedConflict: Int
    ) {
        if DemoMode.isActive { return try DemoStore.shared.syncPending(records) }
        try Task.checkCancellation()
        guard let session = db.auth.currentSession else {
            throw AppError("Cannot sync attendance without an authenticated account.")
        }
        let replayClient = try SupabaseManager.shared.replayClient(
            session: AttendanceReplaySession(ownerUserId: session.user.id, accessToken: session.accessToken),
            records: records
        )
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let payload = records.map { r in
            SyncAttendancePayload(
                sessionId: r.sessionId,
                studentId: r.studentId,
                status: r.status,
                notes: r.notes ?? "",
                clientMutationId: r.clientMutationId,
                markedAt: iso.string(from: r.markedAt),
                absenceInformed: r.absenceInformed,
                observedMarkedAt: r.observedMarkedAtRaw ?? r.observedMarkedAt.map { iso.string(from: $0) },
                didObserveRow: r.didObserveRow
            )
        }
        // Decode counters (migration 013 + 016 + optional 058). skipped, skipped_conflict,
        // and blocked_ended_session are TERMINAL — the record will never sync — so the
        // caller clears them from the store on any successful RPC, not just when
        // synced > 0. skipped_conflict defaults to 0 on servers that omit the key.
        let result: [String: Int] = try await replayClient
            .rpc("sync_attendance", params: ["records": payload]).execute().value
        try Task.checkCancellation()
        return (
            result["synced"] ?? 0,
            result["skipped"] ?? 0,
            result["blocked_ended_session"] ?? 0,
            result["skipped_conflict"] ?? 0
        )
    }

    // MARK: - Punctuality (#8)

    static func punctualityDates(through today: Date) -> ClosedRange<String> {
        // class_punctuality includes both endpoints, so today counts as day 30.
        let first = singaporeCalendar.date(byAdding: .day, value: -29, to: today) ?? today
        return ymdFormatter.string(from: first)...ymdFormatter.string(from: today)
    }

    func fetchClassPunctuality(classId: UUID) async throws -> PunctualitySummary {
        let dates = Self.punctualityDates(through: Date())
        if DemoMode.isActive { return DemoStore.shared.fetchClassPunctuality(classId: classId, dates: dates) }
        let rows: [PunctualitySummary] = try await db
            .rpc("class_punctuality", params: [
                "p_class_id": classId.uuidString,
                "p_from": dates.lowerBound,
                "p_to": dates.upperBound
            ])
            .execute().value
        return rows.first ?? PunctualitySummary(
            presentCount: 0, lateCount: 0, absentCount: 0,
            totalCount: 0, onTimeRate: nil)
    }

    // MARK: - Substitution (#16)

    func setSessionSubstitute(sessionId: UUID, tutorId: UUID?) async throws {
        if DemoMode.isActive { return try DemoStore.shared.setSessionSubstitute(sessionId: sessionId, tutorId: tutorId) }
        struct Patch: Encodable {
            let subTutorId: UUID?
            enum CodingKeys: String, CodingKey { case subTutorId = "sub_tutor_id" }
        }
        try await db.from("sessions")
            .update(Patch(subTutorId: tutorId))
            .eq("id", value: sessionId)
            .execute()
    }

}
