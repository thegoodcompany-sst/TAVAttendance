import CommonCrypto
import CryptoKit
import Foundation
import Observation
import Security
import UIKit

// MARK: - Stored PIN classification

enum StoredKioskPINDisposition: Equatable {
    case none
    case currentHash
    case legacyPlaintext
    case requiresAuthenticatedReset
}

/// Classifies a legacy PIN or an opened verifier. Unknown or damaged values must fail
/// closed and can only be cleared after device-owner authentication.
func storedKioskPINDisposition(_ storedPIN: String) -> StoredKioskPINDisposition {
    guard !storedPIN.isEmpty else { return .none }
    if storedPIN.utf8.count == 67,
       storedPIN.hasPrefix("v1:"),
       storedPIN.utf8.dropFirst(3).allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) {
        return .currentHash
    }
    if storedPIN.utf8.count == 4, storedPIN.utf8.allSatisfy({ (48...57).contains($0) }) {
        return .legacyPlaintext
    }
    return .requiresAuthenticatedReset
}

func shouldLockKioskOnStart(storedPIN: String) -> Bool {
    !storedPIN.isEmpty
}

// MARK: - Action authorization

/// Student mode may only use the normal sign-in path. Keep this policy beside the
/// mutation handler so callers cannot rely on button/context-menu visibility alone.
func isKioskActionAuthorized(_ action: GlobalKioskView.KioskAction, isAdminMode: Bool) -> Bool {
    if case .signIn = action { return true }
    return isAdminMode
}

func kioskActionRequiresUndo(_ action: GlobalKioskView.KioskAction, for entry: KioskEntry) -> Bool {
    switch action {
    case .clearAttendance, .markAbsent: return entry.isDismissed
    default: return false
    }
}

extension KioskEntry {
    var signInClosedNotice: String? {
        guard hasEndedSession else { return nil }
        return sessions.contains { $0.endedAt == nil }
            ? "A class has ended. Use an open register to make changes."
            : "Sign-in closed"
    }
}

func kioskSelectionClosureNotice(_ selected: [UUID: KioskEntry], entries: [KioskEntry]) -> String? {
    // Pull to refresh can close a class while its previous card is still selected.
    selected.values.first(where: \.hasEndedSession)?.signInClosedNotice
        ?? entries.first { selected[$0.studentId] != nil && $0.hasEndedSession }?.signInClosedNotice
}

// MARK: - Lockout state machine

/// Cumulative failure counter + absolute lockout deadline (unix seconds).
/// Counter resets only on a correct PIN (never when a lockout window expires).
struct KioskPINLockoutState: Equatable {
    var failedAttempts: Int = 0
    var lockoutUntil: TimeInterval = 0
}

enum KioskPINAttemptResult: Equatable {
    case unlocked
    case incorrect(attemptsRemaining: Int)
    case lockedOut(until: TimeInterval)
}

let kioskAttemptsBeforeLockout = 5

/// Exponential backoff keyed on cumulative failures: 5→30s, 6→1m, 7→2m … capped 1h.
func kioskLockoutDuration(forFailures failures: Int) -> TimeInterval {
    let over = max(0, failures - kioskAttemptsBeforeLockout)
    return min(30.0 * pow(2.0, Double(over)), 3600)
}

func isKioskUnlockBlocked(lockoutUntil: TimeInterval, now: TimeInterval) -> Bool {
    now < lockoutUntil
}

/// Pure lockout transition used by the PIN overlay and unit tests.
/// A live lockout wins even when the supplied PIN matches.
func evaluateKioskPINAttempt(
    pinMatches: Bool,
    state: KioskPINLockoutState,
    now: TimeInterval
) -> (state: KioskPINLockoutState, result: KioskPINAttemptResult) {
    if isKioskUnlockBlocked(lockoutUntil: state.lockoutUntil, now: now) {
        return (state, .lockedOut(until: state.lockoutUntil))
    }
    if pinMatches {
        return (KioskPINLockoutState(), .unlocked)
    }

    let failedAttempts = state.failedAttempts + 1
    let attemptsLeft = kioskAttemptsBeforeLockout - failedAttempts
    if attemptsLeft <= 0 {
        let until = now + kioskLockoutDuration(forFailures: failedAttempts)
        let next = KioskPINLockoutState(failedAttempts: failedAttempts, lockoutUntil: until)
        return (next, .lockedOut(until: until))
    }
    let next = KioskPINLockoutState(failedAttempts: failedAttempts, lockoutUntil: 0)
    return (next, .incorrect(attemptsRemaining: attemptsLeft))
}

