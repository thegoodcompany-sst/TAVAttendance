import AppIntents
import XCTest
import CryptoKit
import Supabase
@testable import TAVAttendance

private extension XCTestCase {
    func queueDefaults() throws -> UserDefaults {
        let suite = "AttendanceLogicTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        addTeardownBlock {
            UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite)
        }
        return defaults
    }

    @MainActor
    func queueStore() throws -> PendingAttendanceStore {
        PendingAttendanceStore(testDefaults: try queueDefaults(), encryptionKey: SymmetricKey(size: .bits256))
    }
}

final class AttendanceLogicTests: XCTestCase {

    private actor ReplayGate {
        private var continuation: CheckedContinuation<Void, Never>?

        func pause(entered: XCTestExpectation) async {
            await withCheckedContinuation { continuation in
                self.continuation = continuation
                entered.fulfill()
            }
        }

        func resume() {
            continuation?.resume()
            continuation = nil
        }
    }

    @MainActor
    func testReplayTransportRetainsSnapshotAfterAccountSwitch() async throws {
        let ownerA = UUID()
        var session = AttendanceReplaySession(ownerUserId: ownerA, accessToken: "synthetic-A")
        let records = [replayRecord(owner: ownerA)]
        let gate = ReplayGate()
        let entered = expectation(description: "Paused before transmission")
        let client = try session.client(records: records, url: URL(string: "https://example.invalid")!, anonKey: "synthetic") { request in
            await gate.pause(entered: entered)
            // Inspect the actual RPC request after the shared session has switched.
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer synthetic-A")
            XCTAssertEqual(request.url?.path, "/rest/v1/rpc/sync_attendance")
            return (Data("{\"synced\":1}".utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }
        let replay = Task {
            let result: [String: Int] = try await client.rpc("sync_attendance", params: ["records": records]).execute().value
            return result
        }
        await fulfillment(of: [entered], timeout: 2)
        session = AttendanceReplaySession(ownerUserId: UUID(), accessToken: "synthetic-B")
        XCTAssertThrowsError(try session.client(records: records, url: URL(string: "https://example.invalid")!, anonKey: "synthetic") { _ in
            XCTFail("Foreign queue reached transport")
            throw CancellationError()
        })
        await gate.resume()
        let result = try await replay.value
        XCTAssertEqual(result["synced"], 1)
    }

    @MainActor
    func testQueueClearAndOwnerSwitchCancelCapturedDrain() async throws {
        // Exercise both explicit logout (clear) and an auth event switching owners.
        for logout in [true, false] {
            let store = try queueStore()
            let ownerA = UUID()
            store.activateOwner(ownerA)
            let gate = ReplayGate()
            let entered = expectation(description: "First batch in flight")
            var attempts = 0
            var acknowledged = false
            let replay = Task {
                try await store.replayTasks.run {
                    try await OfflineAttendanceSync.run(Array(0..<501), send: { _ in
                        attempts += 1
                        await gate.pause(entered: entered)
                        // Model a transport that returns even after cancellation.
                        try Task.checkCancellation()
                        acknowledged = true
                    }, quarantine: { _ in XCTFail("Cancelled marks quarantined") })
                }
            }
            await fulfillment(of: [entered], timeout: 2)
            if logout { store.clear() } else { store.activateOwner(UUID()) }
            await gate.resume()
            do {
                try await replay.value
                XCTFail("Old drain survived account transition")
            } catch {
                XCTAssertTrue(error is CancellationError)
            }
            XCTAssertEqual(attempts, 1)
            XCTAssertFalse(acknowledged)
            // Cancellation of an old drain must not poison the next account's task.
            var newReplayRan = false
            try await store.replayTasks.run { newReplayRan = true }
            XCTAssertTrue(newReplayRan)
            store.clear()
        }
    }

    private func replayRecord(owner: UUID) -> PendingAttendanceRecord {
        PendingAttendanceRecord(ownerUserId: owner, sessionId: UUID(), studentId: UUID(),
            status: .present, notes: nil, absenceInformed: nil, clientMutationId: UUID().uuidString,
            markedAt: Date(), isSynced: false)
    }

    private enum SyncFailure: Error, Equatable { case permanent, transport }

    @MainActor
    func testOfflineSyncChunks501RecordsAndAcknowledgesEachChunk() async throws {
        var sizes: [Int] = []
        var acknowledged: [Int] = []
        try await OfflineAttendanceSync.run(Array(0..<501), send: { batch in
            if batch.count > 500 { throw SyncFailure.permanent }
            sizes.append(batch.count)
            acknowledged += batch
        }, quarantine: { _ in XCTFail("Valid record quarantined") })
        XCTAssertEqual(sizes, [500, 1])
        XCTAssertEqual(acknowledged, Array(0..<501))
    }

    @MainActor
    func testOfflineSyncIsolatesPermanentRejectionAndContinues() async throws {
        var acknowledged: [Int] = []
        var rejected: [Int] = []
        try await OfflineAttendanceSync.run(Array(0..<501), isPermanent: {
            ($0 as? SyncFailure) == .permanent
        }, send: { batch in
            if batch.contains(7) { throw SyncFailure.permanent }
            acknowledged += batch
        }, quarantine: { rejected.append($0) })
        XCTAssertEqual(rejected, [7])
        XCTAssertEqual(acknowledged, Array(0..<501).filter { $0 != 7 })
    }

    @MainActor
    func testOfflineSyncTransportFailureKeepsUnacknowledgedRecords() async {
        var acknowledged: [Int] = []
        var attempts = 0
        do {
            try await OfflineAttendanceSync.run(Array(0..<1001), isPermanent: { _ in false }, send: { batch in
                attempts += 1
                if attempts == 2 { throw SyncFailure.transport }
                acknowledged += batch
            }, quarantine: { _ in XCTFail("Transport failure quarantined") })
            XCTFail("Expected transport failure")
        } catch {
            XCTAssertEqual(error as? SyncFailure, .transport)
        }
        XCTAssertEqual(attempts, 2)
        XCTAssertEqual(acknowledged, Array(0..<500))
    }

    private let calendar = Calendar(identifier: .gregorian)

    @MainActor
    func testKioskPINBlocksAppIntentsUntilCurrentLaunchUnlock() {
        XCTAssertFalse(KioskSecurityState.allowsAppIntents(
            hasConfiguredPIN: true, isAdminUnlocked: false))
        XCTAssertTrue(KioskSecurityState.allowsAppIntents(
            hasConfiguredPIN: true, isAdminUnlocked: true))
        XCTAssertTrue(KioskSecurityState.allowsAppIntents(
            hasConfiguredPIN: false, isAdminUnlocked: false))
        XCTAssertFalse(KioskSecurityState.allowsSensitiveEntityQueries(isAdminUnlocked: false))
        XCTAssertTrue(KioskSecurityState.allowsSensitiveEntityQueries(isAdminUnlocked: true))
    }

    func testLockedKioskOnlyAuthorizesStudentSignIn() {
        XCTAssertTrue(GlobalKioskView.isActionAuthorized(.signIn, isAdminMode: false))
        XCTAssertFalse(GlobalKioskView.isActionAuthorized(.markLate, isAdminMode: false))
        XCTAssertFalse(GlobalKioskView.isActionAuthorized(.markPresent, isAdminMode: false))
        XCTAssertFalse(GlobalKioskView.isActionAuthorized(.markAbsent(informed: false), isAdminMode: false))
        XCTAssertFalse(GlobalKioskView.isActionAuthorized(.clearAttendance, isAdminMode: false))
        XCTAssertFalse(GlobalKioskView.isActionAuthorized(.markDismissed, isAdminMode: false))
        XCTAssertFalse(GlobalKioskView.isActionAuthorized(.undoDismissal, isAdminMode: false))
        XCTAssertFalse(GlobalKioskView.isActionAuthorized(.addLateReason("traffic"), isAdminMode: false))
        XCTAssertTrue(GlobalKioskView.isActionAuthorized(.markAbsent(informed: true), isAdminMode: true))
    }

    func testMalformedStoredPINRequiresAuthenticatedReset() {
        XCTAssertEqual(storedKioskPINDisposition(""), .none)
        XCTAssertEqual(storedKioskPINDisposition("1234"), .legacyPlaintext)
        XCTAssertEqual(storedKioskPINDisposition("v1:" + String(repeating: "a", count: 64)), .currentHash)
        XCTAssertEqual(storedKioskPINDisposition("v1:not-a-hash"), .requiresAuthenticatedReset)
        XCTAssertEqual(storedKioskPINDisposition("corrupt"), .requiresAuthenticatedReset)
    }

    func testConfiguredKioskStartsLocked() {
        XCTAssertTrue(shouldLockKioskOnStart(storedPIN: "v1:" + String(repeating: "a", count: 64)))
        XCTAssertTrue(shouldLockKioskOnStart(storedPIN: "1234"))
        XCTAssertFalse(shouldLockKioskOnStart(storedPIN: ""))
    }

    func testAdminAuthorizationPermitsOverridesAndDismissals() {
        let adminActions: [GlobalKioskView.KioskAction] = [
            .markLate, .markPresent, .markAbsent(informed: false), .clearAttendance,
            .markDismissed, .undoDismissal, .addLateReason("traffic"),
        ]
        for action in adminActions {
            XCTAssertTrue(isKioskActionAuthorized(action, isAdminMode: true), "\(action)")
            XCTAssertFalse(isKioskActionAuthorized(action, isAdminMode: false), "\(action)")
        }
        XCTAssertTrue(isKioskActionAuthorized(.signIn, isAdminMode: false))
        XCTAssertTrue(isKioskActionAuthorized(.signIn, isAdminMode: true))
    }

    func testActiveLockoutRejectsCorrectPINWithoutChangingState() {
        let state = KioskPINLockoutState(failedAttempts: 0, lockoutUntil: 40_000)
        let (next, result) = evaluateKioskPINAttempt(pinMatches: true, state: state, now: 10_000)
        XCTAssertTrue(isKioskUnlockBlocked(lockoutUntil: state.lockoutUntil, now: 10_000))
        XCTAssertEqual(next, state)
        XCTAssertEqual(result, .lockedOut(until: 40_000))
    }

    func testFiveFailuresEnterEscalatingLockoutWindows() {
        var state = KioskPINLockoutState()
        var result: KioskPINAttemptResult = .unlocked
        let now: TimeInterval = 10_000
        for _ in 0..<5 {
            (state, result) = evaluateKioskPINAttempt(pinMatches: false, state: state, now: now)
        }
        XCTAssertEqual(state.failedAttempts, 5)
        XCTAssertEqual(state.lockoutUntil, now + 30)
        XCTAssertEqual(result, .lockedOut(until: now + 30))

        // After the window expires, another wrong entry escalates (6 failures → 60s).
        let afterFirstWindow = state.lockoutUntil
        (state, result) = evaluateKioskPINAttempt(
            pinMatches: false,
            state: state,
            now: afterFirstWindow
        )
        XCTAssertEqual(state.failedAttempts, 6)
        XCTAssertEqual(result, .lockedOut(until: afterFirstWindow + 60))
        XCTAssertEqual(state.lockoutUntil, afterFirstWindow + 60)
    }

    func testSuccessfulAuthenticationResetsLockoutState() {
        let state = KioskPINLockoutState(failedAttempts: 4, lockoutUntil: 0)
        let (next, result) = evaluateKioskPINAttempt(pinMatches: true, state: state, now: 10_000)
        XCTAssertEqual(next, KioskPINLockoutState())
        XCTAssertEqual(result, .unlocked)
    }

    func testIncorrectPINReportsRemainingAttempts() {
        let (state, result) = evaluateKioskPINAttempt(
            pinMatches: false,
            state: KioskPINLockoutState(),
            now: 10_000
        )
        XCTAssertEqual(state.failedAttempts, 1)
        XCTAssertEqual(result, .incorrect(attemptsRemaining: 4))
    }

    @MainActor
    func testBackgroundingRevokesProcessLocalAdminAuthorization() {
        let security = KioskSecurityState.shared
        security.isAdminUnlocked = true
        let original = security.unlockID
        let defaults = DemoMode.kioskDefaults
        let pin = defaults.string(forKey: "kioskPIN")
        let locked = defaults.object(forKey: "kioskLocked")
        defaults.set("v1:" + String(repeating: "b", count: 64), forKey: "kioskPIN")
        defer {
            security.revoke()
            defaults.set(pin, forKey: "kioskPIN")
            defaults.set(locked, forKey: "kioskLocked")
        }
        security.relockIfConfigured()
        XCTAssertFalse(security.isAdminUnlocked)
        XCTAssertNotEqual(security.unlockID, original)
        XCTAssertTrue(defaults.bool(forKey: "kioskLocked"))
    }

    func testConstantTimeHexEquality() {
        XCTAssertTrue(constantTimeEqualHex("v1:abcd", "v1:abcd"))
        XCTAssertFalse(constantTimeEqualHex("v1:abcd", "v1:abce"))
        XCTAssertFalse(constantTimeEqualHex("v1:ab", "v1:abcd"))
    }

    func testLockoutDurationEscalatesAndCaps() {
        XCTAssertEqual(kioskLockoutDuration(forFailures: 5), 30)
        XCTAssertEqual(kioskLockoutDuration(forFailures: 6), 60)
        XCTAssertEqual(kioskLockoutDuration(forFailures: 7), 120)
        XCTAssertEqual(kioskLockoutDuration(forFailures: 100), 3600)
    }

    func testAttendanceAppIntentsRequireLocalDeviceAuthentication() {
        let protectedPolicies: [IntentAuthenticationPolicy] = [
            SignInStudentIntent.authenticationPolicy,
            MarkAttendanceIntent.authenticationPolicy,
            CheckStudentStatusIntent.authenticationPolicy,
            TodayAttendanceSummaryIntent.authenticationPolicy,
            StudentAttendanceRateIntent.authenticationPolicy,
            ClassPunctualityIntent.authenticationPolicy,
        ]
        XCTAssertTrue(protectedPolicies.allSatisfy { $0 == .requiresLocalDeviceAuthentication })
        XCTAssertEqual(OpenKioskIntent.authenticationPolicy, .alwaysAllowed)
    }

    func testPrivacyShieldCoversEveryNonActiveScenePhase() {
        XCTAssertFalse(shouldShowPrivacyShield(for: .active))
        XCTAssertTrue(shouldShowPrivacyShield(for: .inactive))
        XCTAssertTrue(shouldShowPrivacyShield(for: .background))
    }

    func testCSVCellsNeutralizeSpreadsheetFormulas() {
        XCTAssertEqual(escapedCSVCell("=2+3"), "'=2+3")
        XCTAssertEqual(escapedCSVCell("+1+1"), "'+1+1")
        XCTAssertEqual(escapedCSVCell("-2+3"), "'-2+3")
        XCTAssertEqual(escapedCSVCell("@SUM(A1:A2)"), "'@SUM(A1:A2)")
        XCTAssertEqual(escapedCSVCell("\t=1+1"), "'\t=1+1")
        XCTAssertEqual(escapedCSVCell("\r=1+1"), "\"'\r=1+1\"")
        XCTAssertEqual(escapedCSVCell("\n=1+1"), "\"'\n=1+1\"")
    }

    func testCSVCellsStillApplyRFC4180Escaping() {
        XCTAssertEqual(escapedCSVCell("Doe, Jane"), "\"Doe, Jane\"")
        XCTAssertEqual(escapedCSVCell("Jane \"JJ\" Doe"), "\"Jane \"\"JJ\"\" Doe\"")
        XCTAssertEqual(escapedCSVCell("ordinary text"), "ordinary text")
    }

    private func at(_ hour: Int, _ minute: Int) -> Date {
        var c = DateComponents()
        c.year = 2026; c.month = 7; c.day = 10
        c.hour = hour; c.minute = minute; c.second = 0
        return calendar.date(from: c)!
    }

    // MARK: signInStatus

    func testScheduleTimeParsesBothFormats() {
        let now = at(20, 30)
        XCTAssertEqual(AttendanceService.signInStatus(scheduleTime: "20:00:00", startedAt: nil, now: now, calendar: calendar), .late)
        XCTAssertEqual(AttendanceService.signInStatus(scheduleTime: "20:00", startedAt: nil, now: now, calendar: calendar), .late)
    }

    func testTimeInFutureIsPresent() {
        let now = at(19, 30)
        XCTAssertEqual(AttendanceService.signInStatus(scheduleTime: "20:00:00", startedAt: nil, now: now, calendar: calendar), .present)
        XCTAssertEqual(AttendanceService.signInStatus(scheduleTime: "20:00", startedAt: nil, now: now, calendar: calendar), .present)
    }

    func testStartedAtInPastForcesLateRegardlessOfSchedule() {
        let now = at(19, 30)
        let started = at(19, 0)
        XCTAssertEqual(AttendanceService.signInStatus(scheduleTime: "23:00:00", startedAt: started, now: now, calendar: calendar), .late)
    }

    func testStartedAtInFutureDoesNotForceLate() {
        let now = at(19, 30)
        let started = at(20, 0)
        XCTAssertEqual(AttendanceService.signInStatus(scheduleTime: nil, startedAt: started, now: now, calendar: calendar), .present)
    }

    func testNilScheduleAndNilStartedIsPresent() {
        XCTAssertEqual(AttendanceService.signInStatus(scheduleTime: nil, startedAt: nil, now: at(20, 0), calendar: calendar), .present)
    }

    func testMalformedScheduleFallsThroughToPresent() {
        let now = at(20, 30)
        XCTAssertEqual(AttendanceService.signInStatus(scheduleTime: "garbage", startedAt: nil, now: now, calendar: calendar), .present)
        XCTAssertEqual(AttendanceService.signInStatus(scheduleTime: "20", startedAt: nil, now: now, calendar: calendar), .present)
    }

    func testSingaporeMondayMorningIsMondayAndNotLateAgainstEveningSchedule() {
        var singapore = Calendar(identifier: .gregorian)
        singapore.timeZone = TimeZone(identifier: "Asia/Singapore")!
        // Monday 07:00 SGT = Sunday 23:00 UTC. Device TZ must not win.
        let mondayMorning = singapore.date(from: DateComponents(
            year: 2026, month: 8, day: 24, hour: 7, minute: 0, second: 0))!
        let mondayEvening = singapore.date(from: DateComponents(
            year: 2026, month: 8, day: 24, hour: 19, minute: 30, second: 0))!

        XCTAssertEqual(AttendanceService.weekdayName(for: mondayMorning), "Monday")
        XCTAssertEqual(
            AttendanceService.signInStatus(scheduleTime: "19:00:00", startedAt: nil, now: mondayMorning),
            .present
        )
        XCTAssertEqual(
            AttendanceService.signInStatus(scheduleTime: "19:00", startedAt: nil, now: mondayEvening),
            .late
        )
        XCTAssertEqual(
            AttendanceService.ymdFormatter.string(from: mondayMorning),
            "2026-08-24"
        )
    }

    func testPunctualityIncludesThirtySingaporeDatesAcrossMidnight() throws {
        let midnight = try XCTUnwrap(ISO8601DateFormatter().date(from: "2025-12-31T16:00:00Z"))
        XCTAssertEqual(AttendanceService.punctualityDates(through: midnight.addingTimeInterval(-1)),
                       "2025-12-02"..."2025-12-31")
        XCTAssertEqual(AttendanceService.punctualityDates(through: midnight),
                       "2025-12-03"..."2026-01-01")
    }

    // MARK: worstStatus

    func testWorstStatusRanking() {
        XCTAssertEqual(AttendanceService.worstStatus(.late, .present), .late)
        XCTAssertEqual(AttendanceService.worstStatus(.present, .absent), .present)
    }

    func testWorstStatusNilHandling() {
        XCTAssertEqual(AttendanceService.worstStatus(nil, .absent), .absent)
        XCTAssertEqual(AttendanceService.worstStatus(.late, nil), .late)
        XCTAssertNil(AttendanceService.worstStatus(nil, nil))
    }

    func testWorstStatusEqual() {
        XCTAssertEqual(AttendanceService.worstStatus(.present, .present), .present)
    }

    // MARK: classMeetsToday

    private func makeClass(recurrenceRule: String? = nil, scheduleDay: String? = nil) -> TAVClass {
        TAVClass(id: UUID(), name: "Test", subject: nil, level: nil,
                 scheduleDay: scheduleDay, scheduleTime: nil, durationMinutes: 60,
                 isActive: true, recurrenceRule: recurrenceRule,
                 recurrenceEndDate: nil, isStudySpace: nil,
                 canManageSessions: nil, canOperateTodaySession: nil)
    }

    func testBydayRuleMatchesWeekday() {
        let cls = makeClass(recurrenceRule: "FREQ=WEEKLY;BYDAY=MO,TH")
        XCTAssertTrue(AttendanceService.classMeetsToday(cls, weekday: "Monday"))
        XCTAssertTrue(AttendanceService.classMeetsToday(cls, weekday: "Thursday"))
        XCTAssertFalse(AttendanceService.classMeetsToday(cls, weekday: "Saturday"))
    }

    func testBydayRuleWinsOverScheduleDay() {
        let cls = makeClass(recurrenceRule: "FREQ=WEEKLY;BYDAY=MO", scheduleDay: "Saturday")
        XCTAssertFalse(AttendanceService.classMeetsToday(cls, weekday: "Saturday"))
        XCTAssertTrue(AttendanceService.classMeetsToday(cls, weekday: "Monday"))
    }

    func testScheduleDayMatchIsCaseInsensitive() {
        let cls = makeClass(scheduleDay: "thursday")
        XCTAssertTrue(AttendanceService.classMeetsToday(cls, weekday: "Thursday"))
        XCTAssertFalse(AttendanceService.classMeetsToday(cls, weekday: "Monday"))
    }

    func testAdHocClassAlwaysMeets() {
        let cls = makeClass()
        XCTAssertTrue(AttendanceService.classMeetsToday(cls, weekday: "Saturday"))
        XCTAssertTrue(AttendanceService.classMeetsToday(cls, weekday: "Sunday"))
    }

    // MARK: subject normalization (student results / class form)

    func testSubjectNormalization() {
        XCTAssertEqual(ResultSlipSubject(normalizing: "Math"), .math)
        XCTAssertEqual(ResultSlipSubject(normalizing: "Mathematics "), .math)
        XCTAssertEqual(ResultSlipSubject(normalizing: "english"), .english)
        XCTAssertEqual(ResultSlipSubject(normalizing: "English "), .english)
        XCTAssertNil(ResultSlipSubject(normalizing: "Science"))
        XCTAssertNil(ResultSlipSubject(normalizing: nil))
        XCTAssertNil(ResultSlipSubject(normalizing: ""))
    }

    // MARK: primary/secondary grade-band inference

    private func student(year: String?) -> Student {
        Student(id: UUID(), fullName: "Test", school: nil, yearOfStudy: year,
                isActive: true, avatarUrl: nil)
    }

    func testPrimaryLevelInference() {
        XCTAssertEqual(student(year: "P5").isPrimaryLevel, true)
        XCTAssertEqual(student(year: "Primary 4").isPrimaryLevel, true)
        XCTAssertEqual(student(year: "Sec 2").isPrimaryLevel, false)
        XCTAssertEqual(student(year: "sec 2 but he doesn’t study").isPrimaryLevel, false)
        XCTAssertNil(student(year: "3").isPrimaryLevel)
        XCTAssertNil(student(year: nil).isPrimaryLevel)
    }

    // MARK: QR payload → student UUID

    func testQRPayloadParsing() {
        let id = UUID()
        XCTAssertEqual(AttendanceService.studentId(fromQRPayload: id.uuidString), id)
        XCTAssertEqual(AttendanceService.studentId(fromQRPayload: " \(id.uuidString.lowercased())\n"), id)
        XCTAssertNil(AttendanceService.studentId(fromQRPayload: ""))
        XCTAssertNil(AttendanceService.studentId(fromQRPayload: "not-a-uuid"))
        XCTAssertNil(AttendanceService.studentId(fromQRPayload: "https://example.com/\(id.uuidString)"))
    }

    // MARK: safely-home filter (migration 030, flag: push_notifications)

    private func dismissal(studentId: UUID = UUID(), sessionId: UUID = UUID(), dismissedAt: Date?, safelyHomeAt: Date?) -> Dismissal {
        Dismissal(id: UUID(), sessionId: sessionId, studentId: studentId,
                  dismissedAt: dismissedAt, dismissedBy: nil, safelyHomeAt: safelyHomeAt)
    }

    func testAwaitingSafelyHome() {
        let confirmed = dismissal(dismissedAt: at(9, 0), safelyHomeAt: at(9, 30))
        let awaiting = dismissal(dismissedAt: at(9, 0), safelyHomeAt: nil)
        let noTimestamp = dismissal(dismissedAt: nil, safelyHomeAt: nil)
        let result = AttendanceService.awaitingSafelyHome([confirmed, awaiting, noTimestamp])
        XCTAssertEqual(result.map(\.id), [awaiting.id])
    }

    func testPushNotificationsDisabledHidesDismissals() {
        let awaiting = dismissal(dismissedAt: at(9, 0), safelyHomeAt: nil)
        XCTAssertTrue(ParentDismissalVisibility.visible(
            pushNotificationsEnabled: false,
            dismissals: [awaiting]
        ).isEmpty)
    }

    @MainActor
    func testChildrenReadyBeforeDismissalFailureAndEmptyRetry() async {
        let children = ParentDashboardRows<String>()
        let dismissals = ParentDashboardRows<String>()
        let gate = ReplayGate()
        let entered = expectation(description: "Waiting for dismissals")
        let pending = Task {
            await dismissals.load(isCurrent: { true }) {
                await gate.pause(entered: entered)
                throw URLError(.notConnectedToInternet)
            }
        }
        await fulfillment(of: [entered], timeout: 2)
        await children.load(isCurrent: { true }) { ["child"] }
        XCTAssertEqual(children.rows, ["child"])
        XCTAssertNil(dismissals.rows)
        await gate.resume()
        await pending.value
        XCTAssertTrue(dismissals.failed)
        XCTAssertNil(dismissals.rows)
        await dismissals.load(isCurrent: { true }) { [] }
        XCTAssertFalse(dismissals.failed)
        XCTAssertEqual(dismissals.rows, [])
        XCTAssertEqual(children.rows, ["child"])
    }

    @MainActor
    func testCancelledDisabledOrSupersededParentResultsAreDiscarded() async {
        let request = ParentDashboardRows<String>()
        var active = true
        await request.load(isCurrent: { active }) {
            active = false
            return ["previous account"]
        }
        await request.load(isCurrent: { active }) {
            XCTFail("Disabled request started")
            return []
        }
        XCTAssertNil(request.rows)
        await Task {
            await request.load(isCurrent: { true }) {
                withUnsafeCurrentTask { $0?.cancel() }
                return ["cancelled"]
            }
        }.value
        XCTAssertNil(request.rows)
        await request.load(isCurrent: { true }) {
            await request.load(isCurrent: { true }) { ["new"] }
            throw URLError(.timedOut)
        }
        XCTAssertEqual(request.rows, ["new"])
        XCTAssertFalse(request.failed)
    }

    func testSlowRefreshCannotRestoreConfirmedDismissal() {
        let first = dismissal(dismissedAt: at(9, 0), safelyHomeAt: nil)
        let other = dismissal(dismissedAt: at(9, 0), safelyHomeAt: nil)
        let pending = ParentDismissalVisibility.visible(
            pushNotificationsEnabled: true, dismissals: [first, other], confirmed: [first.id]
        )
        XCTAssertEqual(pending.map(\.id), [other.id])
    }

    // MARK: offline queue account binding

    private func pendingRecord(
        ownerUserId: UUID,
        mutationId: String = "pending",
        status: AttendanceStatus? = .present,
        observedMarkedAt: Date? = nil,
        didObserveRow: Bool = false
    ) -> PendingAttendanceRecord {
        PendingAttendanceRecord(
            ownerUserId: ownerUserId,
            sessionId: UUID(),
            studentId: UUID(),
            status: status,
            notes: nil,
            absenceInformed: nil,
            clientMutationId: mutationId,
            markedAt: Date(timeIntervalSince1970: 1_700_000_000),
            isSynced: false,
            observedMarkedAt: observedMarkedAt,
            didObserveRow: didObserveRow
        )
    }

    func testRosterPendingMarksSeparateSessionRowsFromAccountWideWarnings() {
        let owner = UUID()
        var other = pendingRecord(ownerUserId: owner, status: .late)
        other.isQuarantined = true
        let entry = RosterEntry(
            studentId: other.studentId, fullName: "Test", status: .present,
            markedAt: Date(), absenceInformed: nil, avatarUrl: nil)
        let session = UUID()
        let previous = RosterPendingMarks(sessionId: session, ownerPending: [other])
        XCTAssertTrue(previous.hasPending)
        XCTAssertTrue(previous.needsReconciliation)
        XCTAssertTrue(previous.byStudent.isEmpty)
        XCTAssertEqual(previous.status(for: entry, local: nil, cleared: false), .present)

        let clear = PendingAttendanceRecord(
            ownerUserId: owner, sessionId: session, studentId: entry.studentId, status: nil,
            notes: nil, absenceInformed: nil, clientMutationId: "clear", markedAt: Date(), isSynced: false)
        let cleared = RosterPendingMarks(sessionId: session, ownerPending: [other, clear])
        XCTAssertNotNil(cleared.byStudent[entry.studentId])
        XCTAssertNil(cleared.status(for: entry, local: nil, cleared: false))
        XCTAssertEqual(cleared.status(for: entry, local: .late, cleared: false), .late)

        var absent = clear
        absent.applyCorrection(status: .absent, notes: nil, absenceInformed: false)
        let marked = RosterPendingMarks(sessionId: session, ownerPending: [absent])
        XCTAssertFalse(marked.needsReconciliation)
        XCTAssertEqual(marked.status(for: entry, local: nil, cleared: false), .absent)
        XCTAssertEqual(marked.byStudent[entry.studentId]?.absenceInformed, false)
        XCTAssertNil(marked.status(for: entry, local: nil, cleared: true))
    }

    func testQuarantineSurvivesReloadAndCorrectionRequeuesWithNewIdentity() throws {
        let owner = UUID()
        var rejected = pendingRecord(ownerUserId: owner)
        rejected.isQuarantined = true
        let data = try XCTUnwrap(PendingAttendanceQueueCodec.encode(ownerUserId: owner, records: [rejected]))
        var decoded = try XCTUnwrap(PendingAttendanceQueueCodec.decode(data, expectedOwnerUserId: owner)?.first)
        XCTAssertTrue(decoded.isQuarantined)
        XCTAssertFalse(decoded.isSynced)
        decoded.applyCorrection(status: .late, notes: nil, absenceInformed: nil, clientMutationId: "corrected")
        XCTAssertFalse(decoded.isQuarantined)
        XCTAssertEqual(decoded.clientMutationId, "corrected")
    }

    func testFailedOnlineCorrectionAndClearKeepQuarantineAfterReopening() throws {
        let owner = UUID()
        for status in [AttendanceStatus.late, nil] {
            var rejected = pendingRecord(ownerUserId: owner)
            rejected.isQuarantined = true
            XCTAssertFalse(rejected.applyCorrection(
                status: status, notes: nil, absenceInformed: nil, afterTransportFailure: true))
            let data = try XCTUnwrap(PendingAttendanceQueueCodec.encode(ownerUserId: owner, records: [rejected]))
            let reopened = try XCTUnwrap(PendingAttendanceQueueCodec.decode(data, expectedOwnerUserId: owner))
            XCTAssertEqual(reopened.map(\.clientMutationId), ["pending"])
            let pending = RosterPendingMarks(sessionId: rejected.sessionId, ownerPending: reopened)
            XCTAssertTrue(pending.needsReconciliation)
            XCTAssertEqual(pending.byStudent[rejected.studentId]?.status, .present)

            var ordinary = pendingRecord(ownerUserId: owner)
            XCTAssertTrue(ordinary.applyCorrection(
                status: status, notes: nil, absenceInformed: nil, afterTransportFailure: true))
            XCTAssertEqual(ordinary.status, status)
            XCTAssertNotEqual(ordinary.clientMutationId, "pending")
        }
    }

    func testAcknowledgedAttendanceKeepsExactServerTimestampThroughOfflineCorrection() throws {
        let owner = UUID()
        let raw = "2026-09-05T11:00:00.123456+00:00"
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let value = try decoder.singleValueContainer().decode(String.self)
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            return try XCTUnwrap(formatter.date(from: value))
        }
        let json = """
        {"student_id":"\(UUID())","full_name":"Test","status":"present","marked_at":"\(raw)"}
        """
        var entry = try decoder.decode(RosterEntry.self, from: Data(json.utf8))
        XCTAssertEqual(entry.observedMarkedAtRaw, raw)
        let receipt = try JSONDecoder().decode(AttendanceWriteReceipt.self, from: Data(
            #"{"marked_at":"2026-09-05T11:01:00.654321+00:00"}"#.utf8))
        entry.acknowledge(status: .late, absenceInformed: nil, markedAt: receipt.markedAt)
        var record = pendingRecord(ownerUserId: owner, observedMarkedAt: entry.markedAt, didObserveRow: true)
        record.observedMarkedAtRaw = entry.observedMarkedAtRaw
        record.applyCorrection(status: .absent, notes: nil, absenceInformed: true)
        let data = try XCTUnwrap(PendingAttendanceQueueCodec.encode(ownerUserId: owner, records: [record]))
        let decoded = try XCTUnwrap(PendingAttendanceQueueCodec.decode(data, expectedOwnerUserId: owner)?.first)
        XCTAssertEqual(decoded.observedMarkedAtRaw, receipt.markedAt)
        XCTAssertNotEqual(decoded.observedMarkedAtRaw, raw)
        entry.acknowledge(status: nil, absenceInformed: nil, markedAt: nil)
        XCTAssertNil(entry.status)
        XCTAssertNil(entry.observedMarkedAtRaw)
        XCTAssertNil(entry.markedAt)
    }

    @MainActor
    func testPendingStoreReturnsAllOwnedSessionsForSync() throws {
        let store = try queueStore()
        let owner = UUID()
        store.activateOwner(owner)
        let sessions = [UUID(), UUID()]
        for session in sessions {
            XCTAssertTrue(store.add(ownerUserId: owner, sessionId: session, studentId: UUID(),
                                    status: .present, notes: nil, observedMarkedAt: nil))
        }
        XCTAssertEqual(Set(store.allPending(ownerUserId: owner).map(\.sessionId)), Set(sessions))
        XCTAssertTrue(store.allPending(ownerUserId: UUID()).isEmpty)
    }

    @MainActor
    func testOnlineCorrectionAcknowledgesQuarantineWithoutRemovingNewerMutation() throws {
        let store = try queueStore()
        let owner = UUID()
        store.activateOwner(owner)
        let session = UUID()
        let student = UUID()
        XCTAssertTrue(store.add(ownerUserId: owner, sessionId: session, studentId: student,
                                status: .present, notes: nil, observedMarkedAt: nil))
        let rejected = try XCTUnwrap(store.allPending(ownerUserId: owner).first)
        store.quarantine(ownerUserId: owner, clientMutationId: rejected.clientMutationId)
        for status in [AttendanceStatus.late, nil] {
            XCTAssertFalse(store.add(ownerUserId: owner, sessionId: session, studentId: student,
                                     status: status, notes: nil, observedMarkedAt: nil, afterTransportFailure: true))
            store.activateOwner(owner)
            XCTAssertEqual(store.allPending(ownerUserId: owner).map(\.clientMutationId), [rejected.clientMutationId])
            let pending = store.marks(ownerUserId: owner, sessionId: session)
            XCTAssertTrue(pending.needsReconciliation)
            XCTAssertEqual(pending.byStudent[student]?.status, .present)
        }
        // A successful online correction acknowledges the captured ID, even in quarantine.
        store.markSynced(ownerUserId: owner, clientMutationIds: [rejected.clientMutationId])
        store.activateOwner(owner)
        XCTAssertTrue(store.allPending(ownerUserId: owner).isEmpty)
        XCTAssertFalse(store.marks(ownerUserId: owner, sessionId: session).needsReconciliation)

        XCTAssertTrue(store.add(ownerUserId: owner, sessionId: session, studentId: student,
                                status: .present, notes: nil, observedMarkedAt: nil))
        let old = try XCTUnwrap(store.allPending(ownerUserId: owner).first)
        store.quarantine(ownerUserId: owner, clientMutationId: old.clientMutationId)
        XCTAssertTrue(store.add(ownerUserId: owner, sessionId: session, studentId: student,
                                status: nil, notes: nil, observedMarkedAt: nil))
        store.markSynced(ownerUserId: owner, clientMutationIds: [old.clientMutationId])
        let newer = try XCTUnwrap(store.allPending(ownerUserId: owner).first)
        XCTAssertNotEqual(newer.clientMutationId, old.clientMutationId)
        XCTAssertNil(newer.status)
        store.markSynced(ownerUserId: UUID(), clientMutationIds: [newer.clientMutationId])
        XCTAssertEqual(store.allPending(ownerUserId: owner).count, 1)
    }

    func testPendingQueueRoundTripRequiresMatchingEnvelopeAndRecordOwner() throws {
        let owner = UUID()
        let foreignOwner = UUID()
        let data = try XCTUnwrap(PendingAttendanceQueueCodec.encode(
            ownerUserId: owner,
            records: [pendingRecord(ownerUserId: owner)]
        ))

        XCTAssertEqual(
            PendingAttendanceQueueCodec.decode(data, expectedOwnerUserId: owner)?.map(\.clientMutationId),
            ["pending"]
        )
        XCTAssertNil(PendingAttendanceQueueCodec.decode(data, expectedOwnerUserId: foreignOwner))
    }

    func testPendingClearRoundTripsAndSyncPayloadEncodesNullStatus() throws {
        let owner = UUID()
        let record = pendingRecord(ownerUserId: owner, status: nil)
        let data = try XCTUnwrap(PendingAttendanceQueueCodec.encode(
            ownerUserId: owner, records: [record]))
        let decoded = try XCTUnwrap(PendingAttendanceQueueCodec.decode(
            data, expectedOwnerUserId: owner))
        XCTAssertNil(try XCTUnwrap(decoded.first).status)

        let payload = SyncAttendancePayload(
            sessionId: record.sessionId,
            studentId: record.studentId,
            status: nil,
            notes: "",
            clientMutationId: record.clientMutationId,
            markedAt: ISO8601DateFormatter().string(from: record.markedAt),
            absenceInformed: nil
        )
        let object = try XCTUnwrap(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(payload)) as? [String: Any])
        XCTAssertTrue(object["status"] is NSNull)
    }

    func testPendingQueueMigratesVersionTwoStatusesGenerically() throws {
        struct LegacyRecord: Codable {
            let ownerUserId: UUID
            let sessionId: UUID
            let studentId: UUID
            let status: String
            let notes: String?
            let clientMutationId: String
            let markedAt: Date
            let isSynced: Bool
        }
        struct LegacyEnvelope: Codable {
            let version: Int
            let ownerUserId: UUID
            let records: [LegacyRecord]
        }

        let owner = UUID()
        let base = pendingRecord(ownerUserId: owner)
        let records = [
            LegacyRecord(
                ownerUserId: owner, sessionId: base.sessionId, studentId: base.studentId,
                status: "present", notes: nil, clientMutationId: "known",
                markedAt: base.markedAt, isSynced: false),
            LegacyRecord(
                ownerUserId: owner, sessionId: UUID(), studentId: UUID(),
                status: "removed-status", notes: nil, clientMutationId: "clear",
                markedAt: base.markedAt, isSynced: false),
        ]
        let data = try JSONEncoder().encode(
            LegacyEnvelope(version: 2, ownerUserId: owner, records: records))
        let decoded = try XCTUnwrap(PendingAttendanceQueueCodec.decode(
            data, expectedOwnerUserId: owner))
        XCTAssertEqual(decoded.map(\.status), [.present, nil])
        XCTAssertTrue(decoded.allSatisfy { !$0.didObserveRow && $0.observedMarkedAt == nil })
    }

    func testPendingQueueRejectsLegacyAndMixedOwnerData() {
        let owner = UUID()
        let foreign = pendingRecord(
            ownerUserId: UUID(),
            mutationId: "foreign",
            observedMarkedAt: Date(timeIntervalSince1970: 1_700_000_000),
            didObserveRow: true
        )
        XCTAssertNil(PendingAttendanceQueueCodec.decode(Data("[]".utf8), expectedOwnerUserId: owner))
        XCTAssertNil(PendingAttendanceQueueCodec.encode(
            ownerUserId: owner,
            records: [foreign]
        ))
        XCTAssertFalse(PendingAttendanceQueueCodec.recordsBelongToOwner(
            [foreign],
            ownerUserId: owner
        ))
        let mixed = [
            pendingRecord(ownerUserId: owner, mutationId: "ours", didObserveRow: true),
            foreign
        ]
        XCTAssertNil(PendingAttendanceQueueCodec.encode(ownerUserId: owner, records: mixed))
        XCTAssertFalse(PendingAttendanceQueueCodec.recordsBelongToOwner(mixed, ownerUserId: owner))
    }

    func testPendingQueueEncodesObservedMarkedAtNullAndDate() throws {
        let owner = UUID()
        let observed = Date(timeIntervalSince1970: 1_700_000_000)
        let unmarked = pendingRecord(
            ownerUserId: owner, mutationId: "unmarked",
            observedMarkedAt: nil, didObserveRow: true)
        let marked = pendingRecord(
            ownerUserId: owner, mutationId: "marked",
            observedMarkedAt: observed, didObserveRow: true)

        let data = try XCTUnwrap(PendingAttendanceQueueCodec.encode(
            ownerUserId: owner, records: [unmarked, marked]))
        let object = try XCTUnwrap(
            JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(object["version"] as? Int, 4)
        let rows = try XCTUnwrap(object["records"] as? [[String: Any]])
        XCTAssertTrue(rows[0]["observed_marked_at"] is NSNull)
        XCTAssertFalse(rows[1]["observed_marked_at"] is NSNull)
        XCTAssertNotNil(rows[1]["observed_marked_at"])

        let decoded = try XCTUnwrap(
            PendingAttendanceQueueCodec.decode(data, expectedOwnerUserId: owner))
        XCTAssertEqual(decoded.map(\.clientMutationId), ["unmarked", "marked"])
        XCTAssertEqual(decoded.map(\.didObserveRow), [true, true])
        XCTAssertNil(decoded[0].observedMarkedAt)
        XCTAssertEqual(decoded[1].observedMarkedAt, observed)
    }

    func testPendingQueueVersionThreeOmitsObservedAsUnknown() throws {
        struct V3Record: Codable {
            let ownerUserId: UUID
            let sessionId: UUID
            let studentId: UUID
            let status: AttendanceStatus?
            let notes: String?
            let absenceInformed: Bool?
            let clientMutationId: String
            let markedAt: Date
            let isSynced: Bool
        }
        struct V3Envelope: Codable {
            let version: Int
            let ownerUserId: UUID
            let records: [V3Record]
        }

        let owner = UUID()
        let base = pendingRecord(ownerUserId: owner)
        let data = try JSONEncoder().encode(V3Envelope(
            version: 3,
            ownerUserId: owner,
            records: [
                V3Record(
                    ownerUserId: owner, sessionId: base.sessionId, studentId: base.studentId,
                    status: .present, notes: nil, absenceInformed: nil,
                    clientMutationId: "v3", markedAt: base.markedAt, isSynced: false)
            ]
        ))
        let decoded = try XCTUnwrap(
            PendingAttendanceQueueCodec.decode(data, expectedOwnerUserId: owner))
        XCTAssertEqual(decoded.first?.clientMutationId, "v3")
        XCTAssertEqual(decoded.first?.status, .present)
        XCTAssertFalse(try XCTUnwrap(decoded.first).didObserveRow)
        XCTAssertNil(decoded.first?.observedMarkedAt)
    }

    func testInPlaceCorrectionKeepsObservedMarkedAtAndRotatesMutationId() {
        let originalObserved = Date(timeIntervalSince1970: 1_700_000_000)
        var record = pendingRecord(
            ownerUserId: UUID(),
            mutationId: "old",
            status: .present,
            observedMarkedAt: originalObserved,
            didObserveRow: true
        )
        record.applyCorrection(status: .late, notes: "corrected", absenceInformed: nil)
        XCTAssertEqual(record.observedMarkedAt, originalObserved)
        XCTAssertTrue(record.didObserveRow)
        XCTAssertNotEqual(record.clientMutationId, "old")
        XCTAssertFalse(record.clientMutationId.isEmpty)
        XCTAssertEqual(record.status, .late)
        XCTAssertEqual(record.notes, "corrected")
        XCTAssertFalse(record.isSynced)
    }

    func testPendingQueueEncryptionRejectsTampering() throws {
        let key = SymmetricKey(size: .bits256)
        let plaintext = Data("private attendance queue".utf8)
        let encrypted = try PendingAttendanceQueueCipher.seal(plaintext, using: key)

        XCTAssertEqual(
            try PendingAttendanceQueueCipher.open(encrypted, using: key),
            plaintext
        )
        var tampered = encrypted
        tampered[tampered.index(before: tampered.endIndex)] ^= 0x01
        XCTAssertThrowsError(try PendingAttendanceQueueCipher.open(tampered, using: key))
    }

    func testParentRpcShapesOmitActorSessionAndStorageFields() throws {
        let parentMessage = try JSONDecoder().decode(
            ParentMessage.self,
            from: Data(#"{"id":"10000000-0000-0000-0000-000000000001","student_id":"20000000-0000-0000-0000-000000000002","subject":null,"body":"Hello","sent_at":null,"read_at":null,"is_from_parent":true}"#.utf8)
        )
        let centreMessage = try JSONDecoder().decode(
            ParentMessage.self,
            from: Data(#"{"id":"30000000-0000-0000-0000-000000000003","student_id":"20000000-0000-0000-0000-000000000002","subject":null,"body":"Reply","sent_at":null,"read_at":null,"is_from_parent":false}"#.utf8)
        )
        let dismissal = try JSONDecoder().decode(
            Dismissal.self,
            from: Data(#"{"id":"40000000-0000-0000-0000-000000000004","student_id":"20000000-0000-0000-0000-000000000002","dismissed_at":null,"safely_home_at":null}"#.utf8)
        )
        let child = try JSONDecoder().decode(
            Student.self,
            from: Data(#"{"id":"20000000-0000-0000-0000-000000000002","full_name":"Child","school":null,"year_of_study":null,"is_active":true}"#.utf8)
        )
        let result = try JSONDecoder().decode(
            ResultSlip.self,
            from: Data(#"{"id":"50000000-0000-0000-0000-000000000005","student_id":"20000000-0000-0000-0000-000000000002","exam_name":"CA1","exam_date":"2026-07-01","subject":"Math","score":9,"max_score":10,"file_path":null,"uploaded_at":null,"acknowledged_at":null}"#.utf8)
        )

        XCTAssertTrue(parentMessage.isFromParent)
        XCTAssertFalse(centreMessage.isFromParent)
        XCTAssertNil(parentMessage.senderId)
        XCTAssertNil(parentMessage.recipientId)
        XCTAssertNil(dismissal.sessionId)
        XCTAssertNil(child.avatarUrl)
        XCTAssertFalse(result.isAcknowledged)
    }

    // MARK: result-slip input validation (native parent portal Phase 2)

    func testResultSlipValidationAcceptsValid() {
        XCTAssertNil(ResultSlipInputValidation.validate(examName: "CA1", score: 25, maxScore: 35))
        XCTAssertNil(ResultSlipInputValidation.validate(examName: "  Mid-year  ", score: 0, maxScore: 100))
    }

    func testResultSlipValidationRejectsEmptyExamName() {
        XCTAssertEqual(
            ResultSlipInputValidation.validate(examName: "  ", score: 10, maxScore: 20),
            .emptyExamName
        )
        XCTAssertEqual(
            ResultSlipInputValidation.validate(examName: "", score: 10, maxScore: 20),
            .emptyExamName
        )
    }

    func testResultSlipValidationRejectsInvalidScores() {
        XCTAssertEqual(
            ResultSlipInputValidation.validate(examName: "CA1", score: -1, maxScore: 20),
            .invalidScore
        )
        XCTAssertEqual(
            ResultSlipInputValidation.validate(examName: "CA1", score: nil, maxScore: 20),
            .invalidScore
        )
        XCTAssertEqual(
            ResultSlipInputValidation.validate(examName: "CA1", score: .nan, maxScore: 20),
            .invalidScore
        )
        XCTAssertEqual(
            ResultSlipInputValidation.validate(examName: "CA1", score: 10, maxScore: 0),
            .invalidMaxScore
        )
        XCTAssertEqual(
            ResultSlipInputValidation.validate(examName: "CA1", score: 10, maxScore: -5),
            .invalidMaxScore
        )
        XCTAssertEqual(
            ResultSlipInputValidation.validate(examName: "CA1", score: 21, maxScore: 20),
            .scoreExceedsMax
        )
    }

    // MARK: retrospective sessions (migration 037)

    private func retrospectiveSession(date: String) -> TAVAttendance.Session {
        TAVAttendance.Session(id: UUID(), classId: UUID(), sessionDate: date, topic: nil,
                notes: nil, startedAt: nil, endedAt: Date(), subTutorId: nil)
    }

    func testRetrospectiveDateMustBeBeforeToday() {
        let today = at(12, 0)
        XCTAssertTrue(RetrospectiveSessionRules.isPastDate(at(0, 0).addingTimeInterval(-86_400),
                                                           today: today, calendar: calendar))
        XCTAssertFalse(RetrospectiveSessionRules.isPastDate(at(0, 0),
                                                            today: today, calendar: calendar))
        XCTAssertFalse(RetrospectiveSessionRules.isPastDate(at(0, 0).addingTimeInterval(86_400),
                                                            today: today, calendar: calendar))
    }

    func testRetrospectiveExistingSessionDetectionUsesClassDateList() {
        var singapore = Calendar(identifier: .gregorian)
        singapore.timeZone = TimeZone(identifier: "Asia/Singapore")!
        let target = singapore.date(from: DateComponents(year: 2026, month: 7, day: 10))!
        let expected = retrospectiveSession(date: "2026-07-10")
        let sessions = [retrospectiveSession(date: "2026-07-09"), expected]
        XCTAssertEqual(RetrospectiveSessionRules.existingSession(on: target, in: sessions)?.id,
                       expected.id)
    }

    func testHistoricalEditorRequiresFlagAndPastDate() {
        var singapore = Calendar(identifier: .gregorian)
        singapore.timeZone = TimeZone(identifier: "Asia/Singapore")!
        let today = singapore.date(from: DateComponents(
            year: 2026, month: 7, day: 10, hour: 12))!
        XCTAssertTrue(RetrospectiveSessionRules.editorEnabled(
            for: retrospectiveSession(date: "2026-07-09"), flagEnabled: true, today: today))
        XCTAssertFalse(RetrospectiveSessionRules.editorEnabled(
            for: retrospectiveSession(date: "2026-07-10"), flagEnabled: true, today: today))
        XCTAssertFalse(RetrospectiveSessionRules.editorEnabled(
            for: retrospectiveSession(date: "2026-07-09"), flagEnabled: false, today: today))
    }

    // MARK: Study-space history exclusion (shipped query contract)

    func testStudentAttendanceHistoryQueryExcludesStudySpace() {
        XCTAssertTrue(StudentAttendanceHistoryQuery.select.contains("class:classes!inner(name)"))
        XCTAssertTrue(StudentAttendanceHistoryQuery.select.contains("absence_informed"))
        XCTAssertEqual(
            StudentAttendanceHistoryQuery.studySpaceFilterColumn,
            "session.class.is_study_space"
        )
        XCTAssertFalse(StudentAttendanceHistoryQuery.studySpaceFilterValue)
    }

    // MARK: - absence_informed sync payload encoding

    func testSyncAttendancePayloadEncodesAbsenceInformed() throws {
        let withFlag = SyncAttendancePayload(
            sessionId: UUID(), studentId: UUID(), status: .absent,
            notes: "", clientMutationId: "m1",
            markedAt: "2026-08-06T00:00:00Z", absenceInformed: true)
        let data = try JSONEncoder().encode(withFlag)
        let obj = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        XCTAssertEqual(obj["absence_informed"] as? Bool, true)

        let withoutFlag = SyncAttendancePayload(
            sessionId: UUID(), studentId: UUID(), status: .absent,
            notes: "", clientMutationId: "m2",
            markedAt: "2026-08-06T00:00:00Z", absenceInformed: nil)
        let data2 = try JSONEncoder().encode(withoutFlag)
        let obj2 = try JSONSerialization.jsonObject(with: data2) as! [String: Any]
        XCTAssertNil(obj2["absence_informed"])
    }

    func testSyncAttendancePayloadEncodesObservedMarkedAt() throws {
        let withDate = SyncAttendancePayload(
            sessionId: UUID(), studentId: UUID(), status: .present,
            notes: "", clientMutationId: "m1",
            markedAt: "2026-08-24T11:00:00Z", absenceInformed: nil,
            observedMarkedAt: "2026-08-24T10:55:00Z", didObserveRow: true)
        let withDateObj = try JSONSerialization.jsonObject(
            with: JSONEncoder().encode(withDate)) as! [String: Any]
        XCTAssertEqual(withDateObj["observed_marked_at"] as? String, "2026-08-24T10:55:00Z")

        let unmarked = SyncAttendancePayload(
            sessionId: UUID(), studentId: UUID(), status: .present,
            notes: "", clientMutationId: "m2",
            markedAt: "2026-08-24T11:00:00Z", absenceInformed: nil,
            observedMarkedAt: nil, didObserveRow: true)
        let unmarkedObj = try JSONSerialization.jsonObject(
            with: JSONEncoder().encode(unmarked)) as! [String: Any]
        XCTAssertTrue(unmarkedObj["observed_marked_at"] is NSNull)

        let unknown = SyncAttendancePayload(
            sessionId: UUID(), studentId: UUID(), status: .present,
            notes: "", clientMutationId: "m3",
            markedAt: "2026-08-24T11:00:00Z", absenceInformed: nil,
            observedMarkedAt: nil, didObserveRow: false)
        let unknownObj = try JSONSerialization.jsonObject(
            with: JSONEncoder().encode(unknown)) as! [String: Any]
        XCTAssertNil(unknownObj["observed_marked_at"])
    }

    // MARK: - Student year summary

    func testStudentYearSummaryWindowStartIsOneYearEarlier() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Asia/Singapore")!
        let now = cal.date(from: DateComponents(year: 2026, month: 8, day: 6))!
        let start = StudentYearSummary.windowStart(from: now, calendar: cal)
        let expected = cal.date(from: DateComponents(year: 2025, month: 8, day: 6))!
        XCTAssertEqual(start, expected)
    }

    func testStudentYearSummaryByClassAggregatesAndSorts() {
        let records = [
            historyRecord(className: "Math (Mon)", status: .present),
            historyRecord(className: "English (Thu)", status: .late),
            historyRecord(className: "Math (Mon)", status: .absent),
            historyRecord(className: "Math (Mon)", status: .present),
            historyRecord(className: "English (Thu)", status: .present),
        ]
        let summaries = StudentYearSummary.byClass(records)
        XCTAssertEqual(summaries.map(\.className), ["English (Thu)", "Math (Mon)"])
        XCTAssertEqual(summaries[0].totalSessions, 2)
        XCTAssertEqual(summaries[0].presentCount, 1)
        XCTAssertEqual(summaries[0].lateCount, 1)
        XCTAssertEqual(summaries[0].absentCount, 0)
        XCTAssertEqual(summaries[0].attendancePct, 100.0)
        XCTAssertEqual(summaries[1].totalSessions, 3)
        XCTAssertEqual(summaries[1].presentCount, 2)
        XCTAssertEqual(summaries[1].lateCount, 0)
        XCTAssertEqual(summaries[1].absentCount, 1)
        XCTAssertEqual(summaries[1].attendancePct, 66.7)
    }

    func testStudentYearSummaryEmptyInput() {
        XCTAssertTrue(StudentYearSummary.byClass([]).isEmpty)
    }

    private func historyRecord(
        className: String, status: AttendanceStatus
    ) -> AttendanceHistoryRecord {
        AttendanceHistoryRecord(
            id: UUID(),
            status: status,
            markedAt: nil,
            absenceInformed: nil,
            session: .init(
                sessionDate: "2026-07-01",
                class: .init(name: className)
            )
        )
    }

    // MARK: - Kiosk load policy
    private let a = UUID(uuidString: "00000000-0000-0000-0000-000000000001")!
    private let b = UUID(uuidString: "00000000-0000-0000-0000-000000000002")!
    private let c = UUID(uuidString: "00000000-0000-0000-0000-000000000003")!

    // MARK: - Full-screen loader

    func testFirstLoadShowsFullScreenLoader() {
        XCTAssertTrue(shouldShowFullScreenLoader(
            isLoadInFlight: true, hasEntries: false, hasLoadedSuccessfully: false))
    }

    func testSubsequentRefreshDoesNotShowFullScreenLoader() {
        XCTAssertFalse(shouldShowFullScreenLoader(
            isLoadInFlight: true, hasEntries: true, hasLoadedSuccessfully: true))
        XCTAssertFalse(shouldShowFullScreenLoader(
            isLoadInFlight: true, hasEntries: false, hasLoadedSuccessfully: true))
        XCTAssertFalse(shouldShowFullScreenLoader(
            isLoadInFlight: false, hasEntries: false, hasLoadedSuccessfully: false))
    }

    // MARK: - Auto-refresh skip

    func testAutoRefreshRunsWhenIdle() {
        XCTAssertFalse(shouldSkipKioskAutoRefresh(
            hasPendingMutations: false,
            isSelectionMode: false,
            isShowingPIN: false,
            isLoadInFlight: false
        ))
    }

    func testAutoRefreshSkipsPendingSelectionPINAndLoading() {
        XCTAssertTrue(shouldSkipKioskAutoRefresh(
            hasPendingMutations: true,
            isSelectionMode: false,
            isShowingPIN: false,
            isLoadInFlight: false
        ))
        XCTAssertTrue(shouldSkipKioskAutoRefresh(
            hasPendingMutations: false,
            isSelectionMode: true,
            isShowingPIN: false,
            isLoadInFlight: false
        ))
        XCTAssertTrue(shouldSkipKioskAutoRefresh(
            hasPendingMutations: false,
            isSelectionMode: false,
            isShowingPIN: true,
            isLoadInFlight: false
        ))
        XCTAssertTrue(shouldSkipKioskAutoRefresh(
            hasPendingMutations: false,
            isSelectionMode: false,
            isShowingPIN: false,
            isLoadInFlight: true
        ))
    }

    // MARK: - Empty-state presentation

    func testFailedEmptyLoadIsNotNoClasses() {
        XCTAssertEqual(
            kioskRosterPresentation(
                isLoadInFlight: false,
                hasEntries: false,
                hasLoadedSuccessfully: false,
                loadFailed: true
            ),
            .loadFailed
        )
    }

    func testSuccessfulEmptyLoadIsNoClasses() {
        XCTAssertEqual(
            kioskRosterPresentation(
                isLoadInFlight: false,
                hasEntries: false,
                hasLoadedSuccessfully: true,
                loadFailed: false
            ),
            .noClasses
        )
    }

    func testFailedRefreshKeepsRosterWhenEntriesExist() {
        XCTAssertEqual(
            kioskRosterPresentation(
                isLoadInFlight: false,
                hasEntries: true,
                hasLoadedSuccessfully: true,
                loadFailed: true
            ),
            .roster
        )
    }

    func testInFlightFirstLoadPresentsSpinner() {
        XCTAssertEqual(
            kioskRosterPresentation(
                isLoadInFlight: true,
                hasEntries: false,
                hasLoadedSuccessfully: false,
                loadFailed: false
            ),
            .fullScreenLoading
        )
    }

    // MARK: - Pending merge

    func testKeepLocalPendingEntryOnlyWhenIdIsPending() {
        XCTAssertTrue(shouldKeepLocalPendingEntry(studentId: a, pendingIds: [a]))
        XCTAssertFalse(shouldKeepLocalPendingEntry(studentId: a, pendingIds: [b]))
        XCTAssertFalse(shouldKeepLocalPendingEntry(studentId: a, pendingIds: []))
    }

    func testMergeKeepsPendingLocalRowAndUpdatesOthers() {
        let local = [
            entry(a, name: "Amy", status: .present),
            entry(b, name: "Ben", status: .late),
        ]
        let remote = [
            entry(a, name: "Amy", status: .absent),
            entry(b, name: "Ben", status: .present),
        ]

        let merged = mergeKioskEntriesPreservingPending(
            local: local, remote: remote, pendingIds: [a])

        XCTAssertEqual(merged.map(\.studentId), [a, b])
        XCTAssertEqual(merged[0].status, .present)
        XCTAssertEqual(merged[1].status, .present)
    }

    func testMergeWithoutPendingUsesRemoteSnapshot() {
        let local = [entry(a, name: "Amy", status: .present)]
        let remote = [entry(a, name: "Amy", status: .late), entry(b, name: "Ben", status: nil)]

        let merged = mergeKioskEntriesPreservingPending(
            local: local, remote: remote, pendingIds: [])

        XCTAssertEqual(merged.map(\.studentId), [a, b])
        XCTAssertEqual(merged[0].status, .late)
    }

    func testMergePreservesPendingLocalRowMissingFromRemote() {
        let local = [entry(a, name: "Amy", status: .present), entry(c, name: "Cam", status: .late)]
        let remote = [entry(a, name: "Amy", status: .absent)]

        let merged = mergeKioskEntriesPreservingPending(
            local: local, remote: remote, pendingIds: [c])

        XCTAssertEqual(merged.map(\.studentId), [a, c])
        XCTAssertEqual(merged[0].status, .absent)
        XCTAssertEqual(merged[1].status, .late)
    }

    private let kioskScope = KioskRoster.Scope(
        owner: UUID(), date: ISO8601DateFormatter().date(from: "2026-07-01T15:59:59Z")!)
    private let kioskSession = KioskSession(id: UUID(), scheduleTime: "19:00", startedAt: nil)

    private func decodeKiosk(_ json: String, on date: Date) throws -> [KioskEntry] {
        try PostgrestClient.Configuration.jsonDecoder
            .decode(PreparedKioskRoster.self, from: Data(json.utf8)).entries(on: date, owner: kioskScope.owner)
    }

    func testPreparedKioskMergesAttendanceAndDismissalsInClassOrder() throws {
        let first = UUID(), second = UUID()
        let json = """
        {"session_date":"2026-07-01","sessions":[
          {"id":"\(first)","schedule_time":"19:00","started_at":"2026-07-01T11:00:00+00:00","ended_at":"2026-07-01T12:00:00Z","roster":[
            {"student_id":"\(c)","full_name":"Unmarked","status":null,"marked_at":null,
             "absence_informed":null,"avatar_url":null,"late_reason":null,"dismissed_at":null},
            {"student_id":"\(b)","full_name":"Same","status":"late","marked_at":"2026-07-01T11:05:00.123456+00:00",
             "absence_informed":null,"avatar_url":"first","late_reason":"Bus","dismissed_at":"2026-07-01T13:10:00Z"},
            {"student_id":"\(a)","full_name":"Same","status":"absent","marked_at":"2026-07-01T11:06:00Z",
             "absence_informed":false,"avatar_url":null,"late_reason":null,"dismissed_at":null}
          ]},
          {"id":"\(second)","schedule_time":"20:00:00","started_at":null,"ended_at":null,"roster":[
            {"student_id":"\(a)","full_name":"Other","status":"absent","marked_at":"2026-07-01T11:45:00Z",
             "absence_informed":true,"avatar_url":null,"late_reason":null,"dismissed_at":null},
            {"student_id":"\(b)","full_name":"Other","status":"present","marked_at":"2026-07-01T11:50:00Z",
             "absence_informed":null,"avatar_url":"second","late_reason":null,"dismissed_at":"2026-07-01T13:00:00Z"}
          ]}
        ]}
        """
        let entries = try decodeKiosk(json, on: kioskScope.day)
        XCTAssertEqual(entries.map(\.studentId), [a, b, c])
        XCTAssertEqual(entries.map(\.status), [.absent, .late, nil])
        XCTAssertEqual(entries[0].absenceInformed, false)
        XCTAssertNil(entries[0].dismissedAt)
        XCTAssertFalse(kioskActionRequiresUndo(.clearAttendance, for: entries[0]))
        let card = entries[1]
        let iso = ISO8601DateFormatter()
        XCTAssertEqual(card.fullName, "Same")
        XCTAssertEqual(card.avatarUrl, "first")
        XCTAssertEqual(card.lateReason, "Bus")
        XCTAssertEqual(card.markedAt, iso.date(from: "2026-07-01T11:50:00Z"))
        XCTAssertEqual(card.sessions.map(\.id), [first, second])
        XCTAssertEqual(card.sessions.map(\.status), [.late, .present])
        XCTAssertEqual(card.sessions[0].mark?.observedMarkedAtRaw, "2026-07-01T11:05:00.123456+00:00")
        XCTAssertEqual(card.ownerUserId, kioskScope.owner)
        XCTAssertEqual(card.sessions.map(\.scheduleTime), ["19:00", "20:00:00"])
        XCTAssertEqual(card.sessions.map(\.startedAt), [iso.date(from: "2026-07-01T11:00:00Z"), nil])
        XCTAssertEqual(card.sessions.map(\.endedAt), [iso.date(from: "2026-07-01T12:00:00Z"), nil])
        XCTAssertTrue(card.signInClosedNotice?.contains("open register") == true)
        XCTAssertEqual(entries[2].signInClosedNotice, "Sign-in closed")
        XCTAssertEqual(card.sessions.map(\.dismissedAt),
                       [iso.date(from: "2026-07-01T13:10:00Z"), iso.date(from: "2026-07-01T13:00:00Z")])
        XCTAssertEqual(card.dismissedAt, card.sessions.first?.dismissedAt)
        XCTAssertTrue(kioskActionRequiresUndo(.clearAttendance, for: card))
        XCTAssertTrue(kioskActionRequiresUndo(.markAbsent(informed: false), for: card))
        XCTAssertFalse(kioskActionRequiresUndo(.undoDismissal, for: card))
        XCTAssertNil(entries[2].markedAt)
        XCTAssertNil(entries[2].dismissedAt)
    }

    func testPreparedKioskAcceptsEmptyRostersOnlyForCurrentSingaporeDay() throws {
        let midnight = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-07-01T16:00:00Z"))
        let emptySession = """
        {"id":"\(UUID())","schedule_time":null,"started_at":null,"ended_at":null,"roster":[]}
        """
        for sessions in ["[]", "[\(emptySession)]"] {
            let json = """
            {"session_date":"2026-07-02","sessions":\(sessions)}
            """
            XCTAssertTrue(try decodeKiosk(json, on: midnight).isEmpty)
            XCTAssertThrowsError(try decodeKiosk(json, on: midnight.addingTimeInterval(-1)))
            XCTAssertThrowsError(try decodeKiosk(json, on: midnight.addingTimeInterval(86400)))
        }
    }

    func testPreparedKioskRejectsIncompleteInvalidOrRepeatedRows() throws {
        let row = """
        {"student_id":"\(a)","full_name":"Test","status":null,"marked_at":null,
         "absence_informed":null,"avatar_url":null,"late_reason":null,"dismissed_at":null}
        """
        let slot = """
        {"id":"\(UUID())","schedule_time":null,"started_at":null,"ended_at":null,"roster":[\(row)]}
        """
        let valid = """
        {"session_date":"2026-07-01","sessions":[\(slot)]}
        """
        XCTAssertEqual(try decodeKiosk(valid, on: kioskScope.day).count, 1)
        for (field, replacement) in [
            (#""status":null,"#, ""), (#""late_reason":null,"#, ""), (#","dismissed_at":null"#, ""),
            (#""started_at":null,"#, ""), (#""schedule_time":null,"#, ""),
            (#""ended_at":null,"#, ""), (#""ended_at":null"#, #""ended_at":"bad""#),
            (#""status":null"#, #""status":"unknown""#), (#""dismissed_at":null"#, #""dismissed_at":"bad""#),
            (#""schedule_time":null"#, #""schedule_time":"25:90""#), ("Test", "  "),
            (#""absence_informed":null"#, #""absence_informed":"true""#),
            (a.uuidString, "bad-id"), (slot, "\(slot),\(slot)"), (row, "\(row),\(row)")
        ] {
            XCTAssertThrowsError(try decodeKiosk(valid.replacingOccurrences(of: field, with: replacement), on: kioskScope.day))
        }
    }

    @MainActor
    private func loadedKiosk(_ cards: [KioskEntry]) async throws -> KioskRoster {
        let roster = KioskRoster()
        _ = try await roster.load(currentScope: { kioskScope }, fetchEntries: { cards })
        return roster
    }

    private func confirmedKioskSessions(_ write: KioskAttendanceWrite, _ json: String) throws -> [KioskSession] {
        let receipts = try PostgrestClient.Configuration.jsonDecoder.decode(
            [KioskAttendanceWrite.Receipt].self, from: Data(json.utf8))
        return try write.confirmedSessions(receipts)
    }

    private func kioskPayload(_ write: KioskAttendanceWrite) throws -> [String: Any] {
        let data = try JSONEncoder().encode(write)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    @MainActor
    func testKioskOnePostKeepsPerSessionReceiptsThroughRefreshAndNextCorrection() async throws {
        let first = kioskSession.id, second = UUID()
        let before = "2026-07-01T10:55:00.123456+00:00"
        let card = try XCTUnwrap(decodeKiosk("""
        {"session_date":"2026-07-01","sessions":[
          {"id":"\(first)","schedule_time":"19:00:00","started_at":null,"ended_at":null,"roster":[
            {"student_id":"\(a)","full_name":"Test","status":"absent","marked_at":"\(before)",
             "absence_informed":false,"avatar_url":null,"late_reason":null,"dismissed_at":null}]},
          {"id":"\(second)","schedule_time":"20:00","started_at":null,"ended_at":null,"roster":[
            {"student_id":"\(a)","full_name":"Test","status":null,"marked_at":null,
             "absence_informed":null,"avatar_url":null,"late_reason":null,"dismissed_at":null}]}
        ]}
        """, on: kioskScope.day).first)
        let firstTime = "2026-07-01T11:01:02.123456+00:00"
        let secondTime = "2026-07-01T11:01:02.123457+00:00"
        let reply = """
        [{"session_id":"\(second)","status":"present","marked_at":"\(secondTime)","absence_informed":null,"late_reason":null},
         {"session_id":"\(first)","status":"late","marked_at":"\(firstTime)","absence_informed":null,"late_reason":null}]
        """
        let sent = expectation(description: "One sign-in request")
        sent.assertForOverFulfill = true
        let client = PostgrestClient(url: URL(string: "https://example.invalid/rest/v1")!, fetch: { request in
            sent.fulfill()
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.url?.path, "/rest/v1/rpc/apply_kiosk_attendance")
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
            XCTAssertEqual(body["p_action"] as? String, "sign_in")
            XCTAssertEqual(body["p_student_id"] as? String, card.studentId.uuidString)
            XCTAssertTrue(body["p_absence_informed"] is NSNull)
            let rows = try XCTUnwrap(body["p_sessions"] as? [[String: Any]])
            XCTAssertEqual(rows.compactMap { $0["session_id"] as? String }, [first.uuidString, second.uuidString])
            XCTAssertEqual(rows[0]["observed_marked_at"] as? String, before)
            XCTAssertTrue(rows[1]["observed_marked_at"] is NSNull)
            XCTAssertTrue(rows.allSatisfy { $0["late_reason"] == nil })
            let mutations = rows.compactMap { ($0["client_mutation_id"] as? String).flatMap(UUID.init(uuidString:)) }
            XCTAssertEqual(Set(mutations).count, 2)
            return (Data(reply.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        })
        let roster = try await loadedKiosk([card])
        _ = try await roster.load(currentScope: { kioskScope }, fetchEntries: {
            try await roster.save(card, currentScope: { kioskScope }) { target in
                let signIn = try KioskAttendanceWrite(entry: target, action: .signIn)
                return .attendance(try await signIn.execute(using: client))
            }
            return [card]
        })
        await fulfillment(of: [sent], timeout: 2)
        let updated = try XCTUnwrap(roster.entries.first)
        XCTAssertEqual(updated.sessions.map(\.status), [.late, .present])
        XCTAssertEqual(updated.status, .late)
        XCTAssertNil(updated.absenceInformed)
        let late = try KioskAttendanceWrite(entry: updated, action: .mark(.late), lateReason: "  Bus  ")
        let rows = try XCTUnwrap(kioskPayload(late)["p_sessions"] as? [[String: Any]])
        XCTAssertEqual(rows.compactMap { $0["observed_marked_at"] as? String }, [firstTime, secondTime])
        XCTAssertEqual(rows.compactMap { $0["late_reason"] as? String }, ["Bus", "Bus"])
        let corrected = reply.replacingOccurrences(of: "present", with: "late")
            .replacingOccurrences(of: #""late_reason":null"#, with: #""late_reason":"Bus""#)
            .replacingOccurrences(of: "11:01", with: "11:02")
        try await roster.save(updated, currentScope: { kioskScope }) { _ in
            .attendance(try confirmedKioskSessions(late, corrected))
        }
        XCTAssertEqual(roster.entries.first?.lateReason, "Bus")
        XCTAssertEqual(roster.entries.first?.sessions.first?.mark?.observedMarkedAtRaw, "2026-07-01T11:02:02.123456+00:00")
        do {
            try await roster.save(updated, currentScope: { kioskScope }) { _ in
                XCTFail("The same sessions have newer observations")
                return nil
            }
            XCTFail("Expected stale card rejection")
        } catch KioskAttendanceError.staleCard {}
        XCTAssertTrue(roster.pendingIds.isEmpty)
    }

    func testKioskClearRequiresExplicitNullReceiptAndNextWriteObservesNoRow() throws {
        let card = entry(a, status: .late)
        let clear = try KioskAttendanceWrite(entry: card, action: .clear)
        let payload = try kioskPayload(clear)
        XCTAssertEqual(payload["p_action"] as? String, "clear")
        let row = try XCTUnwrap((payload["p_sessions"] as? [[String: Any]])?.first)
        XCTAssertEqual(row["observed_marked_at"] as? String, "2026-07-01T11:00:00Z")
        let receipt = """
        [{"session_id":"\(kioskSession.id)","status":null,"marked_at":null,"absence_informed":null,"late_reason":null}]
        """
        var cleared = card
        cleared.sessions = try confirmedKioskSessions(clear, receipt)
        cleared.updateSummary()
        XCTAssertNil(cleared.status)
        XCTAssertNil(cleared.markedAt)
        let next = try KioskAttendanceWrite(entry: cleared, action: .mark(.absent), absenceInformed: false)
        let nextPayload = try kioskPayload(next)
        XCTAssertEqual(nextPayload["p_absence_informed"] as? Bool, false)
        let nextRow = try XCTUnwrap((nextPayload["p_sessions"] as? [[String: Any]])?.first)
        XCTAssertTrue(nextRow["observed_marked_at"] is NSNull)
        XCTAssertNotEqual(nextRow["client_mutation_id"] as? String, row["client_mutation_id"] as? String)
        XCTAssertThrowsError(try confirmedKioskSessions(clear, receipt.replacingOccurrences(of: #""marked_at":null,"#, with: "")))
        XCTAssertThrowsError(try confirmedKioskSessions(clear, receipt.replacingOccurrences(
            of: #""marked_at":null"#, with: #""marked_at":"2026-07-01T11:00:00Z""#)))
    }

    func testKioskRejectsAmbiguousReceiptsAndInvalidRequests() throws {
        let second = UUID()
        var card = entry(a)
        card.sessions.append(KioskSession(id: second, scheduleTime: nil, startedAt: nil))
        let write = try KioskAttendanceWrite(entry: card, action: .mark(.absent), absenceInformed: true)
        func row(_ id: UUID) -> String {
            """
            {"session_id":"\(id)","status":"absent","marked_at":"2026-07-01T11:00:01Z","absence_informed":true,"late_reason":null}
            """
        }
        let firstRow = row(kioskSession.id)
        let valid = "[\(firstRow),\(row(second))]"
        XCTAssertEqual(try confirmedKioskSessions(write, valid).map { $0.mark?.absenceInformed }, [true, true])
        for invalid in [
            "[]", "[\(firstRow)]", "[\(firstRow),\(firstRow)]", "[\(firstRow),\(row(UUID()))]",
            valid.replacingOccurrences(of: "true", with: "false"),
            valid.replacingOccurrences(of: #""2026-07-01T11:00:01Z""#, with: "null"),
            valid.replacingOccurrences(of: "2026-07-01T11:00:01Z", with: "bad"),
            valid.replacingOccurrences(of: #","late_reason":null"#, with: "")
        ] {
            XCTAssertThrowsError(try confirmedKioskSessions(write, invalid))
        }
        let late = valid.replacingOccurrences(of: "absent", with: "late")
            .replacingOccurrences(of: "true", with: "null")
            .replacingOccurrences(of: #""late_reason":null"#, with: #""late_reason":"Train""#)
        let explicit = try KioskAttendanceWrite(entry: card, action: .mark(.late), lateReason: "Bus")
        XCTAssertThrowsError(try confirmedKioskSessions(explicit, late))
        let implicit = try KioskAttendanceWrite(entry: card, action: .mark(.late))
        XCTAssertEqual(try confirmedKioskSessions(implicit, late).first?.mark?.lateReason, "Train")
        let signIn = try KioskAttendanceWrite(entry: card, action: .signIn)
        XCTAssertThrowsError(try confirmedKioskSessions(signIn, valid.replacingOccurrences(of: "true", with: "null")))
        XCTAssertThrowsError(try KioskAttendanceWrite(entry: card, action: .mark(.present), lateReason: "Bus"))
        XCTAssertThrowsError(try KioskAttendanceWrite(entry: card, action: .clear, absenceInformed: false))
        let dismissed = entry(a, status: .present, dismissedAt: kioskScope.day)
        for action: KioskAttendanceWrite.Action in [.clear, .mark(.absent), .signIn] {
            XCTAssertThrowsError(try KioskAttendanceWrite(entry: dismissed, action: action))
        }
        card.sessions.append(kioskSession)
        XCTAssertThrowsError(try KioskAttendanceWrite(entry: card, action: .clear))
        card.sessions = []
        XCTAssertThrowsError(try KioskAttendanceWrite(entry: card, action: .signIn))
    }

    @MainActor
    func testKioskConcurrentCardsSaveIndependentlyAndOldAccountCannotSave() async throws {
        let first = entry(a), second = entry(b)
        let roster = try await loadedKiosk([first, second])
        try await roster.save(first, currentScope: { kioskScope }) { target in
            try await roster.save(second, currentScope: { kioskScope }) { other in
                XCTAssertEqual(roster.pendingIds, [a, b])
                return .attendance(marked(other, .late))
            }
            let duplicate = try await roster.save(first, currentScope: { kioskScope }) { _ in
                XCTFail("Duplicate tap on pending card")
                return nil
            }
            XCTAssertFalse(duplicate)
            return .attendance(marked(target, .present))
        }
        XCTAssertEqual(roster.entries.map(\.status), [.present, .late])
        let next = KioskRoster.Scope(owner: UUID(), date: kioskScope.day)
        var other = first
        other.ownerUserId = next.owner
        _ = try await roster.load(currentScope: { next }, fetchEntries: { [other] })
        let saved = try await roster.save(first, currentScope: { next }) { _ in
            XCTFail("The previous account's tap must not use this account")
            return nil
        }
        XCTAssertFalse(saved)
        XCTAssertNil(roster.entries.first?.status)
    }

    @MainActor
    func testKioskClosureBlocksStaleSelectionAndAllAttendanceWritesButAllowsDismissal() async throws {
        let original = entry(a, status: .present)
        let open = entry(b)
        var closed = original
        closed.sessions[0].endedAt = kioskScope.day.addingTimeInterval(20 * 3600)
        let roster = try await loadedKiosk([original, open])
        let selection = [a: original, b: open]
        XCTAssertNil(kioskSelectionClosureNotice(selection, entries: roster.entries))

        _ = try await roster.load(currentScope: { kioskScope }, fetchEntries: { [closed, open] })
        XCTAssertNotNil(kioskSelectionClosureNotice(selection, entries: roster.entries))
        XCTAssertNil(kioskSelectionClosureNotice([b: open], entries: roster.entries))
        do {
            try await roster.save(original, currentScope: { kioskScope }) { _ in
                XCTFail("A prompt opened before closure must not write")
                return nil
            }
            XCTFail("Expected a stale card")
        } catch KioskAttendanceError.staleCard {}

        var mixed = closed
        mixed.sessions.append(KioskSession(id: UUID(), scheduleTime: nil, startedAt: nil))
        for card in [closed, mixed] {
            for action: KioskAttendanceWrite.Action in [.signIn, .mark(.present), .mark(.absent), .mark(.late), .clear] {
                XCTAssertThrowsError(try KioskAttendanceWrite(entry: card, action: action))
            }
        }
        try await roster.save(closed, currentScope: { kioskScope }) { card in
            let times = try await card.recordDismissals { session, student in
                dismissal(studentId: student, sessionId: session, dismissedAt: kioskScope.day, safelyHomeAt: nil)
            }
            return .dismissal(times)
        }
        XCTAssertTrue(roster.entries[0].isDismissed)
        XCTAssertEqual(roster.entries[0].status, .present)
        XCTAssertTrue(roster.entries[0].hasEndedSession)
    }

    func testKioskDismissalWritesOnlyAttendedSessionsOnceInClassOrder() async throws {
        let statuses: [AttendanceStatus?] = [.absent, .present, nil, .late]
        let slots = statuses.map { KioskSession(id: UUID(), scheduleTime: nil, startedAt: nil, mark: testMark($0)) }
        var card = entry(a, status: .late)
        card.sessions = slots
        card.sessions.append(card.sessions[1])
        var calls: [UUID] = []
        let dates = try await card.recordDismissals { session, student in
            XCTAssertEqual(student, a)
            calls.append(session)
            return dismissal(studentId: student, sessionId: session, dismissedAt: kioskScope.day, safelyHomeAt: nil)
        }
        XCTAssertEqual(calls, [slots[1].id, slots[3].id])
        XCTAssertEqual(Set(dates.keys), Set(calls))
        card.dismissedAt = kioskScope.day
        for blocked in [card, entry(b, status: .absent)] {
            let result = try await blocked.recordDismissals { _, _ in
                XCTFail("Already dismissed and absent students must not trigger another notification")
                throw CancellationError()
            }
            XCTAssertTrue(result.isEmpty)
        }
    }

    @MainActor
    func testKioskOverridesAndClearChangeDismissalEligibilityAcrossSessions() async throws {
        var card = entry(a, status: .present)
        card.sessions.append(KioskSession(id: UUID(), scheduleTime: nil, startedAt: nil, mark: testMark(.absent)))
        let roster = try await loadedKiosk([card])
        for status: AttendanceStatus? in [.late, .absent, .present, nil] {
            try await roster.save(roster.entries[0], currentScope: { kioskScope }) { target in
                .attendance(marked(target, status))
            }
            XCTAssertEqual(roster.entries[0].sessions.map(\.status), [status, status])
            let dates = try await roster.entries[0].recordDismissals { session, student in
                dismissal(studentId: student, sessionId: session, dismissedAt: kioskScope.day, safelyHomeAt: nil)
            }
            XCTAssertEqual(dates.count, status == .present || status == .late ? 2 : 0)
        }
    }

    @MainActor
    func testKioskSignInDuringRefreshNeverMarksAddedSessionOrDismissesRemovedOne() async throws {
        var card = entry(a)
        let removed = KioskSession(id: UUID(), scheduleTime: nil, startedAt: nil)
        card.sessions.append(removed)
        let roster = try await loadedKiosk([card])
        var refreshed = entry(a)
        refreshed.sessions.append(KioskSession(id: UUID(), scheduleTime: nil, startedAt: nil, mark: testMark(.absent)))
        try await roster.save(card, currentScope: { kioskScope }) { target in
            _ = try await roster.load(currentScope: { kioskScope }, fetchEntries: { [refreshed] })
            var signedIn = target.sessions
            signedIn[0].mark = testMark(.present)
            signedIn[1].mark = testMark(.late)
            return .attendance(signedIn)
        }
        XCTAssertEqual(roster.entries[0].status, .present)
        XCTAssertEqual(roster.entries[0].sessions.map(\.status), [.present, .absent])
        let times = try await roster.entries[0].recordDismissals { session, student in
            dismissal(studentId: student, sessionId: session, dismissedAt: kioskScope.day, safelyHomeAt: nil)
        }
        XCTAssertEqual(times, [kioskSession.id: kioskScope.day])
    }

    @MainActor
    func testKioskDismissalSaveDoesNotFollowStudentIntoAnotherSession() async throws {
        let removed = KioskSession(id: UUID(), scheduleTime: nil, startedAt: nil, mark: testMark(.present))
        var card = entry(a, status: .absent)
        card.sessions.append(removed)
        card.status = .present
        let roster = try await loadedKiosk([card])
        _ = try await roster.load(currentScope: { kioskScope }, fetchEntries: {
            try await roster.save(card, currentScope: { kioskScope }) { _ in .dismissal([removed.id: kioskScope.day]) }
            var other = entry(b, status: .present)
            other.sessions = [removed]
            return [entry(a, status: .absent), other]
        })
        XCTAssertEqual(roster.entries.map(\.dismissedAt), [nil, nil])
    }

    @MainActor
    func testBulkAttendanceKeepsStaleCardAndSavesUnchangedSelection() async throws {
        let original = entry(a), other = entry(b)
        let selected = [a: original, b: other]
        let roster = try await loadedKiosk([original, other])
        let changed = entry(a, status: .late)
        _ = try await roster.load(currentScope: { kioskScope }, fetchEntries: { [changed, other] })

        var writes: [UUID] = []
        let failed = await roster.saveBulk(Array(selected.values), currentScope: { self.kioskScope }) { card in
            writes.append(card.studentId)
            return .attendance(self.marked(card, .present))
        }
        XCTAssertEqual(writes, [b])
        XCTAssertEqual(failed, [a])
        XCTAssertEqual(roster.entries.map(\.status), [.late, .present])
        XCTAssertTrue(roster.pendingIds.isEmpty)

        let remaining = selected.filter { failed.contains($0.key) }
        let retry = await roster.saveBulk(Array(remaining.values), currentScope: { self.kioskScope }) { _ in
            XCTFail("Retrying must not adopt the new revision without reselection")
            return nil
        }
        XCTAssertEqual(retry, [a])
        let confirmed = await roster.saveBulk([changed], currentScope: { self.kioskScope }) { card in
            return .attendance(self.marked(card, .present))
        }
        XCTAssertTrue(confirmed.isEmpty)
        XCTAssertEqual(roster.entries.map(\.status), [.present, .present])
    }

    @MainActor
    func testBulkAttendanceKeepsUnconfirmedWritesAndRejectsRevokedAccess() async throws {
        let cards = [entry(a), entry(b), entry(c)]
        let roster = try await loadedKiosk(cards)
        let failed = await roster.saveBulk(cards, currentScope: { self.kioskScope }) { card in
            if card.studentId == self.a { throw URLError(.timedOut) }
            if card.studentId == self.b { return nil }
            return .attendance(self.marked(card, .late))
        }
        XCTAssertEqual(failed, [a, b])
        XCTAssertEqual(roster.entries.map(\.status), [nil, nil, .late])
        XCTAssertTrue(roster.pendingIds.isEmpty)

        let rejected = await roster.saveBulk(roster.entries, currentScope: { nil }) { _ in
            XCTFail("A locked kiosk must not submit the selection")
            return nil
        }
        XCTAssertEqual(rejected, [a, b, c])
    }

    @MainActor
    func testBulkDismissalCountsOnlyCurrentAttendingCardsAwaitingDismissal() async throws {
        var present = entry(a, status: .present)
        present.sessions[0].endedAt = kioskScope.day
        let late = entry(b, status: .late)
        let absent = entry(c, status: .absent)
        let waiting = entry(UUID())
        let dismissed = entry(UUID(), status: .late, dismissedAt: kioskScope.day)
        let changed = entry(UUID(), status: .present)
        let removed = entry(UUID(), status: .present)
        let cards = [present, late, absent, waiting, dismissed, changed, removed]
        let selection = Dictionary(uniqueKeysWithValues: cards.map { ($0.studentId, $0) })
        let current = [present, late, absent, waiting, dismissed, entry(changed.studentId, status: .late)]
        let roster = try await loadedKiosk(current)
        let plan = KioskDismissalPlan(selected: selection, entries: roster.entries)
        XCTAssertEqual(plan.eligible.map(\.studentId), [a, b])
        XCTAssertEqual(plan.skipped, 5)

        var calls: [UUID] = []
        let failed = await roster.dismiss(plan, currentScope: { self.kioskScope }) { session, student in
            calls.append(student)
            return self.dismissal(studentId: student, sessionId: session, dismissedAt: self.kioskScope.day, safelyHomeAt: nil)
        }
        XCTAssertTrue(failed.isEmpty)
        XCTAssertEqual(Set(calls), [a, b])
        XCTAssertEqual(calls.count, 2)
        XCTAssertEqual(roster.entries.map(\.isDismissed), [true, true, false, false, true, false])
        XCTAssertEqual(roster.entries.map(\.status), current.map(\.status))
    }

    @MainActor
    func testBulkDismissalKeepsFailedAndPartiallySavedStudentsForReview() async throws {
        var partial = entry(a, status: .late)
        partial.sessions.append(KioskSession(id: UUID(), scheduleTime: nil, startedAt: nil, mark: testMark(.present)))
        let cards = [partial, entry(b, status: .late), entry(c, status: .present)]
        let roster = try await loadedKiosk(cards)
        let selected = Dictionary(uniqueKeysWithValues: cards.map { ($0.studentId, $0) })
        let plan = KioskDismissalPlan(selected: selected, entries: roster.entries)
        let failed = await roster.dismiss(plan, currentScope: { self.kioskScope }) { session, student in
            guard student != self.b && session == self.kioskSession.id else { throw URLError(.timedOut) }
            return self.dismissal(studentId: student, sessionId: session, dismissedAt: self.kioskScope.day, safelyHomeAt: nil)
        }
        XCTAssertTrue(roster.pendingIds.isEmpty)
        XCTAssertEqual(roster.entries.map(\.isDismissed), [false, false, true])
        var refreshed = roster.entries
        refreshed[0].sessions[0].dismissedAt = kioskScope.day
        refreshed[0].updateSummary()
        _ = try await roster.load(currentScope: { kioskScope }, fetchEntries: { refreshed })
        let remaining = selected.filter { failed.contains($0.key) }
        XCTAssertEqual(Set(remaining.keys), [a, b])
        XCTAssertTrue(roster.entries[0].isDismissed)
        XCTAssertEqual(KioskDismissalPlan(selected: remaining, entries: roster.entries).eligible.map(\.studentId), [b])
        XCTAssertEqual(roster.entries.map(\.status), cards.map(\.status))
    }

    @MainActor
    func testBulkDismissalRechecksAuthorizationBetweenSessions() async throws {
        var card = entry(a, status: .late)
        card.sessions.append(KioskSession(id: UUID(), scheduleTime: nil, startedAt: nil, mark: testMark(.present)))
        let roster = try await loadedKiosk([card])
        let plan = KioskDismissalPlan(selected: [a: card], entries: roster.entries)
        var scope: KioskRoster.Scope? = kioskScope
        var calls = 0
        let failed = await roster.dismiss(plan, currentScope: { scope }) { session, student in
            calls += 1
            scope = nil
            return self.dismissal(studentId: student, sessionId: session, dismissedAt: self.kioskScope.day, safelyHomeAt: nil)
        }
        XCTAssertEqual(calls, 1)
        XCTAssertEqual(failed, [a])
        XCTAssertFalse(roster.entries[0].isDismissed)
        XCTAssertTrue(roster.pendingIds.isEmpty)
        scope = KioskRoster.Scope(owner: UUID(), date: kioskScope.day)
        let rejected = await roster.dismiss(plan, currentScope: { scope }) { _, _ in
            XCTFail("A selection must not follow the previous account")
            throw CancellationError()
        }
        XCTAssertEqual(rejected, [a])
    }

    @MainActor
    func testKioskPartialDismissalFailureSurfacesAndRefreshAllowsUndoEvenAfterAttendanceChanges() async throws {
        var card = entry(a, status: .present)
        card.sessions.append(KioskSession(id: UUID(), scheduleTime: nil, startedAt: nil, mark: testMark(.late)))
        card.status = .late
        let roster = try await loadedKiosk([card])
        let committed = dismissal(studentId: a, sessionId: kioskSession.id, dismissedAt: kioskScope.day, safelyHomeAt: nil)
        do {
            try await roster.save(card, currentScope: { kioskScope }) { target in
                .dismissal(try await target.recordDismissals { session, _ in
                    guard session == kioskSession.id else { throw URLError(.timedOut) }
                    return committed
                })
            }
            XCTFail("Expected a partial dismissal failure")
        } catch let error as URLError {
            XCTAssertEqual(error.code, .timedOut)
        }
        XCTAssertTrue(roster.pendingIds.isEmpty)
        XCTAssertFalse(roster.entries[0].isDismissed)
        _ = try await roster.load(currentScope: { kioskScope }, fetchEntries: {
            [entry(a, status: .absent, dismissedAt: committed.dismissedAt)]
        })
        XCTAssertTrue(roster.entries[0].isDismissed)
        XCTAssertFalse(kioskActionRequiresUndo(.undoDismissal, for: roster.entries[0]))
        try await roster.save(roster.entries[0], currentScope: { kioskScope }) { _ in .dismissal([:]) }
        XCTAssertFalse(roster.entries[0].isDismissed)
        XCTAssertFalse(kioskActionRequiresUndo(.clearAttendance, for: roster.entries[0]))
    }

    @MainActor
    func testKioskSaveFinishingDuringRosterReadSurvivesOnlyThatRefresh() async throws {
        let first = entry(a)
        let roster = try await loadedKiosk([first, entry(b)])
        let dismissalTime = kioskScope.day.addingTimeInterval(55_000)
        var stale = entry(a, dismissedAt: dismissalTime)
        stale.sessions[0].endedAt = dismissalTime
        let added = KioskSession(id: UUID(), scheduleTime: "20:00", startedAt: nil)
        stale.sessions.append(added)
        stale.avatarUrl = "updated"
        let counts = try await roster.load(currentScope: { kioskScope }, fetchEntries: {
            try await roster.save(first, currentScope: { kioskScope }) { .attendance(marked($0, .late)) }
            XCTAssertTrue(roster.pendingIds.isEmpty)
            return [stale, entry(b, status: .present)]
        })
        XCTAssertEqual(counts?.classCount, 2)
        XCTAssertEqual(counts?.entryCount, 2)
        XCTAssertEqual(roster.entries.map(\.status), [.late, .present])
        XCTAssertNotNil(roster.entries[0].markedAt)
        XCTAssertEqual(roster.entries[0].sessions.map(\.id), [kioskSession.id, added.id])
        XCTAssertEqual(roster.entries[0].sessions.map(\.status), [.late, nil])
        XCTAssertEqual(roster.entries[0].sessions[0].endedAt, dismissalTime)
        XCTAssertEqual(roster.entries[0].avatarUrl, "updated")
        XCTAssertEqual(roster.entries[0].dismissedAt, dismissalTime)

        _ = try await roster.load(currentScope: { kioskScope }, fetchEntries: { [first] })
        XCTAssertNil(roster.entries[0].status)
        XCTAssertNil(roster.entries[0].dismissedAt)
    }

    @MainActor
    func testKioskFailedRefreshKeepsAttendanceAndDismissalsTogether() async throws {
        let card = entry(a, status: .present, dismissedAt: kioskScope.day.addingTimeInterval(55_000))
        let roster = try await loadedKiosk([card])
        do {
            _ = try await roster.load(currentScope: { kioskScope }, fetchEntries: {
                throw URLError(.notConnectedToInternet)
            })
            XCTFail("Expected a roster fetch failure")
        } catch let error as URLError {
            XCTAssertEqual(error.code, .notConnectedToInternet)
        }
        XCTAssertFalse(roster.isLoading)
        XCTAssertEqual(roster.entries.map(\.status), [.present])
        XCTAssertEqual(roster.entries.first?.dismissedAt, card.dismissedAt)
    }

    @MainActor
    func testKioskWritesDuringRefreshPreserveClearsReasonsAndUndos() async throws {
        let time = kioskScope.day.addingTimeInterval(55_000)
        let dismissed = entry(a, status: .present, dismissedAt: time)
        let second = entry(b, status: .absent)
        let third = entry(c, status: .late)
        let roster = try await loadedKiosk([dismissed, second, third])
        _ = try await roster.load(currentScope: { kioskScope }, fetchEntries: {
            try await roster.save(dismissed, currentScope: { kioskScope }) { _ in .dismissal([:]) }
            try await roster.save(second, currentScope: { kioskScope }) { .attendance(marked($0, nil)) }
            try await roster.save(third, currentScope: { kioskScope }) { .attendance(marked($0, .late, reason: "bus")) }
            try await roster.save(roster.entries[2], currentScope: { kioskScope }) { _ in .dismissal([kioskSession.id: time]) }
            return [entry(a, status: .late, dismissedAt: time), second, third]
        })
        XCTAssertEqual(roster.entries.map(\.status), [.late, nil, .late])
        XCTAssertEqual(roster.entries.map(\.dismissedAt), [nil, nil, time])
        XCTAssertNil(roster.entries[1].markedAt)
        XCTAssertEqual(roster.entries[2].lateReason, "bus")
    }

    @MainActor
    func testKioskSaveStartingBeforeRefreshAndFinishingAfterIt() async throws {
        let original = entry(a)
        let roster = try await loadedKiosk([original])
        try await roster.save(original, currentScope: { kioskScope }) { _ in
            _ = try await roster.load(currentScope: { kioskScope }, fetchEntries: {
                [entry(a, status: .present)]
            })
            XCTAssertTrue(roster.pendingIds.contains(a))
            XCTAssertNil(roster.entries[0].status)
            return .attendance(marked(original, .absent, informed: false))
        }
        XCTAssertEqual(roster.entries[0].status, .absent)
        XCTAssertEqual(roster.entries[0].absenceInformed, false)
        XCTAssertTrue(roster.pendingIds.isEmpty)
    }

    @MainActor
    func testKioskFailedSaveDoesNotHideAnotherDevicesMark() async throws {
        let original = entry(a)
        let roster = try await loadedKiosk([original])
        _ = try await roster.load(currentScope: { kioskScope }, fetchEntries: {
            do {
                try await roster.save(original, currentScope: { kioskScope }) { _ in
                    throw URLError(.timedOut)
                }
                XCTFail("Expected a save failure")
            } catch let error as URLError {
                XCTAssertEqual(error.code, .timedOut)
            }
            return [entry(a, status: .present)]
        })
        XCTAssertEqual(roster.entries.first?.status, .present)
        XCTAssertTrue(roster.pendingIds.isEmpty)
    }

    @MainActor
    func testKioskDoesNotApplyOldSessionWritesToReplacementEnrollment() async throws {
        let original = entry(a)
        let roster = try await loadedKiosk([original])
        var replacement = entry(a)
        replacement.sessions = [KioskSession(id: UUID(), scheduleTime: nil, startedAt: nil)]
        _ = try await roster.load(currentScope: { kioskScope }, fetchEntries: {
            try await roster.save(original, currentScope: { kioskScope }) { .attendance(marked($0, .present)) }
            return [replacement]
        })
        XCTAssertNil(roster.entries[0].status)
        XCTAssertEqual(roster.entries[0].sessions.first?.id, replacement.sessions.first?.id)
        do {
            try await roster.save(original, currentScope: { kioskScope }) { _ in
                XCTFail("An obsolete card cannot mark a different session")
                return nil
            }
            XCTFail("Expected a stale card")
        } catch KioskAttendanceError.staleCard {}
        XCTAssertTrue(roster.pendingIds.isEmpty)
    }

    @MainActor
    func testKioskOverlappingLoadsOnlyPublishNewestAndNeverCarrySavesAcrossScopes() async throws {
        let card = entry(a)
        let nextDay = KioskRoster.Scope(
            owner: kioskScope.owner, date: ISO8601DateFormatter().date(from: "2026-07-01T16:00:00Z")!)
        XCTAssertNotEqual(nextDay, kioskScope, "Midnight in Singapore starts a fresh roster")
        for next in [kioskScope, nextDay, KioskRoster.Scope(owner: UUID(), date: kioskScope.day)] {
            var scope = kioskScope
            let roster = try await loadedKiosk([card])
            let superseded = try await roster.load(currentScope: { scope }, fetchEntries: {
                try await roster.save(card, currentScope: { scope }) { _ in
                    scope = next
                    _ = try await roster.load(currentScope: { scope }, fetchEntries: {
                        [entry(a, status: .present)]
                    })
                    return .attendance(marked(card, .late))
                }
                return [card]
            })
            XCTAssertNil(superseded)
            XCTAssertEqual(roster.entries.first?.status, next == kioskScope ? .late : .present)
            XCTAssertTrue(roster.pendingIds.isEmpty)
            XCTAssertFalse(roster.isLoading)
        }
    }

    // MARK: - Student-facing chrome

    func testErrorAlertIsAdminOnly() {
        XCTAssertTrue(shouldPresentKioskErrorAlert(isAdminMode: true))
        XCTAssertFalse(shouldPresentKioskErrorAlert(isAdminMode: false))
    }

    func testSearchBarIsAdminOnlyAndHiddenInSelection() {
        XCTAssertTrue(shouldShowKioskSearchBar(isAdminMode: true, isSelectionMode: false))
        XCTAssertFalse(shouldShowKioskSearchBar(isAdminMode: true, isSelectionMode: true))
        XCTAssertFalse(shouldShowKioskSearchBar(isAdminMode: false, isSelectionMode: false))
        XCTAssertFalse(shouldShowKioskSearchBar(isAdminMode: false, isSelectionMode: true))
    }

    func testKidSafeCopyDoesNotIncludeServerErrorText() {
        XCTAssertEqual(
            kioskOfflineBannerText,
            "No internet — use the paper sheet. Taps will not save."
        )
        XCTAssertFalse(kioskStudentFacingActionFailureNotice.localizedCaseInsensitiveContains("postgrest"))
        XCTAssertFalse(kioskStudentFacingActionFailureNotice.localizedCaseInsensitiveContains("error"))
        XCTAssertFalse(kioskStudentFacingRefreshFailureNotice.localizedCaseInsensitiveContains("postgrest"))
    }

    func testArrivalStationRoleDoesNotOpenTutorShell() {
        XCTAssertEqual(signedInDestination(forRole: "admin"), .admin)
        XCTAssertEqual(signedInDestination(forRole: "parent"), .parent)
        XCTAssertEqual(signedInDestination(forRole: "arrival_station"), .arrivalStation)
        XCTAssertEqual(signedInDestination(forRole: "tutor"), .tutor)
        XCTAssertEqual(signedInDestination(forRole: nil), .tutor)
        XCTAssertEqual(signedInDestination(forRole: "unknown"), .tutor)
    }

    func testKioskDismissalsUseDistinctSessionsAndPreservePendingCards() {
        let morning = KioskSession(id: UUID(), scheduleTime: nil, startedAt: nil)
        let evening = KioskSession(id: UUID(), scheduleTime: nil, startedAt: nil)
        var cards = (0..<120).map { index in
            var card = entry(UUID(), name: "Test", status: .present)
            card.sessions = index.isMultiple(of: 2) ? [morning, evening] : [evening]
            return card
        }
        let original = Date(timeIntervalSince1970: 1_700_000_000)
        cards[0].dismissedAt = original
        cards[0].sessions[0].dismissedAt = original
        let refreshed = original.addingTimeInterval(90)
        var remote = cards
        for index in remote.indices.prefix(100) {
            let last = remote[index].sessions.count - 1
            remote[index].sessions[last].dismissedAt = refreshed
            remote[index].dismissedAt = refreshed
        }
        XCTAssertEqual(kioskSessionIds(cards), [morning.id, evening.id])
        let updated = mergeKioskEntriesPreservingPending(
            local: cards, remote: remote, pendingIds: [cards[0].studentId])
        XCTAssertEqual(updated.map(\.studentId), cards.map(\.studentId))
        XCTAssertEqual(updated[0].dismissedAt, original)
        XCTAssertEqual(updated.filter { $0.dismissedAt == refreshed }.count, 99)
        XCTAssertNil(updated.last?.dismissedAt)
    }

    private func testMark(_ status: AttendanceStatus?, informed: Bool? = nil, reason: String? = nil) -> KioskMark? {
        status.map {
            KioskMark(status: $0, markedAt: kioskScope.day.addingTimeInterval(19 * 3600),
                      observedMarkedAtRaw: "2026-07-01T11:00:00Z", absenceInformed: informed, lateReason: reason)
        }
    }

    private func marked(
        _ entry: KioskEntry, _ status: AttendanceStatus?, informed: Bool? = nil, reason: String? = nil
    ) -> [KioskSession] {
        var sessions = entry.sessions
        for i in sessions.indices { sessions[i].mark = testMark(status, informed: informed, reason: reason) }
        return sessions
    }

    private func entry(
        _ id: UUID, name: String = "Test", status: AttendanceStatus? = nil, dismissedAt: Date? = nil
    ) -> KioskEntry {
        var slot = kioskSession
        slot.mark = testMark(status)
        slot.dismissedAt = dismissedAt
        var card = KioskEntry(studentId: id, fullName: name, sessions: [slot], ownerUserId: kioskScope.owner)
        card.updateSummary()
        return card
    }
}

final class AuthRecoveryTests: XCTestCase {
    func testUnlockCompletionCannotCrossAnAccountChange() throws {
        var access = DeviceAccess()
        let first = access.sessionID
        let old = try XCTUnwrap(access.beginUnlock(for: first))
        access = DeviceAccess()
        XCTAssertNil(access.beginUnlock(for: first))
        let next = try XCTUnwrap(access.beginUnlock(for: access.sessionID))
        access.finishUnlock(old, granted: true)
        XCTAssertFalse(access.isUnlocked)
        XCTAssertEqual(access.attempt, next)
        access.finishUnlock(next, granted: false)
        XCTAssertFalse(access.isUnlocked)
    }

    func testBackgroundCancelsUnlockAndAllowsOneRetry() throws {
        var access = DeviceAccess()
        let session = access.sessionID
        let stale = try XCTUnwrap(access.beginUnlock(for: session))
        XCTAssertNil(access.beginUnlock(for: session))
        access.lock()
        access.finishUnlock(stale, granted: true)
        XCTAssertFalse(access.isUnlocked)
        let retry = try XCTUnwrap(access.beginUnlock(for: session))
        access.finishUnlock(retry, granted: true)
        access.finishUnlock(stale, granted: false)
        XCTAssertTrue(access.isUnlocked)
        XCTAssertNil(access.beginUnlock(for: session))
        access.lock()
        XCTAssertFalse(access.isUnlocked)
    }

    @MainActor
    func testFailedInitialRefreshPreservesQueueAndRequiresVerification() {
        let owner = UUID()
        XCTAssertEqual(AuthManager.sessionAction(.initialSession, eventOwner: nil,
                                                storedOwner: owner, activeOwner: nil), .verify(owner))
        XCTAssertEqual(AuthManager.sessionAction(.initialSession, eventOwner: nil,
                                                storedOwner: nil, activeOwner: nil), .pause)
        XCTAssertEqual(AuthManager.sessionAction(.signedOut, eventOwner: nil,
                                                storedOwner: nil, activeOwner: owner), .signOut)
    }

    @MainActor
    func testLateRefreshCannotRestoreSignedOutOrReplacedAccount() {
        let owner = UUID()
        let next = UUID()
        XCTAssertEqual(AuthManager.sessionAction(.tokenRefreshed, eventOwner: owner,
                                                storedOwner: owner, activeOwner: nil), .ignore)
        XCTAssertEqual(AuthManager.sessionAction(.initialSession, eventOwner: owner,
                                                storedOwner: next, activeOwner: next), .ignore)
        XCTAssertEqual(AuthManager.sessionAction(.signedIn, eventOwner: next,
                                                storedOwner: next, activeOwner: owner), .verify(next))
    }

    @MainActor
    func testUnavailableProfileStaysLockedUntilValidRetry() {
        let owner = UUID()
        guard case .retry = AuthManager.profileAction(nil, for: owner) else {
            return XCTFail("A failed lookup must preserve pending attendance and keep access locked")
        }
        let tutor = Profile(id: owner, fullName: "Test", role: "tutor", phone: nil)
        guard case .allow(let profile) = AuthManager.profileAction([tutor], for: owner) else {
            return XCTFail("A successful retry should restore the verified account")
        }
        XCTAssertEqual(profile.id, owner)
        XCTAssertEqual(profile.role, "tutor")
    }

    @MainActor
    func testConfirmedMissingForeignOrRevokedProfileSignsOut() {
        let owner = UUID()
        let revoked = Profile(id: owner, fullName: "Test", role: "revoked", phone: nil)
        let foreign = Profile(id: UUID(), fullName: "Test", role: "admin", phone: nil)
        for profiles in [[], [revoked], [foreign]] {
            guard case .signOut = AuthManager.profileAction(profiles, for: owner) else {
                return XCTFail("A rejected profile must end the session")
            }
        }
    }
}

final class RosterReplayTests: XCTestCase {
    func testAcknowledgementRequiresFreshRosterEvenWhenFirstReloadFails() {
        let session = UUID()
        let queued = PendingAttendanceRecord(
            ownerUserId: UUID(), sessionId: session, studentId: UUID(), status: .late,
            notes: nil, absenceInformed: nil, clientMutationId: "old", markedAt: Date(), isSynced: false)
        var student = RosterEntry(
            studentId: queued.studentId, fullName: "Test", status: .present,
            markedAt: Date(), absenceInformed: nil, avatarUrl: nil)
        var roster = RosterSnapshot()
        let initial = roster.beginRequest()
        XCTAssertTrue(roster.install([student], revision: initial))
        roster.acknowledgeReplay([queued], sessionId: UUID())
        XCTAssertFalse(roster.requiresReload)
        XCTAssertEqual(roster.entries.count, 1)

        let stale = roster.beginRequest()
        roster.acknowledgeReplay([queued], sessionId: session)
        XCTAssertTrue(roster.entries.isEmpty)
        XCTAssertFalse(roster.install([student], revision: stale))
        let failed = roster.beginRequest()
        XCTAssertTrue(roster.requiresReload)
        let retry = roster.beginRequest()
        XCTAssertFalse(roster.install([student], revision: failed))
        XCTAssertTrue(roster.requiresReload)

        student.status = .absent
        XCTAssertTrue(roster.install([student], revision: retry))
        XCTAssertFalse(roster.requiresReload)
        XCTAssertEqual(roster.entries.first?.status, .absent)
    }

    @MainActor
    func testUnavailableKeyBlocksWritesAndPreservesEncryptedMarksUntilReopen() throws {
        let defaults = try queueDefaults()
        let key = SymmetricKey(size: .bits256)
        let owner = UUID(), session = UUID(), student = UUID()
        let locked = PendingAttendanceStore(testDefaults: defaults, encryptionKey: nil)
        locked.activateOwner(owner)
        XCTAssertFalse(locked.mayHaveUnsyncedMarks)
        XCTAssertFalse(locked.add(ownerUserId: owner, sessionId: session, studentId: student,
                                  status: .late, notes: nil, observedMarkedAt: nil))
        XCTAssertNil(defaults.object(forKey: "pendingAttendance"))

        let writer = PendingAttendanceStore(testDefaults: defaults, encryptionKey: key)
        writer.activateOwner(owner)
        XCTAssertTrue(writer.add(ownerUserId: owner, sessionId: session, studentId: student,
                                 status: .present, notes: nil, observedMarkedAt: nil))
        let saved = try XCTUnwrap(defaults.data(forKey: "pendingAttendance"))
        let plaintext = try PendingAttendanceQueueCipher.open(saved, using: key)
        let record = try XCTUnwrap(PendingAttendanceQueueCodec.decode(plaintext, expectedOwnerUserId: owner)?.first)

        locked.activateOwner(owner)
        XCTAssertTrue(locked.mayHaveUnsyncedMarks)
        XCTAssertThrowsError(try locked.checkSessionEnd(ownerUserId: owner, sessionId: session)) { error in
            XCTAssertEqual(error as? PendingAttendanceStore.SessionEndBlocked, .unavailable)
        }
        XCTAssertFalse(locked.add(ownerUserId: owner, sessionId: session, studentId: student,
                                  status: .late, notes: nil, observedMarkedAt: nil))
        locked.markSynced(ownerUserId: owner, clientMutationIds: [record.clientMutationId])
        XCTAssertEqual(defaults.data(forKey: "pendingAttendance"), saved)

        let reopened = PendingAttendanceStore(testDefaults: defaults, encryptionKey: key)
        reopened.activateOwner(owner)
        XCTAssertEqual(reopened.allPending(ownerUserId: owner).map(\.clientMutationId), [record.clientMutationId])
        XCTAssertEqual(reopened.marks(ownerUserId: owner, sessionId: session).byStudent[student]?.status, .present)
    }

    @MainActor
    func testUnreadableQueueCannotBeOverwrittenOrTreatedAsSafeToEnd() throws {
        let defaults = try queueDefaults()
        let store = PendingAttendanceStore(testDefaults: defaults, encryptionKey: SymmetricKey(size: .bits256))
        let owner = UUID(), session = UUID()
        let unreadable = Data([1, 0, 0])
        defaults.set(unreadable, forKey: "pendingAttendance")
        store.activateOwner(owner)
        XCTAssertThrowsError(try store.checkSessionEnd(ownerUserId: owner, sessionId: session))
        XCTAssertFalse(store.add(ownerUserId: owner, sessionId: session, studentId: UUID(),
                                 status: .late, notes: nil, observedMarkedAt: nil))
        store.markSynced(ownerUserId: owner, clientMutationIds: ["unknown"])
        XCTAssertEqual(defaults.data(forKey: "pendingAttendance"), unreadable)
    }

    @MainActor
    func testProjectedMarksFollowCorrectionsAcknowledgementsAndOwnerChanges() throws {
        let store = try queueStore()
        let owner = UUID(), session = UUID(), student = UUID(), other = UUID()
        store.activateOwner(owner)
        try store.checkSessionEnd(ownerUserId: owner, sessionId: session)
        XCTAssertThrowsError(try store.checkSessionEnd(ownerUserId: other, sessionId: session))
        XCTAssertTrue(store.add(ownerUserId: owner, sessionId: session, studentId: student,
                                status: .late, notes: nil, observedMarkedAt: nil))
        store.pause()
        XCTAssertNil(store.activeOwnerUserId)
        XCTAssertFalse(store.marks(ownerUserId: owner, sessionId: session).hasPending)
        XCTAssertThrowsError(try store.checkSessionEnd(ownerUserId: owner, sessionId: session))
        store.activateOwner(owner)
        XCTAssertThrowsError(try store.checkSessionEnd(ownerUserId: owner, sessionId: session))
        try store.checkSessionEnd(ownerUserId: owner, sessionId: UUID())
        let old = try XCTUnwrap(store.allPending(ownerUserId: owner).first)
        XCTAssertEqual(store.marks(ownerUserId: owner, sessionId: session).byStudent[student]?.status, .late)
        XCTAssertFalse(store.marks(ownerUserId: other, sessionId: session).hasPending)
        store.quarantine(ownerUserId: owner, clientMutationId: old.clientMutationId)
        XCTAssertThrowsError(try store.checkSessionEnd(ownerUserId: owner, sessionId: session))
        XCTAssertTrue(store.marks(ownerUserId: owner, sessionId: UUID()).needsReconciliation)

        XCTAssertTrue(store.add(ownerUserId: owner, sessionId: session, studentId: student,
                                status: nil, notes: nil, observedMarkedAt: nil))
        store.markSynced(ownerUserId: owner, clientMutationIds: [old.clientMutationId])
        XCTAssertThrowsError(try store.checkSessionEnd(ownerUserId: owner, sessionId: session))
        let newer = store.marks(ownerUserId: owner, sessionId: session)
        XCTAssertFalse(newer.needsReconciliation)
        XCTAssertNil(try XCTUnwrap(newer.byStudent[student]).status)
        let clear = try XCTUnwrap(store.allPending(ownerUserId: owner).first)
        XCTAssertTrue(store.mayHaveUnsyncedMarks)
        store.markSynced(ownerUserId: owner, clientMutationIds: [clear.clientMutationId])
        XCTAssertFalse(store.mayHaveUnsyncedMarks)
        try store.checkSessionEnd(ownerUserId: owner, sessionId: session)
        XCTAssertFalse(store.marks(ownerUserId: owner, sessionId: session).hasPending)

        XCTAssertTrue(store.add(ownerUserId: owner, sessionId: session, studentId: student,
                                status: .present, notes: nil, observedMarkedAt: nil))
        store.activateOwner(other)
        XCTAssertFalse(store.marks(ownerUserId: owner, sessionId: session).hasPending)
        XCTAssertFalse(store.marks(ownerUserId: other, sessionId: session).hasPending)
        try store.checkSessionEnd(ownerUserId: other, sessionId: session)
        store.activateOwner(owner)
        XCTAssertTrue(store.allPending(ownerUserId: owner).isEmpty)
    }
}
