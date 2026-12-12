import Foundation
import Combine
import CryptoKit
import Security
import Supabase

struct PendingAttendanceRecord: Codable {
    let ownerUserId: UUID
    let sessionId: UUID
    let studentId: UUID
    var status: AttendanceStatus?
    var notes: String?
    var absenceInformed: Bool?
    // var (not let): an in-place correction reassigns a fresh clientMutationId and
    // markedAt so an in-flight sync of the old id can't clobber the newer tap.
    var clientMutationId: String
    var markedAt: Date
    var isQuarantined: Bool = false
    var isSynced: Bool
    /// Last **server** `marked_at` the roster showed when this row was first
    /// queued. Nil means the client observed no attendance row. Never the
    /// device queue timestamp (`markedAt` above).
    var observedMarkedAt: Date?
    var observedMarkedAtRaw: String?
    /// False for migrated v3 envelopes that omitted the observation. New
    /// queue writes always observe the roster and set this true.
    var didObserveRow: Bool

    enum CodingKeys: String, CodingKey {
        case ownerUserId, sessionId, studentId, status, notes
        case absenceInformed, clientMutationId, markedAt, isSynced
        case observedMarkedAt = "observed_marked_at"
        case didObserveRow, observedMarkedAtRaw, isQuarantined
    }

    init(
        ownerUserId: UUID,
        sessionId: UUID,
        studentId: UUID,
        status: AttendanceStatus?,
        notes: String?,
        absenceInformed: Bool?,
        clientMutationId: String,
        markedAt: Date,
        isSynced: Bool,
        observedMarkedAt: Date? = nil,
        didObserveRow: Bool = false,
        observedMarkedAtRaw: String? = nil
    ) {
        self.ownerUserId = ownerUserId
        self.sessionId = sessionId
        self.studentId = studentId
        self.status = status
        self.notes = notes
        self.absenceInformed = absenceInformed
        self.clientMutationId = clientMutationId
        self.markedAt = markedAt
        self.isSynced = isSynced
        self.observedMarkedAt = observedMarkedAt
        self.observedMarkedAtRaw = observedMarkedAtRaw
        self.didObserveRow = didObserveRow
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        ownerUserId = try container.decode(UUID.self, forKey: .ownerUserId)
        sessionId = try container.decode(UUID.self, forKey: .sessionId)
        studentId = try container.decode(UUID.self, forKey: .studentId)
        status = try container.decodeIfPresent(AttendanceStatus.self, forKey: .status)
        notes = try container.decodeIfPresent(String.self, forKey: .notes)
        absenceInformed = try container.decodeIfPresent(Bool.self, forKey: .absenceInformed)
        clientMutationId = try container.decode(String.self, forKey: .clientMutationId)
        markedAt = try container.decode(Date.self, forKey: .markedAt)
        isQuarantined = try container.decodeIfPresent(Bool.self, forKey: .isQuarantined) ?? false
        isSynced = try container.decode(Bool.self, forKey: .isSynced)
        observedMarkedAt = try container.decodeIfPresent(Date.self, forKey: .observedMarkedAt)
        observedMarkedAtRaw = try container.decodeIfPresent(String.self, forKey: .observedMarkedAtRaw)
        if let flag = try container.decodeIfPresent(Bool.self, forKey: .didObserveRow) {
            didObserveRow = flag
        } else {
            // v3 envelopes omit the key. Presence of observed_marked_at
            // (including JSON null) means this client observed the roster.
            didObserveRow = container.contains(.observedMarkedAt)
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(ownerUserId, forKey: .ownerUserId)
        try container.encode(sessionId, forKey: .sessionId)
        try container.encode(studentId, forKey: .studentId)
        try container.encodeIfPresent(status, forKey: .status)
        try container.encodeIfPresent(notes, forKey: .notes)
        try container.encodeIfPresent(absenceInformed, forKey: .absenceInformed)
        try container.encode(clientMutationId, forKey: .clientMutationId)
        try container.encode(markedAt, forKey: .markedAt)
        try container.encode(isQuarantined, forKey: .isQuarantined)
        try container.encode(isSynced, forKey: .isSynced)
        try container.encode(didObserveRow, forKey: .didObserveRow)
        try container.encodeIfPresent(observedMarkedAtRaw, forKey: .observedMarkedAtRaw)
        if didObserveRow {
            if let observedMarkedAt {
                try container.encode(observedMarkedAt, forKey: .observedMarkedAt)
            } else {
                try container.encodeNil(forKey: .observedMarkedAt)
            }
        }
    }

    /// Rotates mutation identity for a new local correction. The original
    /// observed server `marked_at` snapshot is preserved for CAS.
    @discardableResult
    mutating func applyCorrection(
        status: AttendanceStatus?,
        notes: String?,
        absenceInformed: Bool?,
        markedAt: Date = Date(),
        clientMutationId: String = UUID().uuidString,
        afterTransportFailure: Bool = false
    ) -> Bool {
        // An explicit offline edit can requeue a rejected mark. Automatic fallback cannot.
        guard !afterTransportFailure || !isQuarantined else { return false }
        self.status = status
        self.notes = notes
        self.absenceInformed = absenceInformed
        self.clientMutationId = clientMutationId
        self.markedAt = markedAt
        self.isQuarantined = false
        self.isSynced = false
        return true
    }
}

struct PendingAttendanceEnvelope: Codable {
    let version: Int
    let ownerUserId: UUID
    let records: [PendingAttendanceRecord]
}

private struct LegacyPendingAttendanceRecord: Codable {
    let ownerUserId: UUID
    let sessionId: UUID
    let studentId: UUID
    let status: String
    let notes: String?
    let clientMutationId: String
    let markedAt: Date
    let isSynced: Bool
}

private struct LegacyPendingAttendanceEnvelope: Codable {
    let version: Int
    let ownerUserId: UUID
    let records: [LegacyPendingAttendanceRecord]
}

enum PendingAttendanceQueueCodec {
    static let version = 4
    /// v3 envelopes lack `observed_marked_at`; decode them as unknown observation.
    private static let previousVersion = 3

