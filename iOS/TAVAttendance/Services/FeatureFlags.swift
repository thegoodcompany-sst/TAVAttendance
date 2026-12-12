import SwiftUI
import Supabase

/// Feature flags backed by the `feature_flags` Postgres table (migration 012).
/// Flags ship OFF and refresh alongside the signed-in profile.
enum FeatureFlag: String {
    case parentPortal       = "parent_portal"
    case pushNotifications  = "push_notifications"
    case studentPhotos      = "student_photos"
    case studySpaceTracking = "study_space_tracking"
    case testMode           = "test_mode"
    case sessionNotes       = "session_notes"
    case qrSignIn           = "qr_sign_in"
    case analytics          = "analytics"
    case retrospectiveSessions = "retrospective_sessions"
}

@MainActor
final class FeatureFlagStore: ObservableObject {
    static let shared = FeatureFlagStore()

    @Published private(set) var flags: [String: Bool] = [:]

    private struct Row: Decodable { let key: String; let enabled: Bool }

    /// Stage the response until AuthManager verifies the profile and session together.
    @discardableResult
    func load() async -> [String: Bool] {
        if DemoMode.isActive { return DemoMode.featureFlags }
        guard !Task.isCancelled else { return [:] }
        do {
            let rows: [Row] = try await SupabaseManager.shared.client
                .from("feature_flags")
                .select("key, enabled")
                .execute()
                .value
            return Dictionary(rows.map { ($0.key, $0.enabled) }, uniquingKeysWith: { _, last in last })
        } catch {
            // Fail closed: an unreachable flag table leaves every feature OFF.
            #if DEBUG
            print("FeatureFlagStore: flag load failed (\(type(of: error)))")
            #endif
            return [:]
        }
    }

    func replace(with snapshot: [String: Bool]) {
        flags = snapshot
    }

    /// Demo mode uses a fixed local flag set and never reads `feature_flags`.
    func applyDemoFlags() {
        flags = DemoMode.featureFlags
    }

    func clear() {
        flags = [:]
    }

    func isEnabled(_ flag: FeatureFlag) -> Bool {
        flags[flag.rawValue] ?? false
    }
}
