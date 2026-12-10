import CryptoKit
import XCTest
@testable import TAVAttendance

/// On-device demo mode: the demo email switches every read/write to the local
/// seeded store and nothing reaches Supabase.
final class DemoModeTests: XCTestCase {
    /// Monday 19 Oct 2026, 10:00 Singapore time.
    private let fixedNow = Date(timeIntervalSince1970: 1_792_375_200)

    override func setUp() {
        super.setUp()
        DemoMode.setActive(false, persist: false)
        DemoNetworkGuard.resetBlockedRequestCount()
    }

    override func tearDown() {
        DemoMode.setActive(false, persist: false)
        UserDefaults.standard.removeObject(forKey: "tava.demoMode.active")
        DemoStore.shared.reset()
        super.tearDown()
    }

    func testOnlyTheDemoEmailEntersDemoModeCaseInsensitively() {
        XCTAssertEqual(DemoMode.demoEmail, "demo@thegoodcompanysg.dev")
        XCTAssertTrue(DemoMode.isDemoEmail("demo@thegoodcompanysg.dev"))
        XCTAssertTrue(DemoMode.isDemoEmail("  Demo@TheGoodCompanySG.dev "))
        XCTAssertFalse(DemoMode.isDemoEmail("edmund@thegoodcompanysg.dev"))
        XCTAssertFalse(DemoMode.isDemoEmail("demo@thegoodcompany.dev"))
        XCTAssertFalse(DemoMode.isDemoEmail("demo@thegoodcompanysg.dev.example.com"))
        XCTAssertFalse(DemoMode.isDemoEmail(""))
    }

    @MainActor
    func testDemoKioskAcceptsAnyFourDigitsAndKeepsRealSettingsUntouched() async throws {
        let keys = ["kioskPIN", "kioskLocked", "kioskFailedAttempts", "kioskLockoutUntil",
                    "kioskBiometricUnlock"]
        let realSettings = keys.map { UserDefaults.standard.object(forKey: $0) as? NSObject }
        let key = SymmetricKey(size: .bits256)
        let live = KioskPINStore { _ in key }
        let liveStore = KioskPINStore.current
        let realPIN = try await live.prepare("1234", salt: "fixture")
        let demo = KioskPINStore(isDemo: true) { _ in
            XCTFail("The demo must never request a Keychain key")
            return key
        }
        DemoMode.setActive(true, persist: false)
        DemoMode.resetKiosk()
        XCTAssertFalse(KioskPINStore.current === liveStore)

        XCTAssertTrue(DemoMode.kioskDefaults.bool(forKey: "kioskLocked"))
        let prepared = try await demo.prepare(realPIN, salt: "fixture")
        XCTAssertEqual(prepared, realPIN)
        let saved = try await demo.protect("9831", replacing: "0000", salt: "fixture")
        XCTAssertEqual(saved, "0000")
        let security = KioskSecurityState.shared
        let previousUnlock = security.unlockID
        security.isAdminUnlocked = true
        DemoMode.kioskDefaults.set(false, forKey: "kioskLocked")
        DemoMode.kioskDefaults.set(true, forKey: "kioskBiometricUnlock")
        security.replacePIN(with: saved)
        XCTAssertNotEqual(security.unlockID, previousUnlock)
        XCTAssertFalse(security.allowsAdminActions)
        XCTAssertTrue(DemoMode.kioskDefaults.bool(forKey: "kioskLocked"))
        XCTAssertFalse(DemoMode.kioskDefaults.bool(forKey: "kioskBiometricUnlock"))
        security.replacePIN(with: "")
        XCTAssertTrue(security.allowsAdminActions)
        XCTAssertFalse(DemoMode.kioskDefaults.bool(forKey: "kioskLocked"))
        try await demo.validateForBiometrics(saved)
        for pin in ["0853", "9999", "0000", "1234"] {
            for stored in [realPIN, ""] {
                let accepted = try await demo.matches(entered: pin, storedPIN: stored, salt: "fixture")
                XCTAssertTrue(accepted)
            }
        }
        for pin in ["", "085", "08530", "abcd"] {
            let accepted = try await demo.matches(entered: pin, storedPIN: realPIN, salt: "fixture")
            XCTAssertFalse(accepted)
        }
        DemoMode.kioskDefaults.set("changed-demo-pin", forKey: "kioskPIN")
        DemoMode.kioskDefaults.set(false, forKey: "kioskLocked")
        KioskSecurityState.shared.isAdminUnlocked = true
        DemoMode.setActive(false, persist: false)
        DemoMode.resetKiosk()

        XCTAssertTrue(KioskPINStore.current === liveStore)
        XCTAssertFalse(KioskSecurityState.shared.isAdminUnlocked)
        XCTAssertEqual(keys.map { UserDefaults.standard.object(forKey: $0) as? NSObject }, realSettings)
        let wrong = try await live.matches(entered: "0853", storedPIN: realPIN, salt: "fixture")
        let absent = try await live.matches(entered: "0853", storedPIN: "", salt: "fixture")
        let correct = try await live.matches(entered: "1234", storedPIN: realPIN, salt: "fixture")
        XCTAssertFalse(wrong)
        XCTAssertFalse(absent)
        XCTAssertTrue(correct)
    }