    static func recordsBelongToOwner(
        _ records: [PendingAttendanceRecord],
        ownerUserId: UUID
    ) -> Bool {
        records.allSatisfy { $0.ownerUserId == ownerUserId }
    }

    static func encode(ownerUserId: UUID, records: [PendingAttendanceRecord]) -> Data? {
        guard recordsBelongToOwner(records, ownerUserId: ownerUserId) else { return nil }
        return try? JSONEncoder().encode(PendingAttendanceEnvelope(
            version: version,
            ownerUserId: ownerUserId,
            records: records
        ))
    }

    /// Returns nil for malformed, legacy-unowned, wrong-owner, or mixed-owner data.
    static func decode(_ data: Data, expectedOwnerUserId: UUID) -> [PendingAttendanceRecord]? {
        let decoder = JSONDecoder()
        if let envelope = try? decoder.decode(PendingAttendanceEnvelope.self, from: data),
           (envelope.version == version || envelope.version == previousVersion),
           envelope.ownerUserId == expectedOwnerUserId,
           recordsBelongToOwner(envelope.records, ownerUserId: expectedOwnerUserId) {
            return envelope.records
        }
        guard let envelope = try? decoder.decode(LegacyPendingAttendanceEnvelope.self, from: data),
              envelope.version == 2,
              envelope.ownerUserId == expectedOwnerUserId else { return nil }
        let records = envelope.records.map {
            PendingAttendanceRecord(
                ownerUserId: $0.ownerUserId,
                sessionId: $0.sessionId,
                studentId: $0.studentId,
                status: AttendanceStatus(rawValue: $0.status),
                notes: $0.notes,
                absenceInformed: nil,
                clientMutationId: $0.clientMutationId,
                markedAt: $0.markedAt,
                isSynced: $0.isSynced,
                observedMarkedAt: nil,
                didObserveRow: false
            )
        }
        return recordsBelongToOwner(records, ownerUserId: expectedOwnerUserId) ? records : nil
    }
}

enum PendingAttendanceQueueCipher {
    private static let version: UInt8 = 1
    private static let authenticatedContext = Data("pendingAttendance".utf8)

    static func seal(_ plaintext: Data, using key: SymmetricKey) throws -> Data {
        let sealed = try AES.GCM.seal(
            plaintext,
            using: key,
            authenticating: authenticatedContext
        )
        guard let combined = sealed.combined else {
            throw CocoaError(.fileWriteUnknown)
        }
        return Data([version]) + combined
    }

