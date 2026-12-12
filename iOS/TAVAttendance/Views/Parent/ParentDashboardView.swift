import SwiftUI

enum ParentDismissalVisibility {
    static func visible(
        pushNotificationsEnabled: Bool,
        dismissals: [Dismissal],
        confirmed: Set<UUID> = []
    ) -> [Dismissal] {
        guard pushNotificationsEnabled else { return [] }
        return AttendanceService.awaitingSafelyHome(dismissals).filter { !confirmed.contains($0.id) }
    }
}

// Each request has its own lifetime. Only a successful empty response means no linked children.
@MainActor @Observable
final class ParentDashboardRows<Row> {
    private(set) var rows: [Row]?
    private(set) var failed = false
    private var revision = 0

    func load(isCurrent: () -> Bool, fetch: () async throws -> [Row]) async {
        guard !Task.isCancelled, isCurrent() else { return }
        revision += 1
        let request = revision
        rows = nil
        failed = false
        let result = try? await fetch()
        guard !Task.isCancelled, revision == request, isCurrent() else { return }
        rows = result
        failed = result == nil
    }
}

struct ParentDashboardView: View {
    @EnvironmentObject private var authManager: AuthManager
    @EnvironmentObject private var featureFlags: FeatureFlagStore

    var body: some View {
        let owner = featureFlags.isEnabled(.parentPortal) ? authManager.currentProfile?.id : nil
        ParentDashboardContent(owner: owner)
            .id(owner)
    }
}

private struct ParentDashboardContent: View {
    let owner: UUID?
    @EnvironmentObject private var authManager: AuthManager
    @EnvironmentObject private var featureFlags: FeatureFlagStore
    @State private var childrenRequest = ParentDashboardRows<Student>()
    @State private var dismissals = ParentDashboardRows<Dismissal>()
    @State private var childrenRetry = 0
    @State private var dismissalsRetry = 0
    @State private var selectedChild: Student?
    @State private var confirmed = Set<UUID>()
    @State private var saving = Set<UUID>()
    @State private var error: AppError?
    @AppStorage("biometricUnlockEnabled") private var biometricUnlockEnabled = false