    func testSeedIsSafeAndComplete() {
        let data = DemoSeed.make(now: fixedNow)
        XCTAssertEqual(data.students.count, 24)
        XCTAssertEqual(data.classes.filter { $0.isStudySpace != true }.count, 4)
        XCTAssertEqual(data.classes.filter { $0.isStudySpace == true }.map(\.id), [AttendanceService.studySpaceClassId])
        XCTAssertFalse(data.sessions.isEmpty)
        XCTAssertFalse(data.attendance.isEmpty)
        XCTAssertFalse(data.results.isEmpty)
        XCTAssertFalse(data.resultSlips.isEmpty)
        XCTAssertFalse(data.messages.isEmpty)
        XCTAssertFalse(data.corrections.isEmpty)
        XCTAssertEqual(data.consents.count, data.students.count)
        XCTAssertTrue(data.profiles.contains { $0.role == "tutor" })
        XCTAssertTrue(data.profiles.contains { $0.role == "parent" })

        for name in ["Lauren Tan", "Brian Chew", "Agrim Singh", "Nick Chan"] {
            XCTAssertNotNil(data.students.first { $0.fullName == name }, "\(name) should be on the demo roster")
        }

        // Three-valued status only, absence_informed only on absent rows.
        XCTAssertTrue(data.attendance.allSatisfy { $0.status != .absent ? $0.absenceInformed == nil : true })

        // Today has an open session for every regular class.
        let today = AttendanceService.ymdFormatter.string(from: fixedNow)
        let todaySessions = data.sessions.filter { $0.sessionDate == today }
        XCTAssertEqual(todaySessions.count, 4)
        XCTAssertTrue(todaySessions.allSatisfy { $0.endedAt == nil })

        // IDs are stable and match web/lib/demo/seed.ts.
        XCTAssertEqual(DemoSeed.id(.student, 1).uuidString.lowercased(), "de000003-0000-4000-8000-000000000001")
        XCTAssertEqual(data.students.first { $0.fullName == "Nick Chan" }?.id, DemoSeed.id(.student, 1))
        XCTAssertEqual(DemoSeed.make(now: fixedNow).students.map(\.id), data.students.map(\.id))
    }

    func testReportsKeepArchivedTuitionAndExcludeStudySpace() throws {
        let store = DemoStore(now: { self.fixedNow })
        let student = DemoSeed.id(.student, 1)
        let classId = DemoSeed.id(.schoolClass, 1)
        let priorCount = store.snapshot.attendance.filter { $0.studentId == student }.count
        let day = try XCTUnwrap(AttendanceService.ymdFormatter.date(from: "2025-01-02"))
        let regular = try store.createRetrospectiveSession(
            classId: classId, sessionDate: "2025-01-02", topic: nil, notes: nil, subTutorId: nil)
        try store.markAttendance(sessionId: regular.id, studentId: student, status: .late)
        try store.deleteClass(id: classId)
        let study = try store.loadStudySpace().session
        try store.markAttendance(sessionId: study.id, studentId: student, status: .present)

        let rows = store.fetchAttendanceForExport(classId: classId, from: day, to: day)
        XCTAssertEqual(rows.map(\.sessionDate), ["2025-01-02"])
        XCTAssertEqual(rows.first?.markedAt, fixedNow)
        XCTAssertEqual(store.fetchClassPunctuality(classId: classId, dates: "2025-01-02"..."2025-01-02").lateCount, 1)
        XCTAssertTrue(store.fetchAttendanceForExport(classId: study.classId, from: day, to: fixedNow).isEmpty)
        let dates = AttendanceService.punctualityDates(through: fixedNow)
        XCTAssertEqual(store.fetchClassPunctuality(classId: study.classId, dates: dates).totalCount, 0)
        let bundle = try JSONSerialization.jsonObject(with: store.exportStudentPersonalData(id: student)) as? [String: Any]
        XCTAssertEqual(bundle?["attendance_count"] as? Int, priorCount + 1)
    }

    func testPunctualityRateIncludesAbsencesAndRoundsLikeTheRPC() throws {
        let store = DemoStore(now: { self.fixedNow })
        let classId = DemoSeed.id(.schoolClass, 1)
        let day = "2025-01-02"
        let session = try store.createRetrospectiveSession(
            classId: classId, sessionDate: day, topic: nil, notes: nil, subTutorId: nil)
        func rate() -> Double? {
            store.fetchClassPunctuality(classId: classId, dates: day...day).onTimeRate
        }

        XCTAssertNil(rate())
        try store.markAttendance(sessionId: session.id, studentId: DemoSeed.id(.student, 1), status: .absent)
        XCTAssertEqual(rate(), 0)
        try store.markAttendance(sessionId: session.id, studentId: DemoSeed.id(.student, 2), status: .present)
        try store.markAttendance(sessionId: session.id, studentId: DemoSeed.id(.student, 3), status: .present)
        XCTAssertEqual(rate(), 0.6667)
        try store.markAttendance(sessionId: session.id, studentId: DemoSeed.id(.student, 4), status: .late)
        XCTAssertEqual(rate(), 0.5)
    }

    func testExportFollowsShortPagesAndPropagatesErrors() async throws {
        let input = (1...1002).map { n in
            AttendanceExportRecord(
                id: DemoSeed.id(.attendance, n), studentId: DemoSeed.id(.student, n),
                status: .present, markedAt: nil, lateReason: nil,
                session: .init(sessionDate: n.isMultiple(of: 2) ? "2026-01-01" : "2026-01-02"))
        }
        var offset = 0
        let rows = try await AttendanceService.exportRows { after in
            XCTAssertEqual(after, offset == 0 ? nil : input[offset - 1].id)
            let page = input.dropFirst(offset).prefix(167)
            offset += page.count
            return Array(page)
        }
        XCTAssertEqual(rows.map(\.id), input.sorted { $0.sessionDate < $1.sessionDate }.map(\.id))
        do {
            _ = try await AttendanceService.exportRows { after in
                if after != nil { throw URLError(.timedOut) }
                return [input[0]]
            }
            XCTFail("A failed second page must abort the export")
        } catch let error as URLError {
            XCTAssertEqual(error.code, .timedOut)
        }
    }