    static func open(_ payload: Data, using key: SymmetricKey) throws -> Data {
        guard payload.first == version else {
            throw CocoaError(.fileReadCorruptFile)
        }
        let box = try AES.GCM.SealedBox(combined: payload.dropFirst())
        return try AES.GCM.open(
            box,
            using: key,
            authenticating: authenticatedContext
        )
    }
}

private enum PendingAttendanceQueueKeychain {
    private static let service = "com.tava.TAVAttendance.pending-attendance"
    private static let account = "aes-gcm-v1"
    private static let keyBytes = 32

    static func loadOrCreate() -> SymmetricKey? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecSuccess, let data = result as? Data, data.count == keyBytes {
            return SymmetricKey(data: data)
        }
        guard status == errSecItemNotFound else { return nil }

        var bytes = Data(count: keyBytes)
        let randomStatus = bytes.withUnsafeMutableBytes {
            SecRandomCopyBytes(kSecRandomDefault, keyBytes, $0.baseAddress!)
        }
        guard randomStatus == errSecSuccess else { return nil }

        let add: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: bytes
        ]
        guard SecItemAdd(add as CFDictionary, nil) == errSecSuccess else {
            // Another process may have won the create race.
            return loadExisting()
        }
        return SymmetricKey(data: bytes)
    }

    private static func loadExisting() -> SymmetricKey? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data,
              data.count == keyBytes else { return nil }
        return SymmetricKey(data: data)
    }
}

struct RosterPendingMarks {
    struct Mark {
        let status: AttendanceStatus?
        let absenceInformed: Bool?
        let markedAt: Date
    }

    // Rebuild only on a queue change. SwiftUI reads never open the Keychain
    // or retain the decrypted envelope, notes, or mutation IDs.
    struct Index {
        private var sessions: [UUID: [UUID: Mark]] = [:]
        private var needsReconciliation = false
        var hasPending: Bool { !sessions.isEmpty }

        init(_ records: [PendingAttendanceRecord] = []) {
            for record in records where !record.isSynced {
                if record.isQuarantined { needsReconciliation = true }
                guard sessions[record.sessionId]?[record.studentId] == nil else { continue }
                sessions[record.sessionId, default: [:]][record.studentId] = Mark(
                    status: record.status, absenceInformed: record.absenceInformed, markedAt: record.markedAt)
            }
        }

        func marks(sessionId: UUID) -> RosterPendingMarks {
            RosterPendingMarks(byStudent: sessions[sessionId] ?? [:],
                               hasPending: hasPending, needsReconciliation: needsReconciliation)
        }
    }

    let byStudent: [UUID: Mark]
    let hasPending: Bool
    let needsReconciliation: Bool

    func status(for entry: RosterEntry, local: AttendanceStatus?, cleared: Bool) -> AttendanceStatus? {
        if cleared { return nil }
        if let local { return local }
        // A queued clear must hide the server's previous mark.
        if let pending = byStudent[entry.studentId] { return pending.status }
        return entry.status
    }
}

extension RosterPendingMarks {
    init(sessionId: UUID, ownerPending: [PendingAttendanceRecord]) {
        self = Index(ownerPending).marks(sessionId: sessionId)
    }
}

@MainActor
final class PendingAttendanceStore: ObservableObject {
    // Singleton: ownership state and the write-through UserDefaults key must move
    // atomically across sign-in/sign-out transitions.
    static let shared = PendingAttendanceStore()
    private let defaults: UserDefaults
    private let loadKey: () -> SymmetricKey?

    private init() {
        defaults = .standard
        loadKey = PendingAttendanceQueueKeychain.loadOrCreate
    }

    #if DEBUG
    init(testDefaults: UserDefaults, encryptionKey: SymmetricKey?) {
        precondition(testDefaults !== UserDefaults.standard)
        defaults = testDefaults
        loadKey = { encryptionKey }
    }
    #endif

    private let key = "pendingAttendance"
    private(set) var activeOwnerUserId: UUID?
    @Published private var markIndex = RosterPendingMarks.Index()
    let replayTasks = AttendanceReplayTasks()

    // A locked or unreadable queue still needs a warning before sign-out.
    var mayHaveUnsyncedMarks: Bool {
        markIndex.hasPending || defaults.object(forKey: key) != nil
    }