// MARK: - Kiosk PIN storage

// Existing v1 hashes use the original vendor identifier and fallback.
@MainActor
var kioskPINSalt: String {
    UIDevice.current.identifierForVendor?.uuidString ?? "tava-kiosk-fallback"
}

/// Only the caller can commit a verified replacement to the kioskPIN preference.
/// The actor never writes preferences or grants access after a view has gone away.
actor KioskPINStore {
    // Bind the mode before queuing work, even if the user signs out while it is pending.
    private static let live = KioskPINStore { try deviceKey($0) }
    private static let demo = KioskPINStore(isDemo: true) { _ in throw Failure.unavailable }
    static var current: KioskPINStore { DemoMode.isActive ? demo : live }

    private let isDemo: Bool
    enum KeyAccess { case read, migrate, freshSetup }
    private let loadKey: @Sendable (KeyAccess) throws -> SymmetricKey
    private let prefix = "v2:"
    enum Failure: Error { case unavailable, missingKey }

    init(isDemo: Bool = false, loadKey: @escaping @Sendable (KeyAccess) throws -> SymmetricKey) {
        self.isDemo = isDemo
        self.loadKey = loadKey
    }

    @MainActor
    static func initializeIfNeeded(
        in defaults: UserDefaults = DemoMode.kioskDefaults,
        using store: KioskPINStore = .current
    ) async {
        guard defaults.object(forKey: "kioskPIN") == nil,
              await store.hasNoDeviceKey(),
              !Task.isCancelled, defaults.object(forKey: "kioskPIN") == nil else { return }
        defaults.set(false, forKey: "kioskBiometricUnlock")
        defaults.set(false, forKey: "kioskLocked")
        defaults.set("", forKey: "kioskPIN")
    }

    private func hasNoDeviceKey() -> Bool {
        guard !isDemo else { return false }
        do {
            _ = try loadKey(.read)
            return false
        } catch Failure.missingKey {
            return true
        } catch {
            return false
        }
    }

    func prepare(_ storedPIN: String, salt: String) throws -> String {
        guard !isDemo, !storedPIN.isEmpty else { return storedPIN }
        if storedPIN.hasPrefix(prefix) {
            _ = try open(storedPIN)
            return storedPIN
        }
        switch storedKioskPINDisposition(storedPIN) {
        case .legacyPlaintext: return try seal(hashPIN(storedPIN, salt: salt), access: .migrate)
        case .currentHash: return try seal(storedPIN, access: .migrate)
        case .none, .requiresAuthenticatedReset: throw Failure.unavailable
        }
    }

    func protect(_ pin: String, replacing storedPIN: String, salt: String) throws -> String {
        guard !isDemo else { return "0000" }
        guard storedKioskPINDisposition(pin) == .legacyPlaintext else { throw Failure.unavailable }
        if !storedPIN.isEmpty { _ = try open(storedPIN) }
        return try seal(hashPIN(pin, salt: salt), access: storedPIN.isEmpty ? .freshSetup : .read)
    }

    func validateForBiometrics(_ storedPIN: String) throws {
        guard !isDemo else { return }
        _ = try open(storedPIN)
    }

    func matches(entered: String, storedPIN: String, salt: String) throws -> Bool {
        if isDemo {
            return entered.count == 4 && entered.utf8.allSatisfy { (48...57).contains($0) }
        }
        guard !storedPIN.isEmpty else { return false }
        let verifier = try open(storedPIN)
        return try constantTimeEqualHex(hashPIN(entered, salt: salt), verifier)
    }

    private func seal(_ verifier: String, access: KeyAccess) throws -> String {
        let box = try AES.GCM.seal(Data(verifier.utf8), using: loadKey(access))
        guard let combined = box.combined else { throw Failure.unavailable }
        let value = prefix + combined.base64EncodedString()
        // Read the key back before discarding the only copy of a legacy credential.
        guard try constantTimeEqualHex(open(value), verifier) else { throw Failure.unavailable }
        return value
    }

    private func open(_ value: String) throws -> String {
        // A 12-byte nonce, 67-byte v1 verifier and 16-byte tag have one canonical encoding.
        guard value.hasPrefix(prefix), value.utf8.count == prefix.utf8.count + 128 else {
            throw Failure.unavailable
        }
        let encoded = String(value.dropFirst(prefix.count))
        guard let data = Data(base64Encoded: encoded), data.count == 95,
              data.base64EncodedString() == encoded else {
            throw Failure.unavailable
        }
        let box = try AES.GCM.SealedBox(combined: data)
        let bytes = try AES.GCM.open(box, using: loadKey(.read))
        guard let verifier = String(data: bytes, encoding: .utf8),
              storedKioskPINDisposition(verifier) == .currentHash else { throw Failure.unavailable }
        return verifier
    }

    private static func deviceKey(_ access: KeyAccess) throws -> SymmetricKey {
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.tava.TAVAttendance.kiosk-pin",
            kSecAttrAccount as String: "aes-gcm-v1"
        ]
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecSuccess {
            guard let data = result as? Data else { throw Failure.unavailable }
            if data.count == 32 { return SymmetricKey(data: data) }
            guard access == .freshSetup else { throw Failure.unavailable }
        } else {
            guard status == errSecItemNotFound else { throw Failure.unavailable }
            guard access != .read else { throw Failure.missingKey }
        }

        let key = SymmetricKey(size: .bits256)
        let attributes: [String: Any] = [
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            kSecValueData as String: key.withUnsafeBytes { Data($0) }
        ]
        if status == errSecSuccess {
            guard SecItemUpdate(item as CFDictionary, attributes as CFDictionary) == errSecSuccess else {
                throw Failure.unavailable
            }
            return key
        }
        let add = item.merging(attributes) { _, value in value }
        let added = SecItemAdd(add as CFDictionary, nil)
        if added == errSecDuplicateItem { return try deviceKey(.read) }
        guard added == errSecSuccess else { throw Failure.unavailable }
        return key
    }

    private func hashPIN(_ pin: String, salt: String) throws -> String {
        var derived = [UInt8](repeating: 0, count: 32)
        let status = CCKeyDerivationPBKDF(
            CCPBKDFAlgorithm(kCCPBKDF2),
            pin, pin.utf8.count,
            Array(salt.utf8), salt.utf8.count,
            CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256),
            10_000,
            &derived, derived.count
        )
        guard status == kCCSuccess else { throw Failure.unavailable }
        return "v1:" + derived.map { String(format: "%02x", $0) }.joined()
    }
}