    @MainActor
    func testTodaySessionUsesUpdatedRowAndCannotReopenAnEndedClass() async throws {
        DemoMode.setActive(true, persist: false)
        PendingAttendanceStore.shared.activateOwner(DemoMode.userId)
        defer { PendingAttendanceStore.shared.clear() }
        let store = DemoStore.shared
        let service = AttendanceService.shared
        let cls = try XCTUnwrap(store.fetchMyClasses().first)
        let listed = store.getOrCreateTodaySession(classId: cls.id)
        XCTAssertNil(listed.startedAt)
        try store.updateSessionNotes(id: listed.id, notes: "Updated after listing")

        let started = try await service.performSessionAction(.start(listed), for: cls, ownerUserId: DemoMode.userId)
        XCTAssertEqual(started.id, listed.id)
        XCTAssertNotNil(started.startedAt)
        XCTAssertEqual(started.notes, "Updated after listing")
        let again = try await service.performSessionAction(.start(nil), for: cls, ownerUserId: DemoMode.userId)
        XCTAssertEqual(again, started)

        PendingAttendanceStore.shared.pause()
        do {
            _ = try await service.performSessionAction(.end(started), for: cls, ownerUserId: DemoMode.userId)
            XCTFail("The class must stay open while the queue is locked")
        } catch PendingAttendanceStore.SessionEndBlocked.unavailable {
            XCTAssertNil(try store.fetchSession(id: listed.id).endedAt)
        }
        PendingAttendanceStore.shared.activateOwner(DemoMode.userId)
        let ended = try await service.performSessionAction(.end(started), for: cls, ownerUserId: DemoMode.userId)
        XCTAssertNotNil(ended.endedAt)
        let reviewed = try await service.performSessionAction(.open(started), for: cls, ownerUserId: DemoMode.userId)
        XCTAssertEqual(reviewed, ended, "Another teacher may have ended the class since the list loaded")
        do {
            _ = try await service.performSessionAction(.start(listed), for: cls, ownerUserId: DemoMode.userId)
            XCTFail("A stale start button must not reopen an ended session")
        } catch DemoModeError.unavailable {
            XCTAssertEqual(try store.fetchSession(id: listed.id), ended)
        }
        XCTAssertEqual(DemoNetworkGuard.blockedRequestCount, 0)
    }

    func testTodaySessionRejectsMissingIdsAndWrongOwnerBeforeNavigation() async throws {
        DemoMode.setActive(true, persist: false)
        let store = DemoStore.shared
        let service = AttendanceService.shared
        let cls = try XCTUnwrap(store.fetchMyClasses().first)
        let listed = store.getOrCreateTodaySession(classId: cls.id)
        let missing = TAVAttendance.Session(id: UUID(), classId: cls.id, sessionDate: listed.sessionDate, topic: nil,
                                            notes: nil, startedAt: Date(), endedAt: nil, subTutorId: nil)
        let past = try XCTUnwrap(store.fetchSessions(for: cls.id).first { $0.sessionDate < listed.sessionDate })
        let denied: [(AttendanceService.TodaySessionAction, UUID)] = [
            (.open(missing), DemoMode.userId), (.start(missing), DemoMode.userId),
            (.open(past), DemoMode.userId), (.start(listed), UUID())
        ]
        for (action, owner) in denied {
            do {
                _ = try await service.performSessionAction(action, for: cls, ownerUserId: owner)
                XCTFail("Unexpected session access")
            } catch DemoModeError.notFound("session"), AttendanceService.SessionError.unavailable {
                XCTAssertEqual(try store.fetchSession(id: listed.id), listed)
            }
        }
        try store.deleteClass(id: cls.id)
        do {
            _ = try await service.performSessionAction(.start(listed), for: cls, ownerUserId: DemoMode.userId)
            XCTFail("A kiosk row from before archival must not grant access to start the class")
        } catch DemoModeError.unavailable {
            XCTAssertEqual(try store.fetchSession(id: listed.id), listed)
        }
        XCTAssertEqual(DemoNetworkGuard.blockedRequestCount, 0)
    }

    func testAutoEndUsesSingaporeDateAndPreservesMakeupClasses() throws {
        var now = fixedNow
        let store = DemoStore(now: { now })
        let cls = try XCTUnwrap(store.fetchMyClasses().first)
        let session = try store.startSession(id: store.getOrCreateTodaySession(classId: cls.id).id)
        let end = try XCTUnwrap(AttendanceService.singaporeCalendar.date(
            bySettingHour: 21, minute: 0, second: 0, of: fixedNow))
        XCTAssertFalse(AttendanceService.shouldAutoEnd(session, for: cls, now: end))
        XCTAssertTrue(AttendanceService.shouldAutoEnd(session, for: cls, now: end.addingTimeInterval(1)))
        XCTAssertFalse(AttendanceService.shouldAutoEnd(session, for: cls, now: end.addingTimeInterval(86_401)))

        now = end.addingTimeInterval(60)
        store.reset()
        let makeup = try store.startSession(id: store.getOrCreateTodaySession(classId: cls.id).id)
        XCTAssertFalse(AttendanceService.shouldAutoEnd(makeup, for: cls, now: now.addingTimeInterval(60)))
    }