    func marks(ownerUserId: UUID?, sessionId: UUID) -> RosterPendingMarks {
        guard let ownerUserId, ownerUserId == activeOwnerUserId else {
            return RosterPendingMarks.Index().marks(sessionId: sessionId)
        }
        return markIndex.marks(sessionId: sessionId)
    }

    /// Activates the authenticated account and purges legacy or foreign queues.
    func activateOwner(_ ownerUserId: UUID) {
        if activeOwnerUserId != ownerUserId { replayTasks.cancelAll() }
        markIndex = .init()
        activeOwnerUserId = ownerUserId
        guard let data = defaults.data(forKey: key) else { return }
        if let encryptionKey = loadKey(),
           let plaintext = try? PendingAttendanceQueueCipher.open(data, using: encryptionKey) {
            if let records = PendingAttendanceQueueCodec.decode(plaintext, expectedOwnerUserId: ownerUserId) {
                markIndex = .init(records)
            } else {
                struct Owner: Decodable { let ownerUserId: UUID }
                if let saved = try? JSONDecoder().decode(Owner.self, from: plaintext), saved.ownerUserId != ownerUserId {
                    defaults.removeObject(forKey: key)
                }
            }
            return
        }

        // Only migrate known plaintext. A locked Keychain or unreadable ciphertext
        // is not evidence of a foreign queue.
        if let legacy = PendingAttendanceQueueCodec.decode(data, expectedOwnerUserId: ownerUserId) {
            _ = save(ownerUserId: ownerUserId, records: legacy)
        } else if (try? JSONSerialization.jsonObject(with: data)) != nil {
            defaults.removeObject(forKey: key)
        }
    }

    func pause() {
        replayTasks.cancelAll()
        activeOwnerUserId = nil
        markIndex = .init()
    }

    func clear() {
        pause()
        defaults.removeObject(forKey: key)
    }

    private func load(ownerUserId: UUID) -> [PendingAttendanceRecord]? {
        guard activeOwnerUserId == ownerUserId else { return nil }
        guard let stored = defaults.object(forKey: key) else {
            return markIndex.hasPending ? nil : []
        }
        guard let data = stored as? Data else { return nil }
        return decryptAndDecode(data, ownerUserId: ownerUserId)
    }

    enum SessionEndBlocked: LocalizedError {
        case unavailable, pending

        var errorDescription: String? {
            switch self {
            case .unavailable:
                return "Could not check saved attendance. Unlock the device and reopen the register before ending class."
            case .pending:
                return "Open the register and sync this class’s attendance. Resolve any rejected marks before ending class."
            }
        }
    }

    func checkSessionEnd(ownerUserId: UUID, sessionId: UUID) throws {
        guard let records = load(ownerUserId: ownerUserId) else { throw SessionEndBlocked.unavailable }
        if records.contains(where: { !$0.isSynced && $0.sessionId == sessionId }) {
            throw SessionEndBlocked.pending
        }
    }

    private func decryptAndDecode(
        _ encrypted: Data,
        ownerUserId: UUID
    ) -> [PendingAttendanceRecord]? {
        guard let key = loadKey(),
              let plaintext = try? PendingAttendanceQueueCipher.open(encrypted, using: key) else {
            return nil
        }
        return PendingAttendanceQueueCodec.decode(
            plaintext,
            expectedOwnerUserId: ownerUserId
        )
    }

    private func save(ownerUserId: UUID, records: [PendingAttendanceRecord]) -> Bool {
        guard activeOwnerUserId == ownerUserId else { return false }
        if records.isEmpty {
            defaults.removeObject(forKey: key)
            markIndex = .init()
            return true
        }
        guard let plaintext = PendingAttendanceQueueCodec.encode(
                ownerUserId: ownerUserId,
                records: records
              ),
              let encryptionKey = loadKey(),
              let encrypted = try? PendingAttendanceQueueCipher.seal(
                plaintext,
                using: encryptionKey
              ),
              decryptAndDecode(encrypted, ownerUserId: ownerUserId) != nil else {
            return false
        }
        defaults.set(encrypted, forKey: key)
        markIndex = .init(records)
        return true
    }

