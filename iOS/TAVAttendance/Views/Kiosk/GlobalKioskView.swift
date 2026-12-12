import Combine
import LocalAuthentication
import SwiftUI
import UIKit

struct GlobalKioskView: View {
    @EnvironmentObject private var featureFlags: FeatureFlagStore
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    @AppStorage("kioskPIN", store: DemoMode.kioskDefaults) private var pinPreference: String?
    @AppStorage("kioskLocked", store: DemoMode.kioskDefaults) private var isLocked = false
    @AppStorage("kioskBiometricUnlock", store: DemoMode.kioskDefaults) private var kioskBiometricUnlock = false

    @State private var roster = KioskRoster()
    @State private var showSettings = false
    @State private var showPINEntry = false
    @State private var showStudySpace = false
    @State private var showQRScanner = false
    @StateObject private var network = NetworkMonitor()
    @State private var staffNotice: String? = nil

    @StateObject private var kioskSecurity = KioskSecurityState.shared

    @State private var isSelectionMode = false
    @State private var selectedCards: [UUID: KioskEntry] = [:]

    @State private var error: AppError? = nil

    @State private var searchText = ""
    @State private var showPINResetAlert = false
    @State private var pinNeedsRecovery = false
    @State private var pendingBulk: PendingBulkAction? = nil
    @State private var showStatusInfo = false
    @State private var bulkRequest: UUID?

    private let autoRefresh = Timer.publish(every: 30, on: .main, in: .common).autoconnect()

    private var columns: [GridItem] {
        dynamicTypeSize.isAccessibilitySize
            ? [GridItem(.flexible())]
            : [GridItem(.adaptive(minimum: 160, maximum: 220), spacing: 16)]
    }

    private var storedPIN: String {
        get { kioskPINPreference() }
        nonmutating set { pinPreference = newValue }
    }

    private var isAdminMode: Bool { !isLocked && kioskSecurity.allowsAdminActions }

    private var currentScope: KioskRoster.Scope? {
        AttendanceService.shared.currentUserId.map { KioskRoster.Scope(owner: $0, date: Date()) }
    }

    private var entries: [KioskEntry] { roster.scope == currentScope ? roster.entries : [] }

    enum PendingBulkAction {
        case status(AttendanceStatus)
        case absent(informed: Bool)
        case clear
        case dismiss(KioskDismissalPlan)

        var title: String {
            switch self {
            case .status(.late):    return "Late"
            case .status(.present): return "On Time"
            case .status(.absent):  return "Absent"
            case .status:           return "Update"
            case .absent(let informed):
                return informed ? "Absent (informed)" : "Absent (no notice)"
            case .clear:            return "Not Here Yet"
            case .dismiss:          return "Dismiss"
            }
        }

        var isDestructive: Bool {
            switch self {
            case .status(.absent), .absent: return true
            default: return false
            }
        }
    }