    func testDemoReadsAndWritesStayOnDeviceAndResetRestoresTheSeed() async throws {
        DemoMode.setActive(true, persist: false)
        DemoStore.shared.reset()
        let service = AttendanceService.shared

        let classes = try await service.fetchMyClasses()
        XCTAssertEqual(classes.map(\.name), ["P5 English", "P6 Mathematics", "Sec 1 English", "Sec 2 Mathematics"])
        let p5 = try XCTUnwrap(classes.first { $0.name == "P5 English" })

        let session = try await service.getOrCreateTodaySession(classId: p5.id)
        let again = try await service.getOrCreateTodaySession(classId: p5.id)
        XCTAssertEqual(session.id, again.id)

        let roster = try await service.fetchRoster(sessionId: session.id)
        let nick = try XCTUnwrap(roster.first { $0.fullName == "Nick Chan" })
        XCTAssertNil(nick.status, "Nick starts as Not Here Yet so the demo can check him in")

        let receipt = try await service.markAttendance(sessionId: session.id, studentId: nick.studentId, status: .late, lateReason: "Bus")
        XCTAssertFalse(receipt.markedAt.isEmpty)
        var updated = try await service.fetchRoster(sessionId: session.id)
        XCTAssertEqual(updated.first { $0.studentId == nick.studentId }?.status, .late)

        try await service.clearAttendance(sessionId: session.id, studentId: nick.studentId)
        updated = try await service.fetchRoster(sessionId: session.id)
        XCTAssertNil(updated.first { $0.studentId == nick.studentId }?.status)

        let created = try await service.createStudentWithConsent(
            StudentInsert(fullName: "Demo Walk-in", school: nil, yearOfStudy: "P4"))
        var students = try await service.fetchAllStudents()
        XCTAssertTrue(students.contains { $0.id == created.id })

        let history = try await service.fetchStudentAttendanceHistory(studentId: nick.studentId)
        XCTAssertFalse(history.isEmpty)

        await MainActor.run { FeatureFlagStore.shared.applyDemoFlags() }
        let kiosk = try await service.fetchKioskEntries()
        XCTAssertEqual(kiosk.count, 24, "test_mode demo kiosk shows every enrolled student once")
        XCTAssertNotNil(kiosk.first { $0.fullName == "Lauren Tan" })

        XCTAssertEqual(DemoNetworkGuard.blockedRequestCount, 0, "demo mode must not even attempt a Supabase request")

        DemoStore.shared.reset()
        students = try await service.fetchAllStudents()
        XCTAssertFalse(students.contains { $0.id == created.id })
        XCTAssertEqual(students.count, 24)
    }

    @MainActor
    func testKioskCombinesSessionsAndKeepsLatestMarkIndependentOfWorstStatus() async throws {
        DemoMode.setActive(true, persist: false)
        FeatureFlagStore.shared.applyDemoFlags()
        defer { FeatureFlagStore.shared.clear() }

        let store = DemoStore.shared
        let studentId = DemoSeed.id(.student, 1)
        let first = store.getOrCreateTodaySession(classId: DemoSeed.id(.schoolClass, 1))
        let second = store.getOrCreateTodaySession(classId: DemoSeed.id(.schoolClass, 2))
        store.enrollStudent(studentId: studentId, classId: second.classId)
        try store.markAttendance(sessionId: first.id, studentId: studentId,
                                 status: .late, lateReason: "Bus", markedAt: fixedNow.addingTimeInterval(-60))
        try store.markAttendance(sessionId: second.id, studentId: studentId,
                                 status: .present, markedAt: fixedNow)

        let dismissal = store.recordDismissal(sessionId: second.id, studentId: studentId)
        let kiosk = try await AttendanceService.shared.fetchKioskEntries()
        let matches = kiosk.filter { $0.studentId == studentId }
        XCTAssertEqual(matches.count, 1)
        let entry = try XCTUnwrap(matches.first)
        XCTAssertEqual(entry.sessions.map(\.id), [first.id, second.id])
        XCTAssertEqual(entry.sessions.map(\.dismissedAt), [nil, dismissal.dismissedAt])
        XCTAssertEqual(entry.dismissedAt, dismissal.dismissedAt)
        XCTAssertEqual(entry.status, .late)
        XCTAssertEqual(entry.lateReason, "Bus")
        XCTAssertEqual(entry.markedAt, fixedNow)

        store.undoDismissal(sessionId: second.id, studentId: studentId)
        try store.markAttendance(sessionId: second.id, studentId: studentId, status: .late, lateReason: "Train")
        let refreshed = try await AttendanceService.shared.fetchKioskEntries()
        let updated = try XCTUnwrap(refreshed.first { $0.studentId == studentId })
        XCTAssertNil(updated.dismissedAt)
        XCTAssertEqual(updated.lateReason, "Train")
        XCTAssertEqual(DemoNetworkGuard.blockedRequestCount, 0)
    }

    @MainActor
    func testDemoKioskClosureRejectsStaleCardBeforeChangingAnySession() throws {
        DemoMode.setActive(true, persist: false)
        let store = DemoStore.shared
        let id = DemoSeed.id(.student, 1)
        store.enrollStudent(studentId: id, classId: DemoSeed.id(.schoolClass, 2))
        func card() throws -> KioskEntry {
            let entries = try PreparedKioskRoster.demo(testMode: true).entries(on: Date(), owner: UUID())
            return try XCTUnwrap(entries.first { $0.studentId == id })
        }
        let original = try card()
        XCTAssertEqual(original.sessions.count, 2)
        for session in original.sessions {
            try store.markAttendance(sessionId: session.id, studentId: id, status: .present)
        }
        let marked = try card()
        let last = try XCTUnwrap(marked.sessions.last)
        _ = try store.startSession(id: last.id)
        let ended = try store.endSession(id: last.id)
        for action: KioskAttendanceWrite.Action in [.clear, .mark(.late)] {
            let stale = try KioskAttendanceWrite(entry: marked, action: action)
            XCTAssertThrowsError(try stale.applyToDemo())
        }
        let refreshed = try card()
        XCTAssertEqual(refreshed.sessions.map(\.endedAt), [nil, ended.endedAt])
        XCTAssertEqual(refreshed.sessions.map(\.mark), marked.sessions.map(\.mark))
        XCTAssertThrowsError(try KioskAttendanceWrite(entry: refreshed, action: .clear))
    }

