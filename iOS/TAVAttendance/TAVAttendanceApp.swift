import SwiftUI

func shouldShowPrivacyShield(for scenePhase: ScenePhase) -> Bool {
    scenePhase != .active
}

enum SignedInDestination: Equatable {
    case admin
    case tutor
    case parent
    case arrivalStation
}

func signedInDestination(forRole role: String?) -> SignedInDestination {
    switch role {
    case "admin":
        return .admin
    case "parent":
        return .parent
    case "arrival_station":
        return .arrivalStation
    default:
        return .tutor
    }
}

@main
struct TAVAttendanceApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var authManager = AuthManager()
    @StateObject private var featureFlags = FeatureFlagStore.shared
    @AppStorage("biometricUnlockEnabled") private var biometricUnlockEnabled = false
    @Environment(\.scenePhase) private var scenePhase

    private var needsUnlock: Bool {
        biometricUnlockEnabled && !authManager.deviceAccess.isUnlocked && !DemoMode.isActive
    }

    var body: some Scene {
        WindowGroup {
            ZStack {
                Group {
                    if authManager.isLoading {
                        ProgressView()
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                    } else if let recovery = authManager.profileRecovery {
                        ProfileRecoveryView(recovery: recovery)
                            .environmentObject(authManager)
                    } else if authManager.isAuthenticated {
                        ZStack {
                            Group {
                                switch signedInDestination(forRole: authManager.currentProfile?.role) {
                                case .admin:
                                    AdminTabView()
                                case .parent:
                                    ParentDashboardView()
                                case .arrivalStation:
                                    ArrivalStationLockedView()
                                case .tutor:
                                    TutorTabView()
                                }
                            }
                            .id(authManager.deviceAccess.sessionID)
                            .disabled(needsUnlock)
                            .accessibilityHidden(needsUnlock)
                            if DemoMode.isActive {
                                DemoModeOverlay()
                            }
                            if needsUnlock {
                                BiometricLockView(sessionID: authManager.deviceAccess.sessionID)
                                    .id(authManager.deviceAccess.sessionID)
                            }
                        }
                        .environmentObject(authManager)
                        .environmentObject(featureFlags)
                        .task {
                            await PushManager.registerIfEnabled()
                            Analytics.shared.start()
                        }
                    } else {
                        LoginView()
                            .environmentObject(authManager)
                    }
                }

                // iOS snapshots the window as soon as a scene becomes inactive. Install an
                // opaque cover synchronously so app-switcher previews never contain child PII.
                if shouldShowPrivacyShield(for: scenePhase) {
                    PrivacyShield()
                        .zIndex(10_000)
                        .transition(.identity)
                }
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .background { authManager.lockDevice() }
            }
        }
    }
}

extension View {
    func signOutConfirmation(isPresented: Binding<Bool>, account: AuthManager) -> some View {
        confirmationDialog("Sign out and remove any unsynced marks from this device?",
                           isPresented: isPresented, titleVisibility: .visible) {
            Button("Sign Out and Remove Marks", role: .destructive) {
                Task { try? await account.signOut() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("To keep your marks, cancel and sync attendance before signing out.")
        }
    }
}

private struct ProfileRecoveryView: View {
    let recovery: AuthManager.ProfileRecovery
    @EnvironmentObject private var authManager: AuthManager
    @State private var confirmingSignOut = false

    var body: some View {
        ContentUnavailableView {
            Label("Attendance Locked", systemImage: "lock.fill")
        } description: {
            if recovery == .verifying {
                ProgressView("Verifying account…")
            } else {
                Text("We couldn’t verify your account. Check your connection and retry. Unsynced marks stay on this device.")
            }
        } actions: {
            if recovery == .unavailable {
                Button("Retry") { authManager.retryProfile() }
                    .buttonStyle(.borderedProminent)
            }
            Button("Sign Out", role: .destructive) { confirmingSignOut = true }
                .signOutConfirmation(isPresented: $confirmingSignOut, account: authManager)
        }
    }
}

private struct PrivacyShield: View {
    var body: some View {
        ZStack {
            Color(.systemBackground).ignoresSafeArea()
            VStack(spacing: 12) {
                Image(systemName: "lock.shield.fill")
                    .font(.system(size: 42))
                Text("TAVA Attendance")
                    .font(.headline)
            }
            .foregroundStyle(.secondary)
        }
        .accessibilityHidden(true)
    }
}

private struct BiometricLockView: View {
    let sessionID: UUID
    @State private var confirmingSignOut = false
    @Environment(\.scenePhase) private var scenePhase
    @EnvironmentObject private var authManager: AuthManager

    var body: some View {
        VStack(spacing: 24) {
            Spacer()
            Image(systemName: "lock.fill")
                .font(.system(size: 48))
                .foregroundStyle(.secondary)
            Text("TAVA Attendance")
                .font(.title2.bold())
            Button {
                Task { await authManager.unlockDevice(for: sessionID) }
            } label: {
                Label("Unlock with \(Biometrics.biometryName() ?? "Passcode")",
                      systemImage: "faceid")
                    .padding(.horizontal, 8)
            }
            .buttonStyle(.borderedProminent)
            .disabled(authManager.deviceAccess.attempt != nil)
            Spacer()
            Button("Sign Out", role: .destructive) { confirmingSignOut = true }
                .signOutConfirmation(isPresented: $confirmingSignOut, account: authManager)
                .padding(.bottom, 32)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.background)
        .task(id: scenePhase == .background) {
            if scenePhase != .background { await authManager.unlockDevice(for: sessionID) }
        }
    }
}

private struct ArrivalStationLockedView: View {
    @EnvironmentObject private var authManager: AuthManager

    var body: some View {
        VStack(spacing: 16) {
            Spacer()
            Image(systemName: "wave.3.right.circle")
                .font(.system(size: 48))
                .foregroundStyle(.secondary)
            Text("Arrival station account")
                .font(.title2.bold())
            Text("This login belongs on the Linux arrival box, not the iPhone or iPad. Sign out and use a staff account.")
                .font(.body)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)
            Spacer()
            Button("Sign Out", role: .destructive) {
                Task { try? await authManager.signOut() }
            }
            .padding(.bottom, 32)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.background)
    }
}

private struct TutorTabView: View {
    var body: some View {
        TabView {
            ClassListView()
                .tabItem { Label("Classes", systemImage: "rectangle.3.group") }
            StudentResultsView()
                .tabItem { Label("Students", systemImage: "person.3") }
        }
    }
}

private struct AdminTabView: View {
    // Bound to the App Intents router so "Open the sign-in kiosk" (Siri) can switch tabs.
    @ObservedObject private var router = KioskRouter.shared

    var body: some View {
        TabView(selection: $router.selectedTab) {
            ClassListView()
                .tabItem { Label("Classes", systemImage: "rectangle.3.group") }
                .tag(AppTab.classes)
            StudentManagementView()
                .tabItem { Label("Students", systemImage: "person.3") }
                .tag(AppTab.students)
            GlobalKioskView()
                .tabItem { Label("Sign-In", systemImage: "person.wave.2") }
                .tag(AppTab.signIn)
        }
    }
}
