import Foundation
import Supabase

extension AttendanceService {
    // MARK: - Global kiosk

    func fetchKioskEntries() async throws -> [KioskEntry] {
        try Task.checkCancellation()
        let owner = currentUserId
        let roster: PreparedKioskRoster
        if DemoMode.isActive {
            let testMode = await FeatureFlagStore.shared.isEnabled(.testMode)
            roster = try .demo(testMode: testMode)
        } else {
            roster = try await db.rpc("prepare_kiosk_roster").execute().value
        }
        try Task.checkCancellation()
        guard let owner, currentUserId == owner else { throw CancellationError() }
        return try roster.entries(on: Date(), owner: owner)
    }

    // late > present > absent — worst shown when a student spans multiple sessions
    static func worstStatus(_ a: AttendanceStatus?, _ b: AttendanceStatus?) -> AttendanceStatus? {
        switch (a, b) {
        case (.late, _), (_, .late): return .late
        case (.present, _), (_, .present): return .present
        case (.absent, _), (_, .absent): return .absent
        case (nil, nil): return nil
        }
    }

    /// Parses a kiosk QR payload into a student UUID. Tolerates surrounding whitespace
    /// (some QR generators append a trailing newline); anything else is rejected.
    static func studentId(fromQRPayload payload: String) -> UUID? {
        UUID(uuidString: payload.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    @discardableResult
    func markKioskAttendance(
        entry: KioskEntry, status: AttendanceStatus,
        lateReason: String? = nil, absenceInformed: Bool? = nil
    ) async throws -> [KioskSession] {
        try await saveKioskAttendance(KioskAttendanceWrite(
            entry: entry, action: .mark(status), absenceInformed: absenceInformed, lateReason: lateReason))
    }

    @discardableResult
    func clearKioskAttendance(entry: KioskEntry) async throws -> [KioskSession] {
        try await saveKioskAttendance(KioskAttendanceWrite(entry: entry, action: .clear))
    }

    @discardableResult
    func markKioskSignIn(entry: KioskEntry) async throws -> AttendanceStatus {
        let sessions = try await signInKioskSessions(entry: entry)
        return sessions.contains { $0.status == .late } ? .late : .present
    }

    func signInKioskSessions(entry: KioskEntry) async throws -> [KioskSession] {
        try await saveKioskAttendance(KioskAttendanceWrite(entry: entry, action: .signIn))
    }

    private func saveKioskAttendance(_ write: KioskAttendanceWrite) async throws -> [KioskSession] {
        try Task.checkCancellation()
        guard let owner = write.entry.ownerUserId, owner == currentUserId else { throw CancellationError() }
        if DemoMode.isActive { return try write.applyToDemo() }
        guard let client = SupabaseManager.shared.sessionClient(ownerUserId: owner) else { throw CancellationError() }
        let sessions = try await write.execute(using: client)
        guard owner == currentUserId else { throw CancellationError() }
        return sessions
    }

    /// Auto-late decision for a single kiosk sign-in. A teacher-started class (`startedAt`
    /// in the past) forces `.late`; otherwise the class's `scheduleTime` — a Postgres TIME
    /// rendered as "HH:mm:ss" by PostgREST or "HH:mm" from free-text entry — is parsed by
    /// splitting on ":" and taking the first two components (never assume exactly two).
    /// Malformed or short strings fall through to `.present`.
    static func signInStatus(
        scheduleTime: String?,
        startedAt: Date?,
        now: Date,
        calendar: Calendar = singaporeCalendar
    ) -> AttendanceStatus {
        if let startedAt, now > startedAt {
            return .late
        }
        if let timeStr = scheduleTime {
            let parts = timeStr.split(separator: ":").compactMap { Int($0) }
            if parts.count >= 2 {
                var components = calendar.dateComponents([.year, .month, .day], from: now)
                components.hour = parts[0]
                components.minute = parts[1]
                components.second = 0
                if let classStart = calendar.date(from: components), now > classStart {
                    return .late
                }
            }
        }
        return .present
    }

    // MARK: - Day-of-week scheduling

    /// English full weekday name ("Monday"…"Sunday") for the given date in
    /// the centre's civil calendar (Asia/Singapore by default).
    static func weekdayName(for date: Date, calendar: Calendar = singaporeCalendar) -> String {
        date.formatted(Date.FormatStyle(
            locale: Locale(identifier: "en_US_POSIX"), calendar: calendar, timeZone: calendar.timeZone
        ).weekday(.wide))
    }

    /// Whether a class meets on `weekday` (an English full weekday name). A class's
    /// `recurrence_rule` BYDAY wins when present; otherwise `schedule_day` is matched;
    /// a class with neither set is treated as ad-hoc and always shown.
    static func classMeetsToday(_ cls: TAVClass, weekday: String) -> Bool {
        if let rule = cls.recurrenceRule, let codes = bydayCodes(from: rule), !codes.isEmpty {
            return codes.contains(weekdayCode(weekday))
        }
        if let day = cls.scheduleDay, !day.isEmpty {
            return day.caseInsensitiveCompare(weekday) == .orderedSame
        }
        return true
    }

    /// Two-letter RRULE day code for an English weekday name ("Monday" → "MO").
    private static func weekdayCode(_ weekday: String) -> String {
        switch weekday.lowercased() {
        case "monday":    return "MO"
        case "tuesday":   return "TU"
        case "wednesday": return "WE"
        case "thursday":  return "TH"
        case "friday":    return "FR"
        case "saturday":  return "SA"
        case "sunday":    return "SU"
        default:          return ""
        }
    }

    /// Extracts the BYDAY codes from an RRULE string, e.g. "FREQ=WEEKLY;BYDAY=MO,TH" → ["MO","TH"].
    private static func bydayCodes(from rule: String) -> [String]? {
        for part in rule.split(separator: ";") {
            let kv = part.split(separator: "=", maxSplits: 1)
            if kv.count == 2, kv[0].uppercased() == "BYDAY" {
                return kv[1].split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).uppercased() }
            }
        }
        return nil
    }