/// Constant-time equality for PIN hash strings (mirrors Android MessageDigest.isEqual).
func constantTimeEqualHex(_ left: String, _ right: String) -> Bool {
    let a = Array(left.utf8)
    let b = Array(right.utf8)
    var difference = a.count ^ b.count
    let limit = max(a.count, b.count)
    for index in 0..<limit {
        let leftByte = index < a.count ? a[index] : 0
        let rightByte = index < b.count ? b[index] : 0
        difference |= Int(leftByte ^ rightByte)
    }
    return difference == 0
}

// MARK: - Kiosk load / refresh / empty-state policy
/// Full-screen “Loading students…” unmounts the grid. Only the first fetch, before
/// any success and while the list is still empty, may do that.
func shouldShowFullScreenLoader(
    isLoadInFlight: Bool,
    hasEntries: Bool,
    hasLoadedSuccessfully: Bool
) -> Bool {
    isLoadInFlight && !hasEntries && !hasLoadedSuccessfully
}

/// Auto-refresh must not run while a mutation, staff interaction, or load is in flight.
func shouldSkipKioskAutoRefresh(
    hasPendingMutations: Bool,
    isSelectionMode: Bool,
    isShowingPIN: Bool,
    isLoadInFlight: Bool
) -> Bool {
    hasPendingMutations || isSelectionMode || isShowingPIN || isLoadInFlight
}

/// In-flight local cards must not be replaced by a stale server snapshot.
func shouldKeepLocalPendingEntry(studentId: UUID, pendingIds: Set<UUID>) -> Bool {
    pendingIds.contains(studentId)
}

enum KioskRosterPresentation: Equatable {
    case fullScreenLoading
    case loadFailed
    case noClasses
    case roster
}

func kioskRosterPresentation(
    isLoadInFlight: Bool,
    hasEntries: Bool,
    hasLoadedSuccessfully: Bool,
    loadFailed: Bool
) -> KioskRosterPresentation {
    if shouldShowFullScreenLoader(
        isLoadInFlight: isLoadInFlight,
        hasEntries: hasEntries,
        hasLoadedSuccessfully: hasLoadedSuccessfully
    ) {
        return .fullScreenLoading
    }
    if !hasEntries && loadFailed {
        return .loadFailed
    }
    if !hasEntries {
        return .noClasses
    }
    return .roster
}

