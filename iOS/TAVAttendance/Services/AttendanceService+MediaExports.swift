import Foundation
import Supabase

extension AttendanceService {
    // MARK: - Student photos (PROD-04, flag: student_photos)

    /// Uploads a student photo to the `student-photos` bucket and stores its path
    /// on the student row. Returns the storage path.
    func uploadStudentPhoto(studentId: UUID, fileData: Data, fileName: String, mime: String) async throws -> String {
        if DemoMode.isActive { throw DemoModeError.unavailable(String(localized: "Photos are not stored in demo mode.")) }
        let maxBytes = 5 * 1024 * 1024
        guard fileData.count <= maxBytes else {
            throw AppError("This photo is too large. Please choose an image under 5 MB.")
        }
        let path = "\(studentId.uuidString.lowercased())/\(UUID().uuidString)-\(fileName)"
        try await db.storage.from("student-photos")
            .upload(path: path, file: fileData, options: .init(contentType: mime, upsert: true))
        try await db.from("students")
            .update(["avatar_url": path])
            .eq("id", value: studentId)
            .execute()
        return path
    }

    /// A short-lived signed URL for a private student photo path.
    func signedStudentPhotoURL(path: String) async throws -> URL {
        if DemoMode.isActive { throw DemoModeError.unavailable(String(localized: "Photos are not stored in demo mode.")) }
        return try await db.storage.from("student-photos").createSignedURL(path: path, expiresIn: 3600)
    }

    // MARK: - Device tokens (PROD-02, flag: push_notifications)

    /// Registers this device's push token for the signed-in user so the
    /// notify-parent edge function can reach them. Idempotent on the token.
    func registerDeviceToken(_ token: String, platform: String = "ios") async throws {
        if DemoMode.isActive { return }
        struct Params: Encodable {
            let token: String; let platform: String
            enum CodingKeys: String, CodingKey {
                case token = "p_token"; case platform = "p_platform"
            }
        }
        try await db.rpc(
            "register_device_token",
            params: Params(token: token, platform: platform)
        ).execute()
    }

    // MARK: - Export helpers (#7)

    /// Fetches all attendance records for a class within a date range, for export.
    ///
    /// Both joins must be inner so the date and Study Space filters exclude attendance rows.
    func fetchAttendanceForExport(classId: UUID, from: Date, to: Date) async throws -> [AttendanceExportRecord] {
        if DemoMode.isActive { return DemoStore.shared.fetchAttendanceForExport(classId: classId, from: from, to: to) }
        let start = Self.ymdFormatter.string(from: from)
        let end = Self.ymdFormatter.string(from: to)
        return try await Self.exportRows { after in
            var query = db.from("attendance_records")
                .select("""
                    id, student_id, status, marked_at, late_reason,
                    session:sessions!inner(session_date, class_id, class:classes!inner(is_study_space))
                    """)
                .eq("session.class_id", value: classId.uuidString)
                .eq("session.class.is_study_space", value: false)
                .gte("session.session_date", value: start)
                .lte("session.session_date", value: end)
            if let after { query = query.gt("id", value: after.uuidString) }
            return try await query.order("id", ascending: true).limit(1000).execute().value
        }
    }

    /// PostgREST may cap a page below our limit. Only an empty page ends the export.
    static func exportRows(
        fetchPage: (UUID?) async throws -> [AttendanceExportRecord]
    ) async throws -> [AttendanceExportRecord] {
        var rows: [AttendanceExportRecord] = []
        while true {
            try Task.checkCancellation()
            let page = try await fetchPage(rows.last?.id)
            if page.isEmpty { return rows.sorted { $0.sessionDate < $1.sessionDate } }
            rows.append(contentsOf: page)
        }
    }
}

/// Attendance row joined with its session date, used by the export screen.
/// QA-04: carries the authoritative `session_date` so the CSV/PDF "Date" column
/// is correct even for records that were marked offline and synced on a later day.
struct AttendanceExportRecord: Codable {
    let id: UUID
    let studentId: UUID
    let status: AttendanceStatus
    let markedAt: Date?
    let lateReason: String?
    let session: SessionDate

    /// The session date is the true class date; `sessionDate` is "yyyy-MM-dd".
    var sessionDate: String { session.sessionDate }

    struct SessionDate: Codable {
        let sessionDate: String
        enum CodingKeys: String, CodingKey { case sessionDate = "session_date" }
    }

    enum CodingKeys: String, CodingKey {
        case id
        case studentId  = "student_id"
        case status
        case markedAt   = "marked_at"
        case lateReason = "late_reason"
        case session
    }
}