    var body: some View {
        NavigationStack {
            Group {
                if owner == nil {
                    placeholder
                } else if childrenRequest.failed {
                    loadError
                } else if let children = childrenRequest.rows {
                    childList(children)
                } else {
                    ProgressView("Loading…")
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .navigationTitle("My Children")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        if let name = Biometrics.biometryName() {
                            Button {
                                Task {
                                    if biometricUnlockEnabled {
                                        biometricUnlockEnabled = false
                                    } else if await Biometrics.authenticate(reason: "Enable \(name) unlock") {
                                        biometricUnlockEnabled = true
                                    }
                                }
                            } label: {
                                Label("Require \(name) to Open",
                                      systemImage: biometricUnlockEnabled ? "checkmark" : "faceid")
                            }
                            Divider()
                        }
                        Button(role: .destructive) {
                            Task { try? await authManager.signOut() }
                        } label: {
                            Text("Sign Out")
                        }
                    } label: {
                        Image(systemName: "person.circle")
                    }
                }
            }
            .sheet(item: $selectedChild) { child in
                StudentProfileView(studentId: child.id, fullName: child.fullName, isParentMode: true)
                    .environmentObject(authManager)
            }
            .errorAlert(error: $error)
        }
        .task(id: childrenRetry) {
            await childrenRequest.load(isCurrent: currentParent) {
                try await AttendanceService.shared.fetchParentChildren()
            }
        }
        .task(id: DismissalRequest(enabled: featureFlags.isEnabled(.pushNotifications),
                                   childrenRetry: childrenRetry, retry: dismissalsRetry)) {
            guard !Task.isCancelled else { return }
            guard canConfirm() else {
                dismissals = ParentDashboardRows()
                return
            }
            await dismissals.load(isCurrent: canConfirm) {
                try await AttendanceService.shared.fetchTodayDismissals()
            }
        }
    }

    private struct DismissalRequest: Equatable {
        let enabled: Bool
        let childrenRetry: Int
        let retry: Int
    }

    private func currentParent() -> Bool {
        guard let owner else { return false }
        return authManager.currentProfile?.role == "parent"
            && authManager.currentProfile?.id == owner
            && AttendanceService.shared.currentUserId == owner
            && featureFlags.isEnabled(.parentPortal)
    }

    private func canConfirm() -> Bool {
        currentParent() && featureFlags.isEnabled(.pushNotifications)
    }

    private var placeholder: some View {
        ContentUnavailableView {
            Label("Coming Soon", systemImage: "hourglass")
        } description: {
            Text("Your child's attendance history is being prepared. You'll be able to view it here soon.")
        }
    }

    // A load failure is distinct from "no children linked" — an empty list because the
    // request threw would otherwise read as "you have no children", hiding the error.
    private var loadError: some View {
        ContentUnavailableView {
            Label("Couldn't Load", systemImage: "exclamationmark.triangle")
        } description: {
            Text("We couldn't load your children's information. Please check your connection and try again.")
        } actions: {
            Button("Retry") { childrenRetry += 1 }
        }
    }

    private func childList(_ children: [Student]) -> some View {
        Group {
            if children.isEmpty {
                ContentUnavailableView(
                    "No Children Linked",
                    systemImage: "person.2.slash",
                    description: Text("No students are linked to your account yet. Please contact the centre.")
                )
            } else {
                List {
                    if featureFlags.isEnabled(.pushNotifications) {
                        if dismissals.failed {
                            HStack {
                                Text("Couldn’t load today’s dismissals.")
                                Spacer()
                                Button("Retry") { dismissalsRetry += 1 }
                            }
                        } else if let rows = dismissals.rows {
                            let pending = ParentDismissalVisibility.visible(
                                pushNotificationsEnabled: featureFlags.isEnabled(.pushNotifications),
                                dismissals: rows,
                                confirmed: confirmed
                            )
                            ForEach(pending) { dismissal in
                                safelyHomeCard(dismissal, children: children)
                            }
                        } else {
                            ProgressView("Loading dismissals…")
                        }
                    }
                    ForEach(children) { child in
                        Button {
                            selectedChild = child
                        } label: {
                            HStack {
                                Text(child.fullName)
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.footnote.weight(.semibold))
                                    .foregroundStyle(.tertiary)
                            }
                        }
                        .tint(.primary)
                    }
                }
            }
        }
    }

    private func safelyHomeCard(_ dismissal: Dismissal, children: [Student]) -> some View {
        let name = children.first { $0.id == dismissal.studentId }?.fullName ?? String(localized: "Your child")
        return VStack(alignment: .leading, spacing: 12) {
            if let at = dismissal.dismissedAt {
                Text("\(name) was dismissed at \(at.formatted(date: .omitted, time: .shortened)).")
            } else {
                Text("\(name) was dismissed today.")
            }
            Button("Mark Safely Home") {
                Task { await markSafelyHome(dismissal) }
            }
            .buttonStyle(.borderedProminent)
            .disabled(saving.contains(dismissal.id))
        }
        .padding(.vertical, 4)
        .listRowBackground(Color.accentColor.opacity(0.1))
    }

    private func markSafelyHome(_ dismissal: Dismissal) async {
        guard !Task.isCancelled, canConfirm(), !confirmed.contains(dismissal.id),
              saving.insert(dismissal.id).inserted else { return }
        defer { saving.remove(dismissal.id) }
        do {
            try await AttendanceService.shared.markSafelyHome(dismissalId: dismissal.id)
            guard !Task.isCancelled, canConfirm() else { return }
            // A refresh may have read the row before this once-only confirmation.
            confirmed.insert(dismissal.id)
        } catch {
            guard !Task.isCancelled, canConfirm() else { return }
            self.error = AppError("Couldn't confirm safely home. Please try again.", underlyingError: error)
        }
    }
}