    @MainActor
    func testDemoKioskWritesStayLocalAndCannotFollowTheAccountOutOfDemo() async throws {
        DemoMode.setActive(true, persist: false)
        FeatureFlagStore.shared.applyDemoFlags()
        defer { FeatureFlagStore.shared.clear() }
        let service = AttendanceService.shared
        let id = DemoSeed.id(.student, 1)
        DemoStore.shared.enrollStudent(studentId: id, classId: DemoSeed.id(.schoolClass, 2))
        func card() async throws -> KioskEntry {
            let entries = try await service.fetchKioskEntries()
            return try XCTUnwrap(entries.first { $0.studentId == id })
        }
        let original = try await card()
        XCTAssertEqual(original.sessions.count, 2)
        let late = try await service.markKioskAttendance(entry: original, status: .late, lateReason: "Bus")
        let reloaded = try await card()
        XCTAssertEqual(reloaded.lateReason, "Bus")
        XCTAssertEqual(reloaded.sessions.map(\.mark), late.map(\.mark))
        let cleared = try await service.clearKioskAttendance(entry: reloaded)
        XCTAssertTrue(cleared.allSatisfy { $0.mark == nil })
        let empty = try await card()
        XCTAssertNil(empty.status)
        let status = try await service.markKioskSignIn(entry: empty)
        let attending = try await card()
        XCTAssertEqual(attending.status, status)
        XCTAssertTrue(attending.sessions.allSatisfy { $0.mark != nil })
        XCTAssertEqual(DemoNetworkGuard.blockedRequestCount, 0)

        DemoMode.setActive(false, persist: false)
        DemoNetworkGuard.startRecordingRealRequests()
        defer { XCTAssertTrue(DemoNetworkGuard.stopRecordingRealRequests().isEmpty) }
        do {
            try await service.clearKioskAttendance(entry: attending)
            XCTFail("An old demo card must not write to a real account")
        } catch is CancellationError {}
    }

    func testRegularRosterDecodesOptionalLateReason() throws {
        let json = """
        [
            {"student_id":"\(UUID())","full_name":"A","status":"late","late_reason":"Bus"},
            {"student_id":"\(UUID())","full_name":"B","status":"late"}
        ]
        """
        let rows = try JSONDecoder().decode([RosterEntry].self, from: Data(json.utf8))
        XCTAssertEqual(rows.map(\.lateReason), ["Bus", nil])
    }

    func testStaffCanSaveUnnamedResultSlipInDemo() async throws {
        DemoMode.setActive(true, persist: false)
        let service = AttendanceService.shared
        let studentId = DemoSeed.id(.student, 1)
        let saved = try await service.submitStaffResultSlip(
            studentId: studentId, examName: nil, examDate: "2026-10-19",
            subject: "Math", score: 17.5, maxScore: 20)

        let slips = try await service.fetchStaffResultSlips(studentId: studentId)
        let slip = try XCTUnwrap(slips.first { $0.id == saved.id })
        XCTAssertNil(slip.examName)
        XCTAssertEqual(slip.examDate, "2026-10-19")
        XCTAssertEqual(slip.score, 17.5)
        XCTAssertEqual(slip.maxScore, 20)
        XCTAssertEqual(DemoNetworkGuard.blockedRequestCount, 0)
    }

    func testGuardRefusesEverySupabaseRequestInDemoMode() async {
        DemoMode.setActive(true, persist: false)
        let session = DemoNetworkGuard.guardedSession()
        let url = URL(string: "https://your-project.supabase.co/rest/v1/attendance_records")!
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        do {
            _ = try await session.data(for: request)
            XCTFail("demo mode must not let a request through")
        } catch {
            XCTAssertEqual(DemoNetworkGuard.blockedRequestCount, 1)
        }
    }

    func testNonDemoAccountStillUsesTheRealSupabasePath() async {
        DemoMode.setActive(false, persist: false)
        XCTAssertFalse(DemoMode.isDemoEmail("teacher@thegoodcompanysg.dev"))

        DemoNetworkGuard.startRecordingRealRequests()
        _ = try? await AttendanceService.shared.fetchAllStudents()
        let urls = DemoNetworkGuard.stopRecordingRealRequests()

        XCTAssertTrue(urls.contains { $0.path.hasSuffix("/rest/v1/students") },
                      "outside demo mode the service must call Supabase, got \(urls)")
        XCTAssertEqual(DemoNetworkGuard.blockedRequestCount, 0)
    }

    func testLiveKioskMakesOneRequestAndNeverFallsBackAfterFailure() async {
        DemoNetworkGuard.startRecordingRealRequests()
        let result = try? await AttendanceService.shared.fetchKioskEntries()
        let requests = DemoNetworkGuard.stopRecordingRealRequests()
        XCTAssertNil(result, "A failed request must not publish a roster")
        XCTAssertEqual(requests.filter { $0.path.contains("/rest/v1/") }.map(\.path),
                       ["/rest/v1/rpc/prepare_kiosk_roster"])
    }

    func testExportRequestFiltersStudySpaceBeforePaging() async throws {
        let day = try XCTUnwrap(AttendanceService.ymdFormatter.date(from: "2026-01-02"))
        DemoNetworkGuard.startRecordingRealRequests()
        _ = try? await AttendanceService.shared.fetchAttendanceForExport(
            classId: DemoSeed.id(.schoolClass, 1), from: day, to: day)
        let requests = DemoNetworkGuard.stopRecordingRealRequests()
        let url = try XCTUnwrap(requests.first { $0.path.hasSuffix("/rest/v1/attendance_records") })
        let items = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        let select = try XCTUnwrap(items.first { $0.name == "select" }?.value)
        XCTAssertTrue(select.contains("session:sessions!inner(") && select.contains("class:classes!inner("))
        XCTAssertTrue(items.contains(URLQueryItem(name: "session.class.is_study_space", value: "eq.false")))
        XCTAssertTrue(items.contains(URLQueryItem(name: "session.session_date", value: "gte.2026-01-02")))
        XCTAssertTrue(items.contains(URLQueryItem(name: "session.session_date", value: "lte.2026-01-02")))
        XCTAssertTrue(items.contains { $0.name == "order" && $0.value?.hasPrefix("id.asc") == true })
    }

