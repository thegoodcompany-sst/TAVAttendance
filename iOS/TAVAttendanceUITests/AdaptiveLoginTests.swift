import XCTest

final class AdaptiveLoginTests: XCTestCase {
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_SG"]
    }

    override func tearDownWithError() throws {
        app.terminate()
        XCUIDevice.shared.orientation = .portrait
    }

    private func launch(demo: Bool = false) {
        app.launchArguments += ["-tava.demoMode.active", demo ? "YES" : "NO"]
        app.launch()
    }

    func testLandscapeCanReachSignInAndPrivacySheet() {
        launch()
        XCTAssertTrue(app.textFields["login.email"].waitForExistence(timeout: 10),
                      "Run layout tests on a signed-out simulator.")
        XCUIDevice.shared.orientation = .landscapeLeft
        reveal(app.buttons["Privacy Notice"])
        XCTAssertTrue(app.buttons["Sign In"].exists)
        app.buttons["Privacy Notice"].tap()
        let done = app.buttons["Done"]
        XCTAssertTrue(done.waitForExistence(timeout: 10))
        done.tap()
        XCTAssertTrue(app.buttons["Privacy Notice"].waitForExistence(timeout: 5))
    }

    func testEmailSurvivesRotationWithKeyboard() {
        launch()
        let email = app.textFields["login.email"]
        XCTAssertTrue(email.waitForExistence(timeout: 10))
        email.tap()
        email.typeText("layout-check@example.invalid")
        XCUIDevice.shared.orientation = .landscapeRight
        XCTAssertEqual(email.value as? String, "layout-check@example.invalid")
        email.typeText("\n")
        let passwordField = app.secureTextFields["login.password"]
        XCTAssertTrue(passwordField.waitForExistence(timeout: 5))
        passwordField.typeText("layout-only")
        XCUIDevice.shared.orientation = .portrait
        if app.keyboards.firstMatch.exists { app.swipeDown() }
        XCTAssertEqual(email.value as? String, "layout-check@example.invalid")
        reveal(app.buttons["Sign In"])
        XCTAssertTrue(app.buttons["Sign In"].isEnabled)
    }

    func testAccessibilityTextCanReachPrivacy() {
        app.launchArguments += ["-UIPreferredContentSizeCategoryName",
                                "UICTContentSizeCategoryAccessibilityXXXL"]
        launch()
        XCTAssertTrue(app.textFields["login.email"].waitForExistence(timeout: 10))
        reveal(app.buttons["Privacy Notice"])
        app.buttons["Privacy Notice"].tap()
        XCTAssertTrue(app.buttons["Done"].waitForExistence(timeout: 10))
    }

    func testDemoPastSessionLoadsTeachersWhenTheSheetOpens() {
        launch(demo: true)
        let english = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "P5 English")).firstMatch
        XCTAssertTrue(english.waitForExistence(timeout: 15))
        english.tap()
        let add = app.buttons["Add Past Session"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        let teacher = app.descendants(matching: .any)["pastSession.teacher"]
        XCTAssertTrue(teacher.waitForExistence(timeout: 10))
        reveal(teacher)
        teacher.tap()
        let choice = app.buttons["Rachel Lim"]
        XCTAssertTrue(choice.waitForExistence(timeout: 5))
        choice.tap()
        XCTAssertTrue(app.buttons["Cancel"].waitForExistence(timeout: 5))
        app.buttons["Cancel"].tap()
        XCTAssertTrue(add.waitForExistence(timeout: 5))
    }

    func testDemoKioskUnlocksWithAnyPINAfterTappingLock() {
        launch(demo: true)
        let signIn = app.buttons["Sign-In"]
        XCTAssertTrue(signIn.waitForExistence(timeout: 15))
        signIn.tap()
        let unlock = app.buttons["Unlock"]
        XCTAssertTrue(unlock.waitForExistence(timeout: 10))
        unlock.tap()
        XCTAssertTrue(app.staticTexts["Admin Access"].waitForExistence(timeout: 5))
        app.buttons["Cancel"].tap()
        XCTAssertTrue(unlock.waitForExistence(timeout: 5))
        unlock.tap()
        for digit in ["0", "8", "5", "3"] { app.buttons[digit].tap() }
        let adminMode = app.staticTexts["kiosk.admin"]
        XCTAssertTrue(adminMode.waitForExistence(timeout: 5))
        let actions = app.buttons["Kiosk actions"]
        if actions.exists { actions.tap() }
        XCTAssertTrue(app.buttons["Kiosk Settings"].waitForExistence(timeout: 5))
        app.buttons["Kiosk Settings"].tap()
        XCTAssertTrue(app.buttons["Lock Kiosk Now"].waitForExistence(timeout: 5))
        app.buttons["Lock Kiosk Now"].tap()
        XCTAssertTrue(unlock.waitForExistence(timeout: 5))
        unlock.tap()
        for digit in ["9", "8", "7", "6"] { app.buttons[digit].tap() }
        XCTAssertTrue(adminMode.waitForExistence(timeout: 5))

        if actions.exists { actions.tap() }
        app.buttons["Kiosk Settings"].tap()
        let changePIN = app.buttons["Change PIN…"]
        XCTAssertTrue(changePIN.waitForExistence(timeout: 5))
        changePIN.tap()
        XCTAssertTrue(app.staticTexts["Admin Access"].waitForExistence(timeout: 5))
        for digit in ["1", "2", "3", "4"] { app.buttons[digit].tap() }
        for prompt in ["Choose a 4-digit PIN", "Confirm your PIN"] {
            XCTAssertTrue(app.staticTexts[prompt].waitForExistence(timeout: 5))
            for digit in ["6", "5", "4", "3"] { app.buttons[digit].tap() }
        }
        XCTAssertTrue(unlock.waitForExistence(timeout: 8))
        XCTAssertFalse(adminMode.exists)
    }

    private func reveal(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        for _ in 0..<8 {
            if element.isHittable && app.windows.firstMatch.frame.contains(element.frame) { return }
            app.swipeUp()
        }
        XCTAssertTrue(element.isHittable, "Control must remain reachable by scrolling", file: file, line: line)
        XCTAssertTrue(app.windows.firstMatch.frame.contains(element.frame), file: file, line: line)
    }
}
