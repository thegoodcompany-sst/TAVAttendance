import Foundation

// MARK: - Result slip subject (only Math and English in v1)
enum ResultSlipSubject: String, Codable, CaseIterable, Identifiable {
    case math    = "Math"
    case english = "English"
    var id: String { rawValue }

    var displayName: String { self == .math ? "Mathematics" : "English" }

    /// Maps the free-text `classes.subject` values in prod ("Math", "Mathematics ",
    /// "english"…) onto the canonical two subjects; nil for anything else.
    init?(normalizing raw: String?) {
        let s = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if s.hasPrefix("math") { self = .math }
        else if s.hasPrefix("eng") { self = .english }
        else { return nil }
    }
}

// MARK: - Student results (migration 023): one grade per student per subject
enum GradeBands {
    static let primary   = ["AL1", "AL2", "AL3", "AL4", "AL5", "AL6", "AL7", "AL8"]
    static let secondary = ["A1", "A2", "B3", "B4", "C5", "C6", "D7", "E8", "F9"]
}

struct StudentResult: Codable, Identifiable {
    let id: UUID
    let studentId: UUID
    let subject: String
    let grade: String

    enum CodingKeys: String, CodingKey {
        case id, subject, grade
        case studentId = "student_id"
    }
}

struct StudentResultUpsert: Encodable {
    let studentId: UUID
    let subject: String
    let grade: String
    let updatedBy: UUID?

    enum CodingKeys: String, CodingKey {
        case subject, grade
        case studentId = "student_id"
        case updatedBy = "updated_by"
    }
}

struct Profile: Codable, Identifiable {
    let id: UUID
    let fullName: String
    let role: String
    let phone: String?

    enum CodingKeys: String, CodingKey {
        case id, phone, role
        case fullName = "full_name"
    }
}

/// Staff-facing teacher picker projection from `get_tutor_directory()`
/// (migration 073). A tutor's `profiles` read returns only their own row, so
/// peer selectors (substitute pickers) read this shaped RPC instead.
struct TutorDirectoryEntry: Codable, Identifiable {
    let id: UUID
    let fullName: String

    enum CodingKeys: String, CodingKey {
        case id
        case fullName = "full_name"
    }
}

struct TAVClass: Codable, Identifiable {
    let id: UUID
    let name: String
    let subject: String?
    let level: String?
    let scheduleDay: String?
    let scheduleTime: String?
    let durationMinutes: Int
    let isActive: Bool
    let recurrenceRule: String?      // RFC 5545 RRULE, e.g. "FREQ=WEEKLY;BYDAY=MO"
    let recurrenceEndDate: String?   // "yyyy-MM-dd", nil = open-ended
    // Migration 015: the internal Study Space (drop-in) class. Optional for decode
    // safety against prod schema drift; treat nil as false.
    let isStudySpace: Bool?
    // Shaped by get_my_classes. Recent substitute history can remain visible
    // even when the caller has no authority over today's session.
    let canManageSessions: Bool?
    let canOperateTodaySession: Bool?

    enum CodingKeys: String, CodingKey {
        case id, name, subject, level
        case scheduleDay        = "schedule_day"
        case scheduleTime       = "schedule_time"
        case durationMinutes    = "duration_minutes"
        case isActive           = "is_active"
        case recurrenceRule     = "recurrence_rule"
        case recurrenceEndDate  = "recurrence_end_date"
        case isStudySpace       = "is_study_space"
        case canManageSessions  = "can_manage_sessions"
        case canOperateTodaySession = "can_operate_today_session"
    }
}

struct Student: Codable, Identifiable {
    let id: UUID
    let fullName: String
    let school: String?
    let yearOfStudy: String?
    let isActive: Bool
    // Private storage path, even though the database column is named avatar_url.
    let avatarUrl: String?

    enum CodingKeys: String, CodingKey {
        case id, school
        case fullName    = "full_name"
        case yearOfStudy = "year_of_study"
        case isActive    = "is_active"
        case avatarUrl   = "avatar_url"
    }
}

extension Student {
    /// Classifies free-text year_of_study ("P5", "sec 2", "3") into primary/secondary
    /// to pick the grade band; nil when ambiguous (grade picker then shows both).
    var isPrimaryLevel: Bool? {
        let s = (yearOfStudy ?? "").trimmingCharacters(in: .whitespaces).lowercased()
        if s.hasPrefix("p") || s.contains("pri") { return true }
        if s.hasPrefix("s") || s.contains("sec") { return false }
        return nil
    }
}

struct Session: Codable, Identifiable, Hashable {
    let id: UUID
    let classId: UUID
    let sessionDate: String
    let topic: String?
    let notes: String?
    let startedAt: Date?
    let endedAt: Date?      // set when tutor ends the class; nil while in progress
    let subTutorId: UUID?   // per-session substitute tutor

