import XCTest
@testable import TAVAttendance

@MainActor
final class AnalyticsTests: XCTestCase {
    private let profile = Profile(id: UUID(), fullName: "Test", role: "tutor", phone: nil)

    override func setUp() {
        super.setUp()
        let wasDemo = DemoMode.isActive
        addTeardownBlock { DemoMode.setActive(wasDemo, persist: false) }
        DemoMode.setActive(false, persist: false)
    }

    private func signedIn() -> Analytics {
        let flags = FeatureFlagStore()
        flags.replace(with: ["analytics": true])
        let analytics = Analytics(flags: flags) { [profile] in profile.id }
        analytics.setProfile(profile)
        return analytics
    }

    // Drop-on-failure is the whole idempotency contract: analytics must NEVER
    // build a second offline queue like PendingAttendanceStore. A failed flush
    // discards the batch rather than retaining/retrying it.
    func testFlushDropsBufferedEventsWhenSinkFails() async {
        let analytics = signedIn()
        for _ in 0..<101 { analytics.track(.ops, name: "a") }
        XCTAssertEqual(analytics.buffer.count, 101)

        var attempts = 0
        await analytics.flush { _ in
            attempts += 1
            throw AppError("offline")
        }

        XCTAssertEqual(attempts, 1)
        XCTAssertTrue(analytics.buffer.isEmpty, "a failed flush must drop events, not retain them")
    }

    func testFlushForwardsBatchAndClearsBufferOnSuccess() async {
        let analytics = signedIn()
        analytics.track(.ops, name: "a")
        analytics.setProfile(profile)
        analytics.track(.tap, name: "b")

        var sent: [AppEvent] = []
        await analytics.flush(using: { sent = $0 })

        XCTAssertEqual(sent.map(\.name), ["a", "b"])
        XCTAssertEqual(sent.first?.user_id, profile.id.uuidString)
        XCTAssertEqual(sent.first?.session_id, sent.last?.session_id)
        XCTAssertTrue(analytics.buffer.isEmpty)
    }

    func testAccountChangeDropsOldEventsAndRotatesSession() async throws {
        let flags = FeatureFlagStore()
        flags.replace(with: ["analytics": true])
        var user = profile.id
        let analytics = Analytics(flags: flags) { user }
        analytics.track(.ops, name: "before_profile")
        XCTAssertTrue(analytics.buffer.isEmpty)
        analytics.setProfile(profile)
        analytics.track(.ops, name: "old")
        let oldSession = try XCTUnwrap(analytics.buffer.first?.session_id)
        user = UUID()
        analytics.track(.ops, name: "between_accounts")
        XCTAssertEqual(analytics.buffer.map(\.name), ["old"])
        await analytics.flush { _ in XCTFail("Auth changed before the profile listener ran") }
        XCTAssertTrue(analytics.buffer.isEmpty)
        user = profile.id
        analytics.track(.ops, name: "old_again")
        XCTAssertEqual(analytics.buffer.count, 1)
        user = UUID()
        analytics.setProfile(Profile(id: user, fullName: "Test", role: profile.role, phone: nil))
        analytics.track(.ops, name: "new")
        XCTAssertEqual(analytics.buffer.map(\.name), ["new"])
        XCTAssertNotEqual(analytics.buffer.first?.session_id, oldSession)
        analytics.setProfile(nil)
        analytics.track(.ops, name: "signed_out")
        XCTAssertTrue(analytics.buffer.isEmpty)
    }

    func testSignOutDuringFlushStopsRemainingChunksEvenAfterSameAccountReturns() async {
        let analytics = signedIn()
        for _ in 0..<205 { analytics.track(.ops, name: "old") }
        var sizes: [Int] = []
        await analytics.flush { batch in
            sizes.append(batch.count)
            analytics.setProfile(nil)
            analytics.setProfile(profile)
            analytics.track(.ops, name: "new")
        }
        XCTAssertEqual(sizes, [100])
        XCTAssertEqual(analytics.buffer.map(\.name), ["new"])
    }

    func testDisabledFlagDemoAndMissingSessionCannotSubmit() async {
        let flags = FeatureFlagStore()
        var user: UUID? = profile.id
        let analytics = Analytics(flags: flags) { user }
        func checkDrop(after disable: () -> Void) async {
            flags.replace(with: ["analytics": true])
            DemoMode.setActive(false, persist: false)
            analytics.setProfile(profile)
            analytics.track(.ops, name: "queued")
            XCTAssertEqual(analytics.buffer.count, 1)
            disable()
            analytics.track(.ops, name: "ignored")
            XCTAssertEqual(analytics.buffer.map(\.name), ["queued"])
            await analytics.flush { _ in XCTFail("Unexpected submission") }
            XCTAssertTrue(analytics.buffer.isEmpty)
        }
        await checkDrop { flags.clear() }
        await checkDrop { DemoMode.setActive(true, persist: false) }
        await checkDrop { user = nil }
    }

    func testTimedOperationDoesNotFollowTheUserToAnotherSession() async {
        let analytics = signedIn()
        let result = await analytics.time("operation") {
            analytics.setProfile(nil)
            analytics.setProfile(profile)
            return 42
        }
        XCTAssertEqual(result, 42)
        XCTAssertTrue(analytics.buffer.isEmpty)
    }
}