    @discardableResult
    func add(
        ownerUserId: UUID,
        sessionId: UUID,
        studentId: UUID,
        status: AttendanceStatus?,
        notes: String?,
        absenceInformed: Bool? = nil,
        observedMarkedAt: Date?,
        observedMarkedAtRaw: String? = nil,
        afterTransportFailure: Bool = false
    ) -> Bool {
        guard var records = load(ownerUserId: ownerUserId) else { return false }
        if let index = records.firstIndex(where: { $0.sessionId == sessionId && $0.studentId == studentId }) {
            // Keep the original observed server snapshot from first queue; do
            // not replace it with this tap's local optimistic time.
            guard records[index].applyCorrection(
                status: status,
                notes: notes,
                absenceInformed: absenceInformed,
                afterTransportFailure: afterTransportFailure
            ) else { return false }
        } else {
            let record = PendingAttendanceRecord(
                ownerUserId: ownerUserId,
                sessionId: sessionId,
                studentId: studentId,
                status: status,
                notes: notes,
                absenceInformed: absenceInformed,
                clientMutationId: UUID().uuidString,
                markedAt: Date(),
                isSynced: false,
                observedMarkedAt: observedMarkedAt,
                didObserveRow: true,
                observedMarkedAtRaw: observedMarkedAtRaw
            )
            records.append(record)
        }
        return save(ownerUserId: ownerUserId, records: records)
    }

    func allPending(ownerUserId: UUID) -> [PendingAttendanceRecord] {
        load(ownerUserId: ownerUserId)?.filter { !$0.isSynced } ?? []
    }

    func quarantine(ownerUserId: UUID, clientMutationId: String) {
        guard var records = load(ownerUserId: ownerUserId) else { return }
        guard let index = records.firstIndex(where: { $0.clientMutationId == clientMutationId }) else { return }
        records[index].isQuarantined = true
        _ = save(ownerUserId: ownerUserId, records: records)
    }

    /// Removes successfully-synced records from the store entirely so UserDefaults
    /// does not grow unbounded over time.
    func markSynced(ownerUserId: UUID, clientMutationIds: Set<String>) {
        guard let records = load(ownerUserId: ownerUserId) else { return }
        let remaining = records.filter {
            !$0.isSynced && !clientMutationIds.contains($0.clientMutationId)
        }
        _ = save(ownerUserId: ownerUserId, records: remaining)
    }
}

/// A failed RPC is atomic. Split only permanent SQL rejections to isolate the
/// offending mutation; transport/auth-expiry/cancellation errors retain the rest.
enum OfflineAttendanceSync {
    static func isPermanent(_ error: Error) -> Bool {
        guard let code = (error as? PostgrestError)?.code else { return false }
        return code == "42501" || code.hasPrefix("22") || code.hasPrefix("23")
    }

    @MainActor
    static func run<Record>(
        _ records: [Record],
        isPermanent: (Error) -> Bool = OfflineAttendanceSync.isPermanent,
        send: ([Record]) async throws -> Void,
        quarantine: (Record) -> Void
    ) async throws {
        func submit(_ batch: [Record]) async throws {
            do {
                try Task.checkCancellation()
                try await send(batch)
                try Task.checkCancellation()
            } catch {
                try Task.checkCancellation()
                guard isPermanent(error) else { throw error }
                if batch.count == 1 {
                    quarantine(batch[0])
                } else {
                    let middle = batch.count / 2
                    try await submit(Array(batch[..<middle]))
                    try await submit(Array(batch[middle...]))
                }
            }
        }
        for start in stride(from: 0, to: records.count, by: 500) {
            try await submit(Array(records[start..<min(start + 500, records.count)]))
        }
    }
}

/// Owns every drain, including tasks started by a reconnect callback. Clearing
/// the queue cancels captured batches too, before logout performs any network IO.
@MainActor
final class AttendanceReplayTasks {
    private var tasks: [UUID: Task<Void, Error>] = [:]

    func run(_ operation: @escaping @MainActor () async throws -> Void) async throws {
        try Task.checkCancellation()
        let id = UUID()
        let task = Task { @MainActor in
            try Task.checkCancellation()
            try await operation()
            try Task.checkCancellation()
        }
        tasks[id] = task
        defer { tasks.removeValue(forKey: id) }
        try await withTaskCancellationHandler {
            try await task.value
        } onCancel: {
            task.cancel()
        }
    }

    func cancelAll() {
        for task in tasks.values { task.cancel() }
        tasks.removeAll()
    }
}