    // MARK: - Study Space (internal-only; migration 015)

    /// The singleton internal Study Space (drop-in room) class. Attendance here is
    /// Present / Not Here Yet only and is EXCLUDED from all reports & parent views.
    static let studySpaceClassId = UUID(uuidString: "57000000-0000-0000-0000-000000000001")!

    /// Loads today's Study Space session (creating it on first use) and the roster of
    /// ALL active students with their current Present/Not-Here-Yet status for it.
    func loadStudySpace() async throws -> (session: Session, roster: [RosterEntry]) {
        if DemoMode.isActive { return try DemoStore.shared.loadStudySpace() }
        let session = try await getOrCreateTodaySession(classId: Self.studySpaceClassId)
        let roster: [RosterEntry] = try await db
            .rpc("get_study_space_roster", params: ["p_session_id": session.id.uuidString])
            .execute().value
        return (session, roster)
    }

    // MARK: - Dismissals (#15)

    func recordDismissal(sessionId: UUID, studentId: UUID) async throws -> Dismissal {
        if DemoMode.isActive { return DemoStore.shared.recordDismissal(sessionId: sessionId, studentId: studentId) }
        struct DismissalInsert: Encodable {
            let sessionId: UUID; let studentId: UUID; let dismissedAt: Date
            enum CodingKeys: String, CodingKey {
                case sessionId = "session_id"; case studentId = "student_id"; case dismissedAt = "dismissed_at"
            }
        }
        // A student can have one dismissal per session; the upsert keeps retries idempotent.
        return try await db.from("dismissals")
            .upsert(DismissalInsert(sessionId: sessionId, studentId: studentId, dismissedAt: Date()),
                    onConflict: "session_id,student_id")
            .select().single().execute().value
    }

    func undoDismissal(sessionId: UUID, studentId: UUID) async throws {
        if DemoMode.isActive { return DemoStore.shared.undoDismissal(sessionId: sessionId, studentId: studentId) }
        try await db.from("dismissals")
            .delete()
            .eq("session_id", value: sessionId)
            .eq("student_id", value: studentId)
            .execute()
    }

    // MARK: - Safely home (migration 030, flag: push_notifications)

    /// Parent-safe dismissal projection; session and actor identifiers stay server-side.
    func fetchTodayDismissals() async throws -> [Dismissal] {
        if DemoMode.isActive { return DemoStore.shared.fetchTodayDismissals() }
        return try await db.rpc("get_parent_dismissals").execute().value
    }

