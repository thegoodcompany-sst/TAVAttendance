import SwiftUI
import Supabase

struct DeviceAccess {
    let sessionID = UUID()
    private(set) var isUnlocked = false
    private(set) var attempt: UUID?

    mutating func beginUnlock(for session: UUID) -> UUID? {
        guard session == sessionID, !isUnlocked, attempt == nil else { return nil }
        attempt = UUID()
        return attempt
    }

    mutating func finishUnlock(_ request: UUID, granted: Bool) {
        guard attempt == request else { return }
        attempt = nil
        isUnlocked = granted
    }

    mutating func lock() {
        attempt = nil
        isUnlocked = false
    }
}

@MainActor
final class AuthManager: ObservableObject {
    enum ProfileRecovery { case verifying, unavailable }

    @Published var isAuthenticated = false
    @Published var currentProfile: Profile? = nil
    @Published var isLoading = true
    @Published private(set) var profileRecovery: ProfileRecovery?
    @Published private(set) var deviceAccess = DeviceAccess()

    private let supabase = SupabaseManager.shared.client
    private var sessionUserId: UUID?
    private var accountLoad: Task<Void, Never>?

    init() {
        // A relaunch inside demo mode stays in demo mode (with freshly seeded data).
        if DemoMode.wasActiveOnLastLaunch {
            enterDemoMode()
        }
        Task {
            await listenToAuthChanges()
        }
        // A stored session can hang on token refresh before the first auth event.
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: Self.launchSpinnerTimeoutNanoseconds)
            guard let self, self.isLoading, !self.isAuthenticated else { return }
            if let owner = self.supabase.auth.currentSession?.user.id {
                self.sessionUserId = owner
                self.lockProfile()
            } else {
                self.isLoading = false
            }
        }
    }

    /// Upper bound on the launch spinner while waiting for Supabase's initial session.
    static let launchSpinnerTimeoutNanoseconds: UInt64 = 3_000_000_000

    func unlockDevice(for session: UUID) async {
        guard !Task.isCancelled, isAuthenticated, !DemoMode.isActive,
              let request = deviceAccess.beginUnlock(for: session) else { return }
        let granted = await Biometrics.authenticate(reason: "Unlock TAVA Attendance")
        deviceAccess.finishUnlock(request, granted: granted && !Task.isCancelled)
    }

    func lockDevice() {
        deviceAccess.lock()
        KioskSecurityState.shared.relockIfConfigured()
    }

    // MARK: - On-device demo mode

    /// Switches to the seeded on-device demo. No Supabase call is made.
    func enterDemoMode() {
        accountLoad?.cancel()
        sessionUserId = nil
        profileRecovery = nil
        PendingAttendanceStore.shared.clear()
        PendingAttendanceStore.shared.activateOwner(DemoMode.userId)
        DemoMode.setActive(true)
        DemoStore.shared.reset()
        DemoMode.resetKiosk()
        FeatureFlagStore.shared.applyDemoFlags()
        Analytics.shared.setProfile(DemoMode.profile)
        currentProfile = DemoMode.profile
        deviceAccess = DeviceAccess()
        isAuthenticated = true
        isLoading = false
    }

    /// Throws away every change made during the demo and reseeds it.
    func resetDemoData() {
        guard DemoMode.isActive else { return }
        PendingAttendanceStore.shared.clear()
        PendingAttendanceStore.shared.activateOwner(DemoMode.userId)
        DemoStore.shared.reset()
        DemoMode.resetKiosk()
        deviceAccess = DeviceAccess()
    }

    private func exitDemoMode() {
        DemoMode.setActive(false)
        DemoStore.shared.reset()
        DemoMode.resetKiosk()
        clearAccount()
    }

    private func clearAccount(discardPending: Bool = true) {
        accountLoad?.cancel()
        sessionUserId = nil
        profileRecovery = nil
        if discardPending {
            PendingAttendanceStore.shared.clear()
        } else {
            PendingAttendanceStore.shared.pause()
        }
        clearProfile()
        isLoading = false
    }

    private func clearProfile() {
        // Keep a cold-launch kiosk intent, but never inherit a previous user's tab or unlock.
        if currentProfile != nil { KioskRouter.shared.selectedTab = .classes }
        KioskSecurityState.shared.revoke()
        deviceAccess = DeviceAccess()
        isAuthenticated = false
        currentProfile = nil
        Analytics.shared.setProfile(nil)
        FeatureFlagStore.shared.clear()
    }

    private func lockProfile() {
        PendingAttendanceStore.shared.pause()
        clearProfile()
        profileRecovery = .unavailable
        isLoading = false
    }

    enum SessionAction: Equatable {
        case signOut, pause, verify(UUID), ignore
    }

    static func sessionAction(
        _ event: AuthChangeEvent, eventOwner: UUID?, storedOwner: UUID?, activeOwner: UUID?
    ) -> SessionAction {
        switch event {
        case .signedOut:
            return .signOut
        case .initialSession:
            // Supabase can emit nil after an unsuccessful refresh of a stored session.
            guard let storedOwner else { return .pause }
            guard eventOwner == nil || eventOwner == storedOwner else { return .ignore }
            return .verify(storedOwner)
        case .signedIn, .tokenRefreshed, .userUpdated:
            guard let eventOwner, eventOwner == storedOwner else { return .ignore }
            guard event == .signedIn || activeOwner != nil else { return .ignore }
            return .verify(eventOwner)
        default:
            return .ignore
        }
    }

    private func listenToAuthChanges() async {
        for await (event, session) in supabase.auth.authStateChanges {
            guard !DemoMode.isActive else { continue }
            switch Self.sessionAction(event, eventOwner: session?.user.id,
                                      storedOwner: supabase.auth.currentSession?.user.id,
                                      activeOwner: sessionUserId) {
            case .signOut:
                clearAccount()
            case .pause:
                clearAccount(discardPending: false)
            case .verify(let userId):
                if sessionUserId != userId {
                    if sessionUserId != nil { PendingAttendanceStore.shared.clear() }
                    clearProfile()
                    sessionUserId = userId
                }
                loadAccount(userId)
            case .ignore:
                break
            }
        }
    }

    func retryProfile() {
        guard profileRecovery == .unavailable, let userId = sessionUserId, isCurrent(userId) else { return }
        loadAccount(userId)
    }

    private func loadAccount(_ userId: UUID) {
        accountLoad?.cancel()
        if !isAuthenticated { profileRecovery = .verifying }
        // Keep consuming auth events while the network requests are outstanding.
        accountLoad = Task { await resolveAccount(userId: userId) }
    }

    private func isCurrent(_ userId: UUID) -> Bool {
        !Task.isCancelled && !DemoMode.isActive && sessionUserId == userId
            && supabase.auth.currentSession?.user.id == userId
    }

    private func resolveAccount(userId: UUID) async {
        guard isCurrent(userId) else { return }
        async let flags = FeatureFlagStore.shared.load()
        let profiles = await fetchProfiles(userId: userId)
        guard isCurrent(userId) else { return }
        let profile: Profile
        switch Self.profileAction(profiles, for: userId) {
        case .retry:
            accountLoad = nil
            lockProfile()
            return
        case .signOut:
            accountLoad = nil
            try? await signOut()
            return
        case .allow(let verified):
            profile = verified
        }
        if let oldRole = currentProfile?.role, oldRole != profile.role {
            PendingAttendanceStore.shared.pause()
            clearProfile()
            profileRecovery = .verifying
        }
        let snapshot = await flags
        guard isCurrent(userId) else { return }
        accountLoad = nil
        if PendingAttendanceStore.shared.activeOwnerUserId != userId {
            PendingAttendanceStore.shared.activateOwner(userId)
        }
        profileRecovery = nil
        currentProfile = profile
        FeatureFlagStore.shared.replace(with: snapshot)
        Analytics.shared.setProfile(profile)
        isAuthenticated = true
        isLoading = false
    }

    static func accepts(_ profile: Profile, for userId: UUID) -> Bool {
        profile.id == userId && ["admin", "tutor", "parent", "arrival_station"].contains(profile.role)
    }

    enum ProfileAction { case retry, signOut, allow(Profile) }

    static func profileAction(_ profiles: [Profile]?, for userId: UUID) -> ProfileAction {
        // An authenticated, successful lookup with no profile is a denial. A failed request is inconclusive.
        guard let profiles else { return .retry }
        guard profiles.count == 1, let profile = profiles.first, accepts(profile, for: userId) else {
            return .signOut
        }
        return .allow(profile)
    }

    private func fetchProfiles(userId: UUID) async -> [Profile]? {
        for attempt in 1...3 {
            guard isCurrent(userId) else { return nil }
            do {
                let session = try await supabase.auth.session
                guard session.user.id == userId, isCurrent(userId),
                      let client = SupabaseManager.shared.sessionClient(ownerUserId: userId) else { return nil }
                return try await client
                    .from("profiles")
                    .select()
                    .eq("id", value: userId)
                    .execute()
                    .value
            } catch {
                #if DEBUG
                print("AuthManager: profile fetch failed (attempt \(attempt)/3, \(type(of: error)))")
                #endif
                if attempt < 3 {
                    try? await Task.sleep(nanoseconds: UInt64(attempt) * 500_000_000)
                }
            }
        }
        return nil
    }

    func signIn(email: String, password: String) async throws {
        if DemoMode.isDemoEmail(email) {
            enterDemoMode()
            return
        }
        try await supabase.auth.signIn(email: email, password: password)
    }

    func signOut() async throws {
        if DemoMode.isActive {
            exitDemoMode()
            return
        }
        // Clear synchronously before the auth request so no stale queue survives an
        // offline/failed sign-out or becomes visible to a subsequent account.
        clearAccount()
        try await supabase.auth.signOut()
    }
}