func mergeKioskEntriesPreservingPending(
    local: [KioskEntry],
    remote: [KioskEntry],
    pendingIds: Set<UUID>,
    savedAttendance: Set<UUID> = [],
    savedDismissals: Set<UUID> = []
) -> [KioskEntry] {
    guard !pendingIds.isEmpty || !savedAttendance.isEmpty || !savedDismissals.isEmpty else { return remote }

    var localById: [UUID: KioskEntry] = [:]
    for entry in local where pendingIds.contains(entry.studentId)
        || savedAttendance.contains(entry.studentId) || savedDismissals.contains(entry.studentId) {
        localById[entry.studentId] = entry
    }

    var merged = remote
    for index in merged.indices {
        let id = merged[index].studentId
        guard let previous = localById.removeValue(forKey: id),
              previous.sharesSession(with: merged[index]) else { continue }
        // Keep new enrolments, start times, names and photos even on a card we just changed.
        let pending = shouldKeepLocalPendingEntry(studentId: id, pendingIds: pendingIds)
        merged[index].reconcile(
            previous, attendance: pending || savedAttendance.contains(id),
            dismissals: pending || savedDismissals.contains(id))
    }
    if !localById.isEmpty {
        merged += local.filter { pendingIds.contains($0.studentId) && localById[$0.studentId] != nil }
    }
    return merged
}

private extension KioskEntry {
    func sharesSession(with other: KioskEntry) -> Bool {
        sessions.contains { session in other.sessions.contains { $0.id == session.id } }
    }

    func hasSameObservations(as other: KioskEntry) -> Bool {
        ownerUserId == other.ownerUserId && sessions.count == other.sessions.count && sessions.allSatisfy { slot in
            other.sessions.contains {
                $0.id == slot.id && $0.endedAt == slot.endedAt && $0.mark == slot.mark && $0.dismissedAt == slot.dismissedAt
            }
        }
    }

    // A refresh can add or remove a session while a save is in flight.
    mutating func reconcile(_ saved: KioskEntry, attendance: Bool, dismissals: Bool) {
        for index in sessions.indices {
            guard let source = saved.sessions.first(where: { $0.id == sessions[index].id }) else { continue }
            if attendance { sessions[index].mark = source.mark }
            if dismissals { sessions[index].dismissedAt = source.dismissedAt }
        }
        updateSummary()
    }
}

struct KioskDismissalPlan {
    let eligible: [KioskEntry]
    let skipped: Int

    init(selected: [UUID: KioskEntry], entries: [KioskEntry]) {
        eligible = entries.compactMap { current in
            guard let card = selected[current.studentId], card.isAttending, !card.isDismissed,
                  card.hasSameObservations(as: current) else { return nil }
            return card
        }
        skipped = selected.count - eligible.count
    }
}

extension KioskEntry {
    @MainActor
    func recordDismissals(using record: (UUID, UUID) async throws -> Dismissal) async throws -> [UUID: Date] {
        guard isAttending, !isDismissed else { return [:] }
        var dates: [UUID: Date] = [:]
        for session in sessions where session.status == .present || session.status == .late {
            guard dates[session.id] == nil else { continue }
            let row = try await record(session.id, studentId)
            dates[session.id] = row.dismissedAt ?? Date()
        }
        return dates
    }
}

func kioskSessionIds(_ entries: [KioskEntry]) -> Set<UUID> {
    Set(entries.lazy.flatMap { $0.sessions.lazy.map(\.id) })
}

private extension KioskEntry {
    mutating func applyDismissals(_ times: [UUID: Date]) {
        for index in sessions.indices { sessions[index].dismissedAt = times[sessions[index].id] }
    }
}

@MainActor @Observable
final class KioskRoster {
    struct Scope: Equatable {
        let owner: UUID
        let day: Date

        init(owner: UUID, date: Date) {
            self.owner = owner
            day = AttendanceService.singaporeCalendar.startOfDay(for: date)
        }
    }

    enum Change {
        case attendance([KioskSession])
        case dismissal([UUID: Date])
    }

    private(set) var scope: Scope?
    private(set) var entries: [KioskEntry] = []
    private(set) var isLoading = true
    private(set) var hasLoadedSuccessfully = false
    private(set) var loadFailed = false
    private(set) var pendingIds: Set<UUID> = []
    private var activeLoad: UUID?
    private var savedAttendance: Set<UUID> = []
    private var savedDismissals: Set<UUID> = []