    enum CodingKeys: String, CodingKey {
        case id, topic, notes
        case classId     = "class_id"
        case sessionDate = "session_date"
        case startedAt   = "started_at"
        case endedAt     = "ended_at"
        case subTutorId  = "sub_tutor_id"
    }
}

enum RetrospectiveSessionRules {
    static func isPastDate(_ date: Date, today: Date = Date(), calendar: Calendar = .current) -> Bool {
        calendar.startOfDay(for: date) < calendar.startOfDay(for: today)
    }

    static func existingSession(on date: Date, in sessions: [Session]) -> Session? {
        let value = AttendanceService.ymdFormatter.string(from: date)
        return sessions.first { $0.sessionDate == value }
    }

    static func editorEnabled(
        for session: Session, flagEnabled: Bool, today: Date = Date()
    ) -> Bool {
        guard flagEnabled,
              let date = AttendanceService.ymdFormatter.date(from: session.sessionDate) else { return false }
        return isPastDate(date, today: today, calendar: AttendanceService.ymdFormatter.calendar)
    }
}

enum AttendanceStatus: String, Codable, CaseIterable {
    case present, absent, late
}

struct AttendanceInsert: Encodable {
    let sessionId: UUID
    let studentId: UUID
    let status: AttendanceStatus
    let notes: String?
    let lateReason: String?
    let absenceInformed: Bool?
    let clientMutationId: String

    enum CodingKeys: String, CodingKey {
        case status, notes
        case sessionId        = "session_id"
        case studentId        = "student_id"
        case lateReason       = "late_reason"
        case absenceInformed  = "absence_informed"
        case clientMutationId = "client_mutation_id"
    }
}

struct RosterEntry: Codable, Identifiable {
    let studentId: UUID
    let fullName: String
    var status: AttendanceStatus?
    var markedAt: Date?
    var lateReason: String?
    var absenceInformed: Bool?
    var observedMarkedAtRaw: String? = nil
    let avatarUrl: String?

    var id: UUID { studentId }

    enum CodingKeys: String, CodingKey {
        case status
        case studentId = "student_id"
        case fullName  = "full_name"
        case markedAt  = "marked_at"
        case lateReason = "late_reason"
        case absenceInformed = "absence_informed"
        case avatarUrl = "avatar_url"
    }
}

extension RosterEntry {
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        studentId = try container.decode(UUID.self, forKey: .studentId)
        fullName = try container.decode(String.self, forKey: .fullName)
        status = try container.decodeIfPresent(AttendanceStatus.self, forKey: .status)
        markedAt = try container.decodeIfPresent(Date.self, forKey: .markedAt)
        observedMarkedAtRaw = try container.decodeIfPresent(String.self, forKey: .markedAt)
        lateReason = try container.decodeIfPresent(String.self, forKey: .lateReason)
        absenceInformed = try container.decodeIfPresent(Bool.self, forKey: .absenceInformed)
        avatarUrl = try container.decodeIfPresent(String.self, forKey: .avatarUrl)
    }

    mutating func acknowledge(status: AttendanceStatus?, absenceInformed: Bool?, markedAt: String?) {
        self.status = status
        lateReason = nil
        self.absenceInformed = absenceInformed
        observedMarkedAtRaw = markedAt
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        self.markedAt = markedAt.flatMap { formatter.date(from: $0) }
    }
}

struct AttendanceWriteReceipt: Decodable {
    let markedAt: String
    enum CodingKeys: String, CodingKey {
        case markedAt = "marked_at"
    }
}

// MARK: - Admin insert types (no server-assigned fields)

struct ClassInsert: Encodable {
    let name: String
    let subject: String?
    let level: String?
    let scheduleDay: String?
    let scheduleTime: String?
    let durationMinutes: Int
    let isActive: Bool
    let recurrenceRule: String?
    let recurrenceEndDate: String?

    enum CodingKeys: String, CodingKey {
        case name, subject, level
        case scheduleDay        = "schedule_day"
        case scheduleTime       = "schedule_time"
        case durationMinutes    = "duration_minutes"
        case isActive           = "is_active"
        case recurrenceRule     = "recurrence_rule"
        case recurrenceEndDate  = "recurrence_end_date"
    }
}

struct StudentInsert: Encodable {
    let fullName: String
    let school: String?
    let yearOfStudy: String?

    enum CodingKeys: String, CodingKey {
        case fullName    = "full_name"
        case school
        case yearOfStudy = "year_of_study"
    }
}

