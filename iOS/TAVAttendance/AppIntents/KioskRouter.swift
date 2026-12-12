import SwiftUI

/// The selectable tabs in the admin tab bar. Backed by `Int` so it can drive
/// a `TabView(selection:)` binding directly.
enum AppTab: Int {
    case classes = 0
    case students = 1
    case signIn = 2
}

/// Lightweight, app-wide router used by App Intents (Siri) to switch the admin
/// tab bar to a given tab when the app is opened by an intent.
///
/// `OpenKioskIntent` sets `selectedTab` on the main actor; `AdminTabView` binds
/// its `TabView(selection:)` to this value so the change takes effect immediately.
@MainActor
final class KioskRouter: ObservableObject {
    static let shared = KioskRouter()
    @Published var selectedTab: AppTab = .classes
    private init() {}
}

/// Process-local kiosk authorization shared with App Intents. A configured PIN
/// never authorizes Siri/Shortcuts until it has been entered in this app launch.
@MainActor
final class KioskSecurityState: ObservableObject {
    static let shared = KioskSecurityState()
    @Published var isAdminUnlocked = false
    private(set) var unlockID = UUID()

    var allowsAppIntents: Bool {
        Self.allowsAppIntents(
            hasConfiguredPIN: !(DemoMode.kioskDefaults.string(forKey: "kioskPIN") ?? "").isEmpty,
            isAdminUnlocked: isAdminUnlocked
        )
    }

    static func allowsAppIntents(hasConfiguredPIN: Bool, isAdminUnlocked: Bool) -> Bool {
        !hasConfiguredPIN || isAdminUnlocked
    }

    nonisolated static func allowsSensitiveEntityQueries(isAdminUnlocked: Bool) -> Bool {
        isAdminUnlocked
    }

    func revoke() {
        unlockID = UUID()
        isAdminUnlocked = false
    }

    func relockIfConfigured() {
        revoke()
        let hasConfiguredPIN = !(DemoMode.kioskDefaults.string(forKey: "kioskPIN") ?? "").isEmpty
        guard hasConfiguredPIN else { return }
        DemoMode.kioskDefaults.set(true, forKey: "kioskLocked")
    }

    private init() {}
}