    func load(
        currentScope: () -> Scope?,
        fetchEntries: () async throws -> [KioskEntry]
    ) async throws -> (classCount: Int, entryCount: Int)? {
        let start = currentScope()
        if scope != start {
            scope = start
            entries = []
            pendingIds = []
            hasLoadedSuccessfully = false
        }
        let request = UUID()
        activeLoad = request
        isLoading = true
        // A save can both start and finish during a refresh.
        // Only a read begun after that save may replace its result.
        savedAttendance = []
        savedDismissals = []
        defer {
            if activeLoad == request {
                activeLoad = nil
                isLoading = false
            }
        }
        do {
            guard start != nil else { throw CancellationError() }
            let remote = try await fetchEntries()
            guard activeLoad == request, currentScope() == start else { return nil }
            entries = mergeKioskEntriesPreservingPending(
                local: entries, remote: remote, pendingIds: pendingIds,
                savedAttendance: savedAttendance, savedDismissals: savedDismissals)
            hasLoadedSuccessfully = true
            loadFailed = false
            return (kioskSessionIds(remote).count, remote.count)
        } catch {
            guard activeLoad == request, currentScope() == start else { return nil }
            loadFailed = entries.isEmpty
            throw error
        }
    }

    @discardableResult
    func save(
        _ card: KioskEntry,
        currentScope: () -> Scope?,
        perform: (KioskEntry) async throws -> Change?
    ) async throws -> Bool {
        let id = card.studentId
        guard let start = scope, currentScope() == start, card.ownerUserId == start.owner,
              pendingIds.insert(id).inserted else { return false }
        defer { if scope == start { pendingIds.remove(id) } }
        // Never substitute a newer revision for the card the operator acted on.
        guard let target = entries.first(where: { $0.studentId == id }),
              card.hasSameObservations(as: target) else { throw KioskAttendanceError.staleCard }
        guard let change = try await perform(card),
              scope == start, currentScope() == start,
              let index = entries.firstIndex(where: { $0.studentId == id }),
              card.sharesSession(with: entries[index]) else { return false }
        var saved = card
        switch change {
        case .attendance(let sessions):
            saved.sessions = sessions
            entries[index].reconcile(saved, attendance: true, dismissals: false)
            if isLoading { savedAttendance.insert(id) }
        case .dismissal(let times):
            saved.applyDismissals(times)
            entries[index].reconcile(saved, attendance: false, dismissals: true)
            if isLoading { savedDismissals.insert(id) }
        }
        return true
    }

    func dismiss(
        _ plan: KioskDismissalPlan,
        currentScope: @escaping @MainActor () -> Scope?,
        record: @escaping @MainActor (UUID, UUID) async throws -> Dismissal
    ) async -> Set<UUID> {
        let start = scope
        return await saveBulk(plan.eligible, currentScope: currentScope) { target in
            let times = try await target.recordDismissals { session, student in
                guard currentScope() == start else { throw CancellationError() }
                return try await record(session, student)
            }
            return times.isEmpty ? nil : .dismissal(times)
        }
    }

    func saveBulk(
        _ cards: [KioskEntry],
        currentScope: @escaping @MainActor () -> Scope?,
        perform: @escaping @MainActor (KioskEntry) async throws -> Change?
    ) async -> Set<UUID> {
        let start = scope
        return await withTaskGroup(of: UUID?.self) { group in
            for card in cards {
                group.addTask { @MainActor in
                    guard let start, currentScope() == start else { return card.studentId }
                    let saved = try? await self.save(card, currentScope: currentScope, perform: perform)
                    return saved == true ? nil : card.studentId
                }
            }
            var failed: Set<UUID> = []
            for await id in group {
                if let id { failed.insert(id) }
            }
            return failed
        }
    }
}

func shouldPresentKioskErrorAlert(isAdminMode: Bool) -> Bool {
    isAdminMode
}

func shouldShowKioskSearchBar(isAdminMode: Bool, isSelectionMode: Bool) -> Bool {
    isAdminMode && !isSelectionMode
}

let kioskOfflineBannerText = "No internet — use the paper sheet. Taps will not save."
let kioskUndoRequiredNotice = "Undo dismissal before clearing attendance or marking a student absent."
let kioskStudentFacingActionFailureNotice = "Sign-in didn't save — use the paper sheet."
let kioskStudentFacingRefreshFailureNotice = "Couldn't refresh — use the paper sheet if needed."
