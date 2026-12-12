import SwiftUI

enum AppTab: Int {
    case classes = 0
    case students = 1
    case signIn = 2
}

@MainActor
final class KioskRouter: ObservableObject {
    static let shared = KioskRouter()
    @Published var selectedTab: AppTab = .classes
    private init() {}
}

// Empty means explicitly unconfigured. Missing preferences need a Keychain check.
func kioskPINPreference(in defaults: UserDefaults = DemoMode.kioskDefaults) -> String {
    defaults.object(forKey: "kioskPIN") as? String ?? "invalid"
}

/// Process-local kiosk authorization shared with App Intents. A configured PIN
/// never authorizes Siri/Shortcuts until it has been entered in this app launch.
@MainActor
final class KioskSecurityState: ObservableObject {
    static let shared = KioskSecurityState()
    @Published var isAdminUnlocked = false
    private(set) var unlockID = UUID()

    var allowsAdminActions: Bool {
        guard let pin = DemoMode.kioskDefaults.object(forKey: "kioskPIN") as? String else { return false }
        return Self.allowsAppIntents(
            hasConfiguredPIN: !pin.isEmpty,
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

    func replacePIN(with verifier: String) {
        revoke()
        let defaults = DemoMode.kioskDefaults
        defaults.set(false, forKey: "kioskBiometricUnlock")
        defaults.set(!verifier.isEmpty, forKey: "kioskLocked")
        defaults.set(verifier, forKey: "kioskPIN")
    }

    func relockIfConfigured() {
        revoke()
        let hasConfiguredPIN = !kioskPINPreference().isEmpty
        guard hasConfiguredPIN else { return }
        DemoMode.kioskDefaults.set(true, forKey: "kioskLocked")
    }

    private init() {}
}