struct Enrollment: Codable, Identifiable {
    let id: UUID
    let studentId: UUID
    let classId: UUID
    let isActive: Bool

    enum CodingKeys: String, CodingKey {
        case id
        case studentId = "student_id"
        case classId   = "class_id"
        case isActive  = "is_active"
    }
}

struct TutorAssignment: Codable, Identifiable {
    let id: UUID
    let classId: UUID
    let tutorId: UUID

    enum CodingKeys: String, CodingKey {
        case id
        case classId = "class_id"
        case tutorId = "tutor_id"
    }
}

struct KioskMark: Equatable {
    let status: AttendanceStatus
    let markedAt: Date
    // A Date round trip can lose microseconds, which would reject the next correction.
    let observedMarkedAtRaw: String
    let absenceInformed: Bool?
    let lateReason: String?
}

// One session slot inside a KioskEntry — carries the class schedule time for auto-late detection
struct KioskSession {
    let id: UUID
    let scheduleTime: String?  // "HH:mm" as stored in classes.schedule_time, nil if unset
    let startedAt: Date?       // set when teacher taps "Start Class"; takes priority over scheduleTime
    var endedAt: Date?
    var mark: KioskMark?
    var status: AttendanceStatus? { mark?.status }
    var dismissedAt: Date?
}

// Used by the global kiosk — one entry per unique student across all today's sessions
struct KioskEntry: Identifiable {
    let studentId: UUID
    let fullName: String
    var status: AttendanceStatus?   // nil = not yet marked today
    var sessions: [KioskSession]
    var markedAt: Date?             // latest server mark across the student's sessions
    var dismissedAt: Date?          // set when admin marks student as dismissed; attendance status unchanged
    var lateReason: String?         // admin-entered reason for late arrival
    var absenceInformed: Bool?      // companion to .absent; nil = unspecified / legacy
    var avatarUrl: String?
    var ownerUserId: UUID?
    var id: UUID { studentId }
    var hasEndedSession: Bool { sessions.contains { $0.endedAt != nil } }

    // Attending = physically present, whether on time or late.
    var isAttending: Bool { status == .present || status == .late }

    // Dismissed = attended AND has been signed out by admin
    var isDismissed: Bool { dismissedAt != nil }
}

// MARK: - Dismissal

struct Dismissal: Codable, Identifiable {
    let id: UUID
    // Parent-safe RPC rows intentionally omit the staff-only session identifier.
    let sessionId: UUID?
    let studentId: UUID
    let dismissedAt: Date?
    let dismissedBy: UUID?
    let safelyHomeAt: Date?

    enum CodingKeys: String, CodingKey {
        case id
        case sessionId    = "session_id"
        case studentId    = "student_id"
        case dismissedAt  = "dismissed_at"
        case dismissedBy  = "dismissed_by"
        case safelyHomeAt = "safely_home_at"
    }
}

// MARK: - Punctuality summary

struct PunctualitySummary: Codable {
    let presentCount: Int
    let lateCount: Int
    let absentCount: Int
    let totalCount: Int
    let onTimeRate: Double?   // 0.0–1.0, nil when totalCount == 0

    enum CodingKeys: String, CodingKey {
        case presentCount = "present_count"
        case lateCount    = "late_count"
        case absentCount  = "absent_count"
        case totalCount   = "total_count"
        case onTimeRate   = "on_time_rate"
    }
}

// MARK: - Result slip

struct ResultSlip: Codable, Identifiable {
    let id: UUID
    let studentId: UUID
    let examName: String?
    let examDate: String?     // "yyyy-MM-dd"
    let subject: String?      // "Math" or "English"
    let score: Double?
    let maxScore: Double?
    let uploadedAt: Date?
    let acknowledgedAt: Date?

    enum CodingKeys: String, CodingKey {
        case id
        case studentId       = "student_id"
        case examName        = "exam_name"
        case examDate        = "exam_date"
        case subject
        case score
        case maxScore        = "max_score"
        case uploadedAt      = "uploaded_at"
        case acknowledgedAt  = "acknowledged_at"
    }

    var isAcknowledged: Bool { acknowledgedAt != nil }

    // Fraction string for display, e.g. "25 / 35"
    var fractionDisplay: String? {
        guard let s = score, let m = maxScore else { return nil }
        let sInt = s == s.rounded() ? String(Int(s)) : String(s)
        let mInt = m == m.rounded() ? String(Int(m)) : String(m)
        return "\(sInt) / \(mInt)"
    }

    var percentageDisplay: String? {
        guard let s = score, let m = maxScore, m > 0 else { return nil }
        return "\(Int((s / m * 100).rounded()))%"
    }
}