    @MainActor
    func testSigningInWithTheDemoEmailNeedsNoBackendAndSignOutLeavesDemo() async throws {
        let auth = AuthManager()
        try await auth.signIn(email: "Demo@TheGoodCompanySG.dev", password: "not-a-secret")
        XCTAssertTrue(DemoMode.isActive)
        XCTAssertTrue(auth.isAuthenticated)
        XCTAssertEqual(auth.currentProfile?.role, "admin")
        XCTAssertEqual(auth.currentProfile?.id, DemoMode.userId)
        XCTAssertTrue(FeatureFlagStore.shared.isEnabled(.testMode))
        XCTAssertFalse(FeatureFlagStore.shared.isEnabled(.pushNotifications))
        XCTAssertEqual(AttendanceService.shared.currentUserId, DemoMode.userId)

        try await auth.signOut()
        XCTAssertFalse(DemoMode.isActive)
        XCTAssertFalse(DemoMode.wasActiveOnLastLaunch)
        XCTAssertFalse(auth.isAuthenticated)
        XCTAssertNil(auth.currentProfile)
    }

    /// The four familiar names are the only Easter egg: they are ordinary
    /// students with ordinary records and no special UI or messages.
    func testFamiliarNamesAreOrdinaryStudentsWithNoEasterEggUI() async throws {
        DemoMode.setActive(true, persist: false)
        DemoStore.shared.reset()
        let data = DemoStore.shared.snapshot
        let service = AttendanceService.shared
        func hasEmoji(_ text: String) -> Bool {
            text.unicodeScalars.contains { $0.properties.isEmojiPresentation }
        }
        for name in ["Lauren Tan", "Brian Chew", "Agrim Singh", "Nick Chan"] {
            let student = try XCTUnwrap(data.students.first { $0.fullName == name })
            XCTAssertNil(student.avatarUrl, "\(name) has no special photo")
            for text in [student.fullName, student.school ?? "", student.yearOfStudy ?? ""] {
                XCTAssertFalse(hasEmoji(text), "\(name) shows no emoji")
            }
            let cls = try XCTUnwrap(data.enrollments.first { $0.studentId == student.id })
            let session = try await service.getOrCreateTodaySession(classId: cls.classId)
            _ = try await service.markAttendance(sessionId: session.id, studentId: student.id, status: .present)
            let history = try await service.fetchStudentAttendanceHistory(studentId: student.id)
            XCTAssertFalse(history.isEmpty)
        }
        let messages = DemoStore.shared.snapshot.messages.map(\.body).joined(separator: " ")
        XCTAssertFalse(messages.localizedCaseInsensitiveContains("fun fact"))
        XCTAssertFalse(hasEmoji(messages))
        XCTAssertEqual(DemoNetworkGuard.blockedRequestCount, 0)
    }