    /// Dismissals still awaiting a parent's safely-home confirmation.
    static func awaitingSafelyHome(_ dismissals: [Dismissal]) -> [Dismissal] {
        dismissals.filter { $0.safelyHomeAt == nil && $0.dismissedAt != nil }
    }

    /// Parent-only, once-only: sets safely_home_at on the child's dismissal row.
    /// Server enforces ownership and immutability (mark_safely_home, migration 030).
    func markSafelyHome(dismissalId: UUID) async throws {
        if DemoMode.isActive { return DemoStore.shared.markSafelyHome(dismissalId: dismissalId) }
        try await db.rpc("mark_safely_home", params: ["p_dismissal_id": dismissalId.uuidString]).execute()
    }

}

struct PreparedKioskRoster: Decodable {
    let sessionDate: String
    let sessions: [ClassRoster]

    enum CodingKeys: String, CodingKey {
        case sessionDate = "session_date"
        case sessions
    }

    struct ClassRoster {
        let slot: KioskSession
        let roster: [Row]
    }

    struct Row {
        let studentId: UUID
        let fullName: String
        let avatarUrl: String?
        let mark: KioskMark?
        let dismissedAt: Date?
    }

    static func demo(testMode: Bool) throws -> Self {
        let store = DemoStore.shared
        let now = Date()
        let weekday = AttendanceService.weekdayName(for: now)
        let classes = store.fetchMyClasses().filter {
            $0.canOperateTodaySession == true && (testMode || AttendanceService.classMeetsToday($0, weekday: weekday))
        }
        let sessions = try classes.map { cls in
            let session = store.getOrCreateTodaySession(classId: cls.id)
            let dismissals = store.fetchTodaysDismissals(sessionIds: [session.id])
            let rows = try store.fetchRoster(sessionId: session.id).map { student in
                let mark = student.status.flatMap { status -> KioskMark? in
                    guard let time = student.markedAt, let raw = student.observedMarkedAtRaw else { return nil }
                    return KioskMark(status: status, markedAt: time, observedMarkedAtRaw: raw,
                                     absenceInformed: student.absenceInformed, lateReason: student.lateReason)
                }
                return Row(studentId: student.studentId, fullName: student.fullName, avatarUrl: student.avatarUrl,
                           mark: mark, dismissedAt: dismissals.first { $0.studentId == student.studentId }?.dismissedAt)
            }
            let slot = KioskSession(id: session.id, scheduleTime: cls.scheduleTime,
                                    startedAt: session.startedAt, endedAt: session.endedAt)
            return ClassRoster(slot: slot, roster: rows)
        }
        return Self(sessionDate: AttendanceService.ymdFormatter.string(from: now), sessions: sessions)
    }

    func entries(on date: Date, owner: UUID) throws -> [KioskEntry] {
        guard sessionDate == AttendanceService.ymdFormatter.string(from: date) else {
            throw DecodingError.dataCorrupted(.init(codingPath: [CodingKeys.sessionDate],
                                                     debugDescription: "Expected today's Singapore roster"))
        }
        var entries: [UUID: KioskEntry] = [:]
        var sessionIds: Set<UUID> = []
        // The RPC orders classes. The first class supplies the name and photo, and writes follow that order.
        for session in sessions {
            var studentIds: Set<UUID> = []
            guard sessionIds.insert(session.slot.id).inserted else {
                throw DecodingError.dataCorrupted(.init(codingPath: [CodingKeys.sessions],
                                                         debugDescription: "Duplicate kiosk session"))
            }
            for row in session.roster {
                guard studentIds.insert(row.studentId).inserted else {
                    throw DecodingError.dataCorrupted(.init(codingPath: [CodingKeys.sessions],
                                                             debugDescription: "Duplicate student in one session"))
                }
                var slot = session.slot
                slot.mark = row.mark
                slot.dismissedAt = row.dismissedAt
                entries[row.studentId, default: KioskEntry(
                    studentId: row.studentId, fullName: row.fullName,
                    sessions: [], avatarUrl: row.avatarUrl, ownerUserId: owner
                )].sessions.append(slot)
            }
        }
        return entries.values.map { entry in
            var card = entry
            card.updateSummary()
            return card
        }.sorted {
            if $0.fullName != $1.fullName { return $0.fullName < $1.fullName }
            return $0.studentId.uuidString < $1.studentId.uuidString
        }
    }
}