    private var filteredEntries: [KioskEntry] {
        let q = searchText.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return entries }
        return entries.filter { $0.fullName.localizedCaseInsensitiveContains(q) }
    }

    private var rosterPresentation: KioskRosterPresentation {
        kioskRosterPresentation(
            isLoadInFlight: roster.isLoading,
            hasEntries: !entries.isEmpty,
            hasLoadedSuccessfully: roster.hasLoadedSuccessfully,
            loadFailed: roster.loadFailed
        )
    }

    var body: some View {
        ZStack {
            NavigationStack {
                VStack(spacing: 0) {
                    if !scrollNotices { notices }
                    rosterContent
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(.systemGroupedBackground))
                .navigationTitle(isSelectionMode ? "\(selectedCards.count) selected" : "Sign In")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { kioskToolbar }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if isAdminMode && isSelectionMode {
                    if bulkRequest != nil {
                        ProgressView("Saving…")
                            .padding()
                            .frame(maxWidth: .infinity)
                            .background(.bar)
                    } else {
                        KioskSelectionControls(
                            selectionCount: selectedCards.count,
                            dismissal: KioskDismissalPlan(selected: selectedCards, entries: entries),
                            attendanceClosed: kioskSelectionClosureNotice(selectedCards, entries: entries) != nil,
                            onAction: { action in
                                guard isAdminMode, isSelectionMode, bulkRequest == nil else { return }
                                pendingBulk = action
                            },
                            onStatusInfo: { showStatusInfo = true }
                        )
                        .disabled(roster.isLoading)
                    }
                }
            }
            .disabled(bulkRequest != nil || showPINEntry)
            .accessibilityHidden(showPINEntry)

            if showPINEntry {
                let unlockID = kioskSecurity.unlockID
                let expectedPIN = storedPIN
                PINUnlockOverlay(storedPIN: expectedPIN, onReset: {
                    await resetKioskPINAfterDeviceOwnerAuthentication(unlockID: unlockID, expectedPIN: expectedPIN)
                }, recoveryRequired: pinNeedsRecovery, allowBiometric: kioskBiometricUnlock) { success in
                    guard showPINEntry, kioskSecurity.unlockID == unlockID, storedPIN == expectedPIN else { return }
                    withAnimation(.easeInOut(duration: 0.2)) { showPINEntry = false }
                    if success {
                        isLocked = false
                        kioskSecurity.isAdminUnlocked = true
                        Analytics.shared.track(.ops, name: "admin_unlock")
                    } else {
                        kioskSecurity.revoke()
                    }
                }
                .id(expectedPIN)
                .task {
                    // A locked Keychain can become readable again without resetting the PIN.
                    if pinNeedsRecovery { await preparePIN() }
                }
                .zIndex(10)
                .transition(.opacity.animation(.easeInOut(duration: 0.2)))
            }
        }
        // Gate navigation on effective authorization, not the persisted lock bit. On a cold
        // launch `kioskLocked=false` may survive from the previous process for a frame before
        // `.task` re-locks it; process-local admin authorization already starts false.
        .toolbar(isAdminMode ? .visible : .hidden, for: .tabBar)
        .task(id: currentScope) {
            // The lock preference survives relaunch. Only the current unlock can bypass it.
            if shouldLockKioskOnStart(storedPIN: storedPIN) && !kioskSecurity.isAdminUnlocked {
                isLocked = true
            }
            await load()
        }
        .task(id: scenePhase == .active ? storedPIN : nil) {
            if scenePhase == .active { await preparePIN() }
        }
        .onReceive(autoRefresh) { _ in
            if roster.scope != currentScope {
                Task { await load() }
                return
            }
            guard !shouldSkipKioskAutoRefresh(
                hasPendingMutations: !roster.pendingIds.isEmpty,
                isSelectionMode: isSelectionMode,
                isShowingPIN: showPINEntry,
                isLoadInFlight: roster.isLoading
            ) else { return }
            Task { await load() }
        }
        .alert("Kiosk PIN Reset", isPresented: $showPINResetAlert) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("The kiosk PIN was reset after device-owner authentication. Set a new PIN in Kiosk Settings before returning the device to kiosk use.")
        }
        .confirmationDialog(
            bulkConfirmTitle,
            isPresented: Binding(get: { isAdminMode && isSelectionMode && pendingBulk != nil },
                                 set: { if !$0 { pendingBulk = nil } }),
            titleVisibility: .visible
        ) {
            if let bulk = pendingBulk, isAdminMode && isSelectionMode {
                Button(bulk.title, role: bulk.isDestructive ? .destructive : nil) {
                    runBulk(bulk)
                }
            }
            Button("Cancel", role: .cancel) { pendingBulk = nil }
        } message: {
            if case .dismiss(let plan) = pendingBulk {
                Text("\(plan.eligible.count) eligible, \(plan.skipped) skipped. Only students here and awaiting dismissal are included. Attendance stays unchanged.")
            } else {
                Text("Apply “\(pendingBulk?.title ?? "")” to \(selectedCards.count) selected student\(selectedCards.count == 1 ? "" : "s")?")
            }
        }
        .alert("Not Here Yet vs Absent", isPresented: $showStatusInfo) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("“Not Here Yet” has no attendance record. Students can tap to sign in while all their classes are open. Only an admin can undo “Absent”. “Informed” records whether the family told us in advance and does not change the attendance percentage.")
        }
        .onChange(of: isLocked) { _, locked in
            if locked {
                kioskSecurity.revoke()
                endSelection()
                searchText = ""
                Analytics.shared.track(.ops, name: "admin_lock")
            }
        }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .background else { return }
            // A kiosk unlock is valid only while this app is in the foreground. Dismiss
            // privileged overlays before revoking the process-local authorization so none
            // can remain interactive when the app returns.
            showSettings = false
            showStudySpace = false
            showQRScanner = false
            showPINEntry = false
            endSelection()
            kioskSecurity.relockIfConfigured()
        }
        .sheet(isPresented: $showSettings) {
            KioskSettingsSheet(
                storedPIN: Binding(get: { storedPIN }, set: { storedPIN = $0 }),
                isLocked: $isLocked, onPINUnavailable: requirePINRecovery
            )
        }
        .fullScreenCover(isPresented: $showStudySpace) {
            StudySpaceView()
        }
        .sheet(isPresented: $showQRScanner) {
            QRScannerSheet { payload in await handleScannedPayload(payload) }
        }
        .errorAlert(error: Binding(
            get: { shouldPresentKioskErrorAlert(isAdminMode: isAdminMode) ? error : nil },
            set: { error = $0 }
        ))
        .analyticsScreen("kiosk")
    }

    private var scrollNotices: Bool {
        rosterPresentation == .roster && (verticalSizeClass == .compact || dynamicTypeSize.isAccessibilitySize)
    }

    @ViewBuilder
    private var rosterContent: some View {
        switch rosterPresentation {
        case .fullScreenLoading:
            Spacer()
            ProgressView("Loading students…").controlSize(.large)
            Spacer()
        case .loadFailed:
            Spacer()
            ContentUnavailableView {
                Label("Couldn't Load Students", systemImage: "exclamationmark.triangle")
            } description: {
                Text("The student list failed to load. Retry, or use the paper sheet.")
            } actions: {
                Button("Retry") {
                    Task { await load() }
                }
            }
            Spacer()
        case .noClasses:
            Spacer()
            ContentUnavailableView(
                "No Classes Today",
                systemImage: "calendar",
                description: Text("No tuition classes are scheduled for today.")
            )
            Spacer()
        case .roster:
            if shouldShowKioskSearchBar(isAdminMode: isAdminMode, isSelectionMode: isSelectionMode) {
                kioskGrid
                    .searchable(text: $searchText, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search students")
                    .autocorrectionDisabled()
            } else {
                kioskGrid
            }
        }
    }

    private var kioskGrid: some View {
        let visibleEntries = filteredEntries
        return ScrollView {
            if scrollNotices { notices }
            kioskSummary
            if visibleEntries.isEmpty {
                ContentUnavailableView.search(text: searchText)
                    .padding(.top, 60)
            } else {
                LazyVGrid(columns: columns, spacing: 16) {
                    ForEach(visibleEntries) { entry in
                        KioskCard(
                            entry: entry,
                            isPending: roster.pendingIds.contains(entry.studentId),
                            isAdminMode: isAdminMode,
                            isSelectionMode: isSelectionMode,
                            isSelected: selectedCards[entry.studentId] != nil,
                            showPhoto: featureFlags.isEnabled(.studentPhotos)
                        ) { action in
                            Task { await handle(action, for: entry) }
                        } onToggleSelection: {
                            guard isAdminMode, isSelectionMode, bulkRequest == nil else { return }
                            if selectedCards[entry.studentId] != nil {
                                selectedCards.removeValue(forKey: entry.studentId)
                            } else {
                                selectedCards[entry.studentId] = entry
                            }
                        }
                    }
                }
                .padding(24)
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await load() }
    }

    private var kioskSummary: some View {
        let students = entries
        let attended = students.lazy.filter(\.isAttending).count
        let date = Date().formatted(Date.FormatStyle(
            date: .abbreviated, time: .omitted, timeZone: AttendanceService.singaporeTimeZone
        ))
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
            : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            Text(date).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text("\(attended) / \(students.count) attended")
                .fontWeight(.semibold)
                .monospacedDigit()
        }
        .font(.subheadline)
        .padding(.horizontal, 24)
        .padding(.top, 12)
    }

    @ViewBuilder
    private var notices: some View {
        if !network.isConnected {
            Label(kioskOfflineBannerText, systemImage: "wifi.slash")
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity)
                .padding(.horizontal)
                .padding(.vertical, 10)
                .background(.orange.opacity(0.2))
        }
        if let staffNotice {
            Label(staffNotice, systemImage: "exclamationmark.triangle")
                .font(.callout.weight(.medium))
                .padding()
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ToolbarContentBuilder
    private var kioskToolbar: some ToolbarContent {
        if isSelectionMode {
            ToolbarItem(placement: .cancellationAction) {
                Button("Cancel", role: .cancel, action: endSelection)
            }
        } else {
            if isAdminMode {
                ToolbarItem(placement: .topBarLeading) {
                    Text("ADMIN")
                        .font(.caption.bold())
                        .accessibilityIdentifier("kiosk.admin")
                        .accessibilityLabel("Admin mode")
                }
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                if !entries.isEmpty && featureFlags.isEnabled(.qrSignIn) {
                    Button("Scan QR to Sign In", systemImage: "qrcode.viewfinder") {
                        showQRScanner = true
                    }
                }
                if isAdminMode {
                    Menu("Kiosk actions", systemImage: "ellipsis") {
                        staffActions(hasStudents: !entries.isEmpty)
                    }
                } else {
                    unlockControl
                }
            }
        }
    }

    @ViewBuilder
    private func staffActions(hasStudents: Bool) -> some View {
        if hasStudents {
            Button("Select students", systemImage: "checkmark.circle") {
                selectedCards = [:]
                isSelectionMode = true
            }
        }
        if featureFlags.isEnabled(.studySpaceTracking) {
            Button("Study Space", systemImage: "studentdesk") { showStudySpace = true }
        }
        Button("Kiosk Settings", systemImage: "gearshape") { showSettings = true }
    }

    private var unlockControl: some View {
        Image(systemName: "lock.fill")
            .font(.title3)
            .frame(minWidth: 44, minHeight: 44)
            .background(.quaternary, in: Circle())
            .contentShape(Circle())
            .onLongPressGesture(minimumDuration: 1.5) { showPINEntry = true }
            .onTapGesture {
                if DemoMode.isActive { showPINEntry = true }
            }
            .accessibilityLabel("Unlock")
            .accessibilityHint(DemoMode.isActive ? "Tap to unlock" : "Hold to unlock")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { showPINEntry = true }
    }

    // MARK: - Selection

    private func endSelection() {
        bulkRequest = nil
        pendingBulk = nil
        isSelectionMode = false
        selectedCards = [:]
        showStatusInfo = false
    }

    private var bulkConfirmTitle: String {
        guard let bulk = pendingBulk else { return "" }
        if case .dismiss(let plan) = bulk {
            let count = plan.eligible.count
            return "Dismiss \(count) student\(count == 1 ? "" : "s")?"
        }
        return "Mark \(selectedCards.count) as \(bulk.title)?"
    }

    private func runBulk(_ bulk: PendingBulkAction) {
        pendingBulk = nil
        guard isAdminMode, isSelectionMode, bulkRequest == nil, !selectedCards.isEmpty,
              let start = currentScope, roster.scope == start else { return }
        let request = UUID()
        let authorizedScope: @MainActor () -> KioskRoster.Scope? = {
            isAdminMode && bulkRequest == request && currentScope == start ? start : nil
        }

        @MainActor
        func finish(_ failed: Set<UUID>, total: Int, guidance: String) async {
            guard authorizedScope() != nil else { return }
            guard !failed.isEmpty else {
                staffNotice = nil
                endSelection()
                return
            }
            await load()
            guard authorizedScope() != nil else { return }
            bulkRequest = nil
            selectedCards = selectedCards.filter { failed.contains($0.key) }
            error = AppError("\(failed.count) of \(total) unconfirmed. \(guidance)")
        }

        let action: KioskAction
        switch bulk {
        case .dismiss(let plan):
            guard !plan.eligible.isEmpty else { return }
            bulkRequest = request
            Task {
                let failed = await roster.dismiss(plan, currentScope: authorizedScope,
                                                  record: AttendanceService.shared.recordDismissal)
                await finish(failed, total: plan.eligible.count,
                             guidance: "Check each selected student. Dismissal may have saved for only one class.")
            }
            return
        case .status(.present): action = .markPresent
        case .status(.late): action = .markLate
        case .status(.absent): action = .markAbsent(informed: nil)
        case .absent(let informed): action = .markAbsent(informed: informed)
        case .clear: action = .clearAttendance
        }
        if let notice = kioskSelectionClosureNotice(selectedCards, entries: entries) {
            error = AppError(notice)
            return
        }
        let targets = Array(selectedCards.values)
        guard !targets.contains(where: { kioskActionRequiresUndo(action, for: $0) }) else {
            error = AppError(kioskUndoRequiredNotice)
            return
        }
        bulkRequest = request
        Task {
            let failed = await roster.saveBulk(targets, currentScope: authorizedScope) { entry in
                try await perform(action, for: entry)
            }
            await finish(failed, total: targets.count,
                         guidance: "Review attendance on the selected cards. Deselect and reselect changed cards before trying again.")
        }
    }

    // MARK: - Actions

    private func load() async {
        if roster.scope != currentScope {
            endSelection()
            searchText = ""
        }
        let started = Date()
        do {
            guard let counts = try await roster.load(
                currentScope: { currentScope },
                fetchEntries: AttendanceService.shared.fetchKioskEntries
            ) else { return }
            Analytics.shared.track(.ops, name: "kiosk_load", properties: [
                "class_count": .integer(counts.classCount),
                "entry_count": .integer(counts.entryCount),
                "duration_ms": Analytics.ms(since: started),
            ])
            staffNotice = nil
        } catch {
            self.error = AppError("Failed to load kiosk data", underlyingError: error)
            if !shouldPresentKioskErrorAlert(isAdminMode: isAdminMode), !entries.isEmpty {
                staffNotice = kioskStudentFacingRefreshFailureNotice
            }
        }
    }

    enum KioskAction {
        case signIn, markLate, markPresent, clearAttendance
        case markAbsent(informed: Bool?)
        case markDismissed, undoDismissal
        case addLateReason(String)
    }

    /// Student mode may only use the normal sign-in path. Keep this policy beside the
    /// mutation handler so callers cannot rely on button/context-menu visibility alone.
    static func isActionAuthorized(_ action: KioskAction, isAdminMode: Bool) -> Bool {
        isKioskActionAuthorized(action, isAdminMode: isAdminMode)
    }

    @discardableResult
    private func handle(_ action: KioskAction, for entry: KioskEntry) async -> Bool {
        guard Self.isActionAuthorized(action, isAdminMode: isAdminMode),
              let start = currentScope, entry.ownerUserId == start.owner else { return false }
        do {
            let saved = try await roster.save(entry, currentScope: { currentScope }) { entry in
                try await perform(action, for: entry)
            }
            if saved { staffNotice = nil }
            return saved
        } catch {
            // A conflict or lost response needs a fresh observation before the next tap.
            guard currentScope == start else { return false }
            await load()
            guard currentScope == start else { return false }
            if shouldPresentKioskErrorAlert(isAdminMode: isAdminMode) {
                self.error = AppError("Action failed", underlyingError: error)
            } else {
                staffNotice = kioskStudentFacingActionFailureNotice
            }
            return false
        }
    }

    private func perform(_ action: KioskAction, for entry: KioskEntry) async throws -> KioskRoster.Change? {
        guard Self.isActionAuthorized(action, isAdminMode: isAdminMode) else { return nil }
        guard !kioskActionRequiresUndo(action, for: entry) else {
            error = AppError(kioskUndoRequiredNotice)
            return nil
        }
        let service = AttendanceService.shared
        switch action {
        case .signIn:
            guard entry.status == nil, !entry.isDismissed else { return nil }
            return .attendance(try await service.signInKioskSessions(entry: entry))
        case .markLate:
            return .attendance(try await service.markKioskAttendance(entry: entry, status: .late))
        case .markPresent:
            return .attendance(try await service.markKioskAttendance(entry: entry, status: .present))
        case .markAbsent(let informed):
            return .attendance(try await service.markKioskAttendance(
                entry: entry, status: .absent, absenceInformed: informed))
        case .clearAttendance:
            return .attendance(try await service.clearKioskAttendance(entry: entry))
        case .markDismissed:
            let times = try await entry.recordDismissals(using: service.recordDismissal)
            return times.isEmpty ? nil : .dismissal(times)
        case .undoDismissal:
            guard entry.isDismissed else { return nil }
            for session in entry.sessions {
                try await service.undoDismissal(sessionId: session.id, studentId: entry.studentId)
            }
            return .dismissal([:])
        case .addLateReason(let reason):
            guard entry.status == .late else { return nil }
            return .attendance(try await service.markKioskAttendance(
                entry: entry, status: .late, lateReason: reason))
        }
    }

    @MainActor
    private func preparePIN() async {
        await KioskPINStore.initializeIfNeeded()
        guard !Task.isCancelled else { return }
        let original = storedPIN
        let scope = currentScope
        guard !original.isEmpty, !DemoMode.isActive else {
            if original.isEmpty { showPINEntry = false }
            pinNeedsRecovery = false
            return
        }
        let prepared = try? await KioskPINStore.current.prepare(original, salt: kioskPINSalt)
        guard !Task.isCancelled, UIApplication.shared.applicationState == .active,
              storedPIN == original, currentScope == scope, !DemoMode.isActive else { return }
        guard let prepared else {
            if !pinNeedsRecovery { requirePINRecovery() }
            return
        }
        pinNeedsRecovery = false
        if prepared != original { storedPIN = prepared }
    }

    private func requirePINRecovery() {
        kioskSecurity.revoke()
        isLocked = true
        showSettings = false
        pinNeedsRecovery = true
        showPINEntry = true
    }

    @MainActor
    private func resetKioskPINAfterDeviceOwnerAuthentication(unlockID: UUID, expectedPIN: String) async -> Bool {
        guard await Biometrics.authenticate(
            reason: "Authenticate to reset the kiosk PIN",
            policy: .deviceOwnerAuthentication
        ), !Task.isCancelled, showPINEntry, kioskSecurity.unlockID == unlockID,
           storedPIN == expectedPIN else { return false }

        pinNeedsRecovery = false
        kioskSecurity.replacePIN(with: "")
        withAnimation(.easeInOut(duration: 0.2)) { showPINEntry = false }
        showPINResetAlert = true
        Analytics.shared.track(.ops, name: "admin_pin_reset")
        return true
    }

    /// QR sign-in (flag `qr_sign_in`): resolves the payload to a kiosk entry and runs
    /// the exact same path as tapping the card. Returns the feedback line shown in the scanner.
    private func handleScannedPayload(_ payload: String) async -> String {
        guard let id = AttendanceService.studentId(fromQRPayload: payload) else {
            Analytics.shared.track(.ops, name: "qr_scan", properties: ["ok": .bool(false)])
            return String(localized: "Not a student QR code")
        }
        Analytics.shared.track(.ops, name: "qr_scan", properties: ["ok": .bool(true)])
        guard let entry = entries.first(where: { $0.studentId == id }) else {
            return String(localized: "Student not found for today's classes")
        }
        guard !entry.isDismissed else {
            return "\(entry.fullName) — \(String(localized: "already dismissed"))"
        }
        if let notice = entry.signInClosedNotice { return notice }
        switch entry.status {
        case nil:
            if await handle(.signIn, for: entry),
               let updated = entries.first(where: { $0.studentId == id }), updated.isAttending,
               let status = updated.status {
                let label = status == .late ? String(localized: "Late") : String(localized: "On Time")
                return "\(updated.fullName) — \(label)"
            }
            return String(localized: "Sign-in failed — please try again")
        case .absent:
            let suffix: String
            switch entry.absenceInformed {
            case .some(true):  suffix = " (informed)"
            case .some(false): suffix = " (no notice)"
            case .none:        suffix = ""
            }
            return "\(entry.fullName) — \(String(localized: "marked Absent, ask a teacher"))\(suffix)"
        default:
            return "\(entry.fullName) — \(String(localized: "already signed in"))"
        }
    }
}