/// Client-side validation for text-only result-slip inserts (native parent portal).
enum ResultSlipInputValidation {
    enum Failure: Equatable {
        case emptyExamName
        case invalidScore
        case invalidMaxScore
        case scoreExceedsMax

        var message: String {
            switch self {
            case .emptyExamName:   return String(localized: "Exam name is required.")
            case .invalidScore:    return String(localized: "Score must be zero or greater.")
            case .invalidMaxScore: return String(localized: "Maximum score must be greater than zero.")
            case .scoreExceedsMax: return String(localized: "Score cannot exceed the maximum.")
            }
        }
    }

    static func validate(examName: String, score: Double?, maxScore: Double?) -> Failure? {
        if examName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return .emptyExamName
        }
        guard let score, score.isFinite, score >= 0 else { return .invalidScore }
        guard let maxScore, maxScore.isFinite, maxScore > 0 else { return .invalidMaxScore }
        if score > maxScore { return .scoreExceedsMax }
        return nil
    }
}

// MARK: - Parent messages (Phase 2)

struct ParentMessage: Codable, Identifiable {
    let id: UUID
    let senderId: UUID?
    let recipientId: UUID?
    let studentId: UUID?
    let subject: String?
    let body: String
    let sentAt: Date?
    let readAt: Date?
    let parentOrigin: Bool?

    enum CodingKeys: String, CodingKey {
        case id, subject, body
        case senderId    = "sender_id"
        case recipientId = "recipient_id"
        case studentId   = "student_id"
        case sentAt      = "sent_at"
        case readAt      = "read_at"
        case parentOrigin = "is_from_parent"
    }

    /// Safe parent RPCs provide this explicitly; full staff rows fall back to direction.
    var isFromParent: Bool { parentOrigin ?? (recipientId == nil) }
}

// MARK: - PDPA: policy documents (privacy notice)

struct PolicyDocument: Codable, Identifiable {
    let id: UUID
    let docType: String
    let version: String
    let title: String
    let body: String
    let isCurrent: Bool
    let publishedAt: Date?

    enum CodingKeys: String, CodingKey {
        case id, version, title, body
        case docType     = "doc_type"
        case isCurrent   = "is_current"
        case publishedAt = "published_at"
    }
}

// MARK: - PDPA: consent ledger

enum ConsentStatus: String, Codable {
    case granted
    case withdrawn
}

/// Latest consent row per (student_id, consent_type) — decoded from `current_consent` view.
struct ConsentRecord: Codable, Identifiable {
    let studentId: UUID
    let consentType: String
    let status: ConsentStatus
    let method: String
    let noticeVersion: String?
    let grantedBy: UUID?
    let parentId: UUID?
    let createdAt: Date?

    // current_consent has no id column; use the (student, type) pair as identity.
    var id: String { "\(studentId.uuidString)-\(consentType)" }

    enum CodingKeys: String, CodingKey {
        case status, method
        case studentId     = "student_id"
        case consentType   = "consent_type"
        case noticeVersion = "notice_version"
        case grantedBy     = "granted_by"
        case parentId      = "parent_id"
        case createdAt     = "created_at"
    }
}

// MARK: - PDPA: correction requests

enum CorrectionStatus: String, Codable {
    case pending, applied, rejected
}

struct CorrectionRequest: Codable, Identifiable {
    let id: UUID
    let studentId: UUID
    let requestedBy: UUID?
    let fieldName: String
    let currentValue: String?
    let requestedValue: String?
    let status: CorrectionStatus
    let reviewedBy: UUID?
    let reviewedAt: Date?
    let reviewNote: String?
    let createdAt: Date?

    enum CodingKeys: String, CodingKey {
        case id, status
        case studentId      = "student_id"
        case requestedBy    = "requested_by"
        case fieldName      = "field_name"
        case currentValue   = "current_value"
        case requestedValue = "requested_value"
        case reviewedBy     = "reviewed_by"
        case reviewedAt     = "reviewed_at"
        case reviewNote     = "review_note"
        case createdAt      = "created_at"
    }
}

// Fetched with a PostgREST join for the student profile history sheet
struct AttendanceHistoryRecord: Codable, Identifiable {
    let id: UUID
    let status: AttendanceStatus
    let markedAt: Date?
    let absenceInformed: Bool?
    let session: SessionSummary

    struct SessionSummary: Codable {
        let sessionDate: String
        let `class`: ClassSummary

        struct ClassSummary: Codable {
            let name: String
        }

        enum CodingKeys: String, CodingKey {
            case sessionDate = "session_date"
            case `class` = "class"
        }
    }

    enum CodingKeys: String, CodingKey {
        case id, status
        case markedAt = "marked_at"
        case absenceInformed = "absence_informed"
        case session
    }
}