// Nullable keys are still required. A missing status or dismissal must never look like a fresh card.
extension PreparedKioskRoster.ClassRoster: Decodable {
    enum CodingKeys: String, CodingKey {
        case id, roster
        case scheduleTime = "schedule_time"
        case startedAt = "started_at"
        case endedAt = "ended_at"
    }

    init(from decoder: Decoder) throws {
        let data = try decoder.container(keyedBy: CodingKeys.self)
        slot = KioskSession(
            id: try data.decode(UUID.self, forKey: .id),
            scheduleTime: try data.decode(String?.self, forKey: .scheduleTime),
            startedAt: try data.decode(Date?.self, forKey: .startedAt),
            endedAt: try data.decode(Date?.self, forKey: .endedAt))
        if let time = slot.scheduleTime,
           time.wholeMatch(of: #/(?:[01][0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9](?:\.[0-9]{1,9})?)?/#) == nil {
            throw DecodingError.dataCorruptedError(forKey: .scheduleTime, in: data, debugDescription: "Invalid class time")
        }
        roster = try data.decode([PreparedKioskRoster.Row].self, forKey: .roster)
    }
}

extension PreparedKioskRoster.Row: Decodable {
    enum CodingKeys: String, CodingKey { case dismissedAt = "dismissed_at" }

    init(from decoder: Decoder) throws {
        let data = try decoder.container(keyedBy: RosterEntry.CodingKeys.self)
        studentId = try data.decode(UUID.self, forKey: .studentId)
        fullName = try data.decode(String.self, forKey: .fullName)
        avatarUrl = try data.decode(String?.self, forKey: .avatarUrl)
        mark = try KioskMark(from: decoder)
        guard !fullName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .fullName, in: data, debugDescription: "Missing student name")
        }
        dismissedAt = try decoder.container(keyedBy: CodingKeys.self).decode(Date?.self, forKey: .dismissedAt)
    }
}

extension KioskMark {
    init?(from decoder: Decoder) throws {
        let data = try decoder.container(keyedBy: RosterEntry.CodingKeys.self)
        let status = try data.decode(AttendanceStatus?.self, forKey: .status)
        let raw = try data.decode(String?.self, forKey: .markedAt)
        let informed = try data.decode(Bool?.self, forKey: .absenceInformed)
        let reason = try data.decode(String?.self, forKey: .lateReason)
        if status == nil && raw == nil && informed == nil && reason == nil { return nil }
        guard let status, let raw, status == .absent || informed == nil, status == .late || reason == nil else {
            throw DecodingError.dataCorruptedError(forKey: .status, in: data, debugDescription: "Invalid attendance mark")
        }
        self.init(status: status, markedAt: try data.decode(Date.self, forKey: .markedAt),
                  observedMarkedAtRaw: raw, absenceInformed: informed, lateReason: reason)
    }
}

extension KioskEntry {
    mutating func updateSummary() {
        status = nil
        markedAt = nil
        lateReason = nil
        absenceInformed = nil
        dismissedAt = sessions.lazy.compactMap(\.dismissedAt).max()
        for slot in sessions {
            guard let mark = slot.mark else { continue }
            status = AttendanceService.worstStatus(status, mark.status)
            markedAt = max(markedAt ?? mark.markedAt, mark.markedAt)
            absenceInformed = absenceInformed ?? mark.absenceInformed
            if mark.status == .late, let reason = mark.lateReason, !reason.isEmpty {
                lateReason = reason
            }
        }
    }
}

enum KioskAttendanceError: Error {
    case staleCard, invalidRequest, invalidReceipt
}

struct KioskAttendanceWrite: Encodable {
    enum Action: Equatable {
        case signIn, mark(AttendanceStatus), clear

        var name: String {
            switch self {
            case .signIn: return "sign_in"
            case .mark(let status): return status.rawValue
            case .clear: return "clear"
            }
        }

        func accepts(_ status: AttendanceStatus?) -> Bool {
            switch self {
            case .signIn: return status == .late || status == .present
            case .mark(let requested): return requested == status
            case .clear: return status == nil
            }
        }
    }

    let entry: KioskEntry
    let action: Action
    let absenceInformed: Bool?
    let lateReason: String?
    private let mutations: [UUID]