    /// Airplane-mode rehearsal: cold launch → sign-in screen → demo sign-in → every
    /// screen's data → check-in, edits → reset → relaunch → sign-out, while every
    /// network request (Supabase client and URLSession.shared) is forced to fail.
    /// Passes only if the whole flow makes zero network attempts.
    @MainActor
    func testFullDemoFlowWorksWithEveryNetworkRequestFailing() async throws {
        URLProtocol.registerClass(FailingNetworkProtocol.self)
        FailingNetworkProtocol.reset()
        DemoNetworkGuard.startRecordingRealRequests()
        defer {
            URLProtocol.unregisterClass(FailingNetworkProtocol.self)
            _ = DemoNetworkGuard.stopRecordingRealRequests()
        }

        // Cold launch: the sign-in screen must appear without the network.
        let auth = AuthManager()
        let deadline = Date().addingTimeInterval(5)
        while auth.isLoading && Date() < deadline {
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTAssertFalse(auth.isLoading, "sign-in screen must be reachable offline")
        XCTAssertFalse(auth.isAuthenticated)

        // Sign in through the normal sign-in call.
        try await auth.signIn(email: "demo@thegoodcompanysg.dev", password: "")
        XCTAssertTrue(DemoMode.isActive)
        XCTAssertTrue(auth.isAuthenticated)
        XCTAssertEqual(auth.currentProfile?.role, "admin")
        await FeatureFlagStore.shared.load()
        XCTAssertTrue(FeatureFlagStore.shared.isEnabled(.testMode))

        // Every screen's data.
        let service = AttendanceService.shared
        let classes = try await service.fetchMyClasses()
        XCTAssertEqual(classes.count, 4)
        for cls in classes {
            let loaded1 = try await service.fetchSessions(for: cls.id)
            XCTAssertFalse(loaded1.isEmpty)
            let loaded2 = try await service.fetchEnrollments(classId: cls.id)
            XCTAssertFalse(loaded2.isEmpty)
            _ = try await service.fetchTutorAssignments(classId: cls.id)
            let today = try await service.getOrCreateTodaySession(classId: cls.id)
            let loaded3 = try await service.fetchRoster(sessionId: today.id)
            XCTAssertFalse(loaded3.isEmpty)
        }
        let students = try await service.fetchAllStudents()
        XCTAssertEqual(students.count, 24)
        let loaded4 = try await service.fetchStudentResults()
        XCTAssertFalse(loaded4.isEmpty)
        let loaded5 = try await service.fetchTutors()
        XCTAssertFalse(loaded5.isEmpty)
        let directory = try await service.fetchTutorDirectory()
        XCTAssertEqual(directory.map(\.id).sorted(by: { $0.uuidString < $1.uuidString }),
                       loaded5.map(\.id).sorted(by: { $0.uuidString < $1.uuidString }),
                       "the teacher picker directory must cover every tutor")
        let loaded6 = try await service.fetchParents()
        XCTAssertFalse(loaded6.isEmpty)
        let kiosk = try await service.fetchKioskEntries()
        XCTAssertEqual(kiosk.count, 24)
        let loaded7 = try await service.loadStudySpace()
        XCTAssertEqual(loaded7.roster.count, 24)
        _ = try await service.fetchTodayDismissals()
        let loaded8 = try await service.fetchCorrectionRequests()
        XCTAssertFalse(loaded8.isEmpty)
        let loaded9 = try await service.fetchPrivacyNotice()
        XCTAssertNotNil(loaded9)
        let nick = try XCTUnwrap(students.first { $0.fullName == "Nick Chan" })
        let loaded10 = try await service.fetchStudentAttendanceHistory(studentId: nick.id)
        XCTAssertFalse(loaded10.isEmpty)
        let loaded11 = try await service.fetchCurrentConsent(studentId: nick.id)
        XCTAssertFalse(loaded11.isEmpty)
        _ = try await service.fetchStaffResultSlips(studentId: nick.id)
        _ = try await service.fetchMessages(studentId: nick.id)

        // Check-in and edits.
        let entry = try XCTUnwrap(kiosk.first { $0.fullName == "Nick Chan" })
        let status = try await service.markKioskSignIn(entry: entry)
        XCTAssertTrue(status == .present || status == .late)
        try await service.updateStudent(
            id: nick.id, StudentInsert(fullName: "Nick Chan", school: "Bukit View Primary", yearOfStudy: "P5"))
        try await service.upsertStudentResult(studentId: nick.id, subject: .english, grade: "AL2")
        let session = try await service.getOrCreateTodaySession(classId: classes[0].id)
        try await service.updateSessionNotes(id: session.id, notes: "Comprehension practice")

        // Reset, relaunch (still in demo, fresh data), sign out.
        auth.resetDemoData()
        let relaunched = AuthManager()
        XCTAssertTrue(relaunched.isAuthenticated, "a relaunch stays in demo mode offline")
        XCTAssertFalse(relaunched.isLoading)
        let loaded12 = try await service.fetchAllStudents()
        XCTAssertEqual(loaded12.count, 24)
        try await relaunched.signOut()
        XCTAssertFalse(DemoMode.isActive)
        XCTAssertFalse(relaunched.isAuthenticated)

        XCTAssertEqual(DemoNetworkGuard.blockedRequestCount, 0, "no Supabase request was even attempted")
        XCTAssertEqual(FailingNetworkProtocol.attempts, 0, "no URLSession.shared request was attempted")
        XCTAssertEqual(DemoNetworkGuard.stopRecordingRealRequests(), [], "no request left the demo path")
    }
}

/// Stands in for airplane mode: every URLSession.shared request fails immediately.
final class FailingNetworkProtocol: URLProtocol {
    private static let lock = NSLock()
    private static var count = 0
    static var attempts: Int { lock.lock(); defer { lock.unlock() }; return count }
    static func reset() { lock.lock(); count = 0; lock.unlock() }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.lock.lock(); Self.count += 1; Self.lock.unlock()
        client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
    }
    override func stopLoading() {}
}

extension DemoModeTests {
    @MainActor
    func testOnlyRecognizedProfilesForTheCurrentUserCanOpenTheApp() {
        let userId = UUID()
        for role in ["admin", "tutor", "parent", "arrival_station", "unknown", ""] {
            let profile = Profile(id: userId, fullName: "Test", role: role, phone: nil)
            XCTAssertEqual(AuthManager.accepts(profile, for: userId), role != "unknown" && !role.isEmpty)
            XCTAssertFalse(AuthManager.accepts(profile, for: UUID()))
        }
    }

    @MainActor
    func testFailedFlagRefreshReplacesEveryPreviouslyEnabledFlag() async {
        let store = FeatureFlagStore()
        store.replace(with: ["test_mode": true, "analytics": true])
        DemoNetworkGuard.startRecordingRealRequests()
        defer { _ = DemoNetworkGuard.stopRecordingRealRequests() }
        let snapshot = await store.load()
        store.replace(with: snapshot)
        XCTAssertTrue(store.flags.isEmpty)
        XCTAssertFalse(store.isEnabled(.testMode))
        XCTAssertFalse(store.isEnabled(.analytics))
    }

    @MainActor
    func testDemoSignOutClearsBothFlagsAndAnalyticsRole() async throws {
        let auth = AuthManager()
        auth.enterDemoMode()
        XCTAssertEqual(Analytics.shared.role, "admin")
        XCTAssertTrue(FeatureFlagStore.shared.isEnabled(.testMode))
        try await auth.signOut()
        XCTAssertNil(Analytics.shared.role)
        XCTAssertTrue(FeatureFlagStore.shared.flags.isEmpty)
    }
}

// MARK: - Live kiosk PIN storage

extension DemoModeTests {
    private var salt: String { "fixture-vendor" }
    // Independent PBKDF2-HMAC-SHA256 vector for 0183, 10,000 rounds.
    private var v1: String { "v1:79a5fd4f36f569ee511dde4183584140a1aa2655100775c869c9c8b10f4ac57f" }
    private enum Failure: Error { case unavailable }