    init(entry: KioskEntry, action: Action, absenceInformed: Bool? = nil, lateReason: String? = nil) throws {
        let reason = lateReason?.trimmingCharacters(in: .whitespacesAndNewlines)
        if entry.isDismissed && (action == .clear || action == .mark(.absent) || action == .signIn) {
            throw KioskAttendanceError.invalidRequest
        }
        guard !entry.hasEndedSession, (1...100).contains(entry.sessions.count),
              Set(entry.sessions.map(\.id)).count == entry.sessions.count,
              absenceInformed == nil || action == .mark(.absent),
              reason == nil || (action == .mark(.late) && reason?.isEmpty == false) else {
            throw KioskAttendanceError.invalidRequest
        }
        self.entry = entry
        self.action = action
        self.absenceInformed = absenceInformed
        self.lateReason = reason
        mutations = entry.sessions.map { _ in UUID() }
    }

    private enum Keys: String, CodingKey {
        case student = "p_student_id", sessions = "p_sessions", action = "p_action", informed = "p_absence_informed"
        case session = "session_id", observed = "observed_marked_at", mutation = "client_mutation_id", reason = "late_reason"
    }

    func encode(to encoder: Encoder) throws {
        var data = encoder.container(keyedBy: Keys.self)
        try data.encode(entry.studentId, forKey: .student)
        try data.encode(action.name, forKey: .action)
        try data.encode(absenceInformed, forKey: .informed)
        var rows = data.nestedUnkeyedContainer(forKey: .sessions)
        for (session, mutation) in zip(entry.sessions, mutations) {
            var row = rows.nestedContainer(keyedBy: Keys.self)
            try row.encode(session.id, forKey: .session)
            try row.encode(session.mark?.observedMarkedAtRaw, forKey: .observed)
            try row.encode(mutation, forKey: .mutation)
            try row.encodeIfPresent(lateReason, forKey: .reason)
        }
    }

    struct Receipt: Decodable {
        let sessionId: UUID
        let mark: KioskMark?

        init(from decoder: Decoder) throws {
            sessionId = try decoder.container(keyedBy: Keys.self).decode(UUID.self, forKey: .session)
            mark = try KioskMark(from: decoder)
        }
    }

    func execute(using client: PostgrestClient) async throws -> [KioskSession] {
        let receipts: [Receipt] = try await client.rpc("apply_kiosk_attendance", params: self).execute().value
        return try confirmedSessions(receipts)
    }

    func confirmedSessions(_ receipts: [Receipt]) throws -> [KioskSession] {
        guard receipts.count == entry.sessions.count else { throw KioskAttendanceError.invalidReceipt }
        var byId: [UUID: Receipt] = [:]
        for receipt in receipts {
            guard action.accepts(receipt.mark?.status),
                  receipt.mark?.absenceInformed == absenceInformed,
                  lateReason == nil || receipt.mark?.lateReason == lateReason,
                  byId.updateValue(receipt, forKey: receipt.sessionId) == nil else {
                throw KioskAttendanceError.invalidReceipt
            }
        }
        return try entry.sessions.map { session in
            guard let receipt = byId[session.id] else { throw KioskAttendanceError.invalidReceipt }
            var updated = session
            updated.mark = receipt.mark
            return updated
        }
    }

    func applyToDemo() throws -> [KioskSession] {
        let store = DemoStore.shared
        // A class can end after the card was loaded. Check every slot before changing the first one.
        for session in entry.sessions {
            guard try store.fetchSession(id: session.id).endedAt == nil else { throw KioskAttendanceError.staleCard }
        }
        let now = Date()
        return try entry.sessions.map { session in
            var updated = session
            let status: AttendanceStatus
            switch action {
            case .signIn:
                status = AttendanceService.signInStatus(
                    scheduleTime: session.scheduleTime, startedAt: session.startedAt, now: now)
            case .mark(let requested):
                status = requested
            case .clear:
                store.clearAttendance(sessionId: session.id, studentId: entry.studentId)
                updated.mark = nil
                return updated
            }
            let reason = status == .late ? lateReason ?? session.mark?.lateReason : nil
            let receipt = try store.markAttendance(
                sessionId: session.id, studentId: entry.studentId, status: status,
                lateReason: reason, absenceInformed: absenceInformed, markedAt: now)
            updated.mark = KioskMark(status: status, markedAt: now, observedMarkedAtRaw: receipt.markedAt,
                                     absenceInformed: absenceInformed, lateReason: reason)
            return updated
        }
    }
}