    func testKioskPINPreferenceRejectsUnexpectedTypesAndUnicode() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: UUID().uuidString))
        defer { defaults.removeObject(forKey: "kioskPIN") }
        XCTAssertTrue(shouldLockKioskOnStart(storedPIN: kioskPINPreference(in: defaults)))
        for value: Any in [Data(), ["pin": "0183"], 1234, "１２３４", "١٢٣٤", "v1:" + String(repeating: "A", count: 64),
                           "v1:" + String(repeating: "ａ", count: 64)] {
            defaults.set(value, forKey: "kioskPIN")
            let raw = kioskPINPreference(in: defaults)
            XCTAssertTrue(shouldLockKioskOnStart(storedPIN: raw))
            XCTAssertEqual(storedKioskPINDisposition(raw), .requiresAuthenticatedReset)
        }
        defaults.set("", forKey: "kioskPIN")
        XCTAssertEqual(kioskPINPreference(in: defaults), "")
    }

    @MainActor
    func testMissingKioskPreferencesRequireAnAbsentDeviceKey() async throws {
        let name = UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let existing = KioskPINStore { _ in SymmetricKey(size: .bits256) }
        let locked = KioskPINStore { _ in throw Failure.unavailable }
        let fresh = KioskPINStore { access in
            XCTAssertEqual(access, .read)
            throw KioskPINStore.Failure.missingKey
        }
        for store in [existing, locked] {
            await KioskPINStore.initializeIfNeeded(in: defaults, using: store)
            XCTAssertNil(defaults.object(forKey: "kioskPIN"))
        }
        await KioskPINStore.initializeIfNeeded(in: defaults, using: fresh)
        XCTAssertEqual(defaults.string(forKey: "kioskPIN"), "")
        defaults.set("0183", forKey: "kioskPIN")
        await KioskPINStore.initializeIfNeeded(in: defaults, using: fresh)
        XCTAssertEqual(defaults.string(forKey: "kioskPIN"), "0183")
    }

    func testMigratesBothLegacyValuesAndReopensWithoutRewriting() async throws {
        let key = SymmetricKey(size: .bits256)
        let store = KioskPINStore { _ in key }
        for old in ["0183", v1] {
            let saved = try await store.prepare(old, salt: salt)
            XCTAssertTrue(saved.hasPrefix("v2:"))
            XCTAssertFalse(saved.contains(v1))
            XCTAssertTrue(shouldLockKioskOnStart(storedPIN: saved))
            let reopened = KioskPINStore { access in
                XCTAssertEqual(access, .read, "Reopening must use the original key")
                return key
            }
            let prepared = try await reopened.prepare(saved, salt: salt)
            XCTAssertEqual(prepared, saved)
            try await reopened.validateForBiometrics(saved)
            let correct = try await reopened.matches(entered: "0183", storedPIN: saved, salt: salt)
            let wrong = try await reopened.matches(entered: "0184", storedPIN: saved, salt: salt)
            XCTAssertTrue(correct)
            XCTAssertFalse(wrong)
        }
    }

    func testKioskPINSetupAndChange() async throws {
        let key = SymmetricKey(size: .bits256)
        let store = KioskPINStore { _ in key }
        let initial = try await store.protect("0922", replacing: "", salt: salt)
        let changed = try await store.protect("7000", replacing: initial, salt: salt)
        let old = try await store.matches(entered: "0922", storedPIN: changed, salt: salt)
        let current = try await store.matches(entered: "7000", storedPIN: changed, salt: salt)
        XCTAssertFalse(old)
        XCTAssertTrue(current)
    }

    func testFailedWriteOrReadBackCannotProduceAReplacement() async throws {
        let unavailable = KioskPINStore { access in
            XCTAssertEqual(access, .freshSetup)
            throw Failure.unavailable
        }
        let missing = try await unavailable.prepare("", salt: salt)
        XCTAssertEqual(missing, "")
        let setup = try? await unavailable.protect("0183", replacing: "", salt: salt)
        XCTAssertNil(setup)
        let malformed = KioskPINStore { access in
            XCTAssertEqual(access, .migrate, "Only a fresh setup can replace malformed key material")
            throw Failure.unavailable
        }
        let inconsistent = KioskPINStore { _ in SymmetricKey(size: .bits256) }
        for old in ["0183", v1] {
            let failedWrite = try? await malformed.prepare(old, salt: salt)
            let failedReadBack = try? await inconsistent.prepare(old, salt: salt)
            XCTAssertNil(failedWrite)
            XCTAssertNil(failedReadBack, "A new key that cannot reopen the verifier must be rejected")
        }
    }

    func testUnreadablePINBlocksUnlockBiometricsAndChanges() async throws {
        let key = SymmetricKey(size: .bits256)
        let store = KioskPINStore { _ in key }
        let saved = try await store.prepare(v1, salt: salt)
        var data = try XCTUnwrap(Data(base64Encoded: String(saved.dropFirst(3))))
        XCTAssertEqual(data.count, 95)
        let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/")
        let lastDigit = try XCTUnwrap(saved.dropLast().last)
        let index = try XCTUnwrap(alphabet.firstIndex(of: lastDigit))
        let noncanonical = String(saved.dropLast(2)) + String(alphabet[index + 1]) + "="
        data[0] ^= 1
        let missingKey = KioskPINStore { access in
            XCTAssertEqual(access, .read, "Never regenerate a missing key for an existing PIN")
            throw Failure.unavailable
        }
        let otherKey = SymmetricKey(size: .bits256)
        let restored = KioskPINStore { _ in otherKey }
        for (reader, value) in [(missingKey, saved), (restored, saved),
                                (store, "v2:" + data.base64EncodedString()), (store, "v2:broken"),
                                (store, noncanonical), (store, "v3:unknown"), (store, "damaged")] {
            let prepared = try? await reader.prepare(value, salt: salt)
            let match = try? await reader.matches(entered: "0183", storedPIN: value, salt: salt)
            let biometric: Void? = try? await reader.validateForBiometrics(value)
            let change = try? await reader.protect("0000", replacing: value, salt: salt)
            XCTAssertNil(prepared)
            XCTAssertNil(match)
            XCTAssertNil(biometric)
            XCTAssertNil(change)
            XCTAssertTrue(shouldLockKioskOnStart(storedPIN: value))
        }
    }
}
