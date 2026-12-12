import SwiftUI

// Unified route for all navigation out of SessionListView
private enum SessionRoute: Identifiable {
    case live(Session, owner: UUID)
    case detail(Session)
    case edit(Session)

    var id: UUID {
        switch self {
        case .live(let s, _), .detail(let s), .edit(let s): return s.id
        }
    }
}

struct SessionListView: View {
    let tavClass: TAVClass

    @EnvironmentObject var authManager: AuthManager
    @EnvironmentObject private var featureFlags: FeatureFlagStore
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var sessions: [Session] = []
    @State private var sessionReload = 0
    @State private var reloadAfterAction = false
    @State private var isLoading = true
    @State private var isStartingClass = false
    @State private var isEndingClass = false
    @State private var showEndClassConfirm = false
    @State private var sessionEndNotice: String?
    @State private var route: SessionRoute? = nil
    @State private var showingEnrollment = false
    @State private var showingTutorAssignment = false
    @State private var showingPastSessionForm = false
    @StateObject private var network = NetworkMonitor()
    @State private var error: AppError? = nil
    @State private var loadError: AppError? = nil
    @State private var sessionsLoadFailed = false

    // Punctuality stats
    @State private var punctuality: PunctualitySummary? = nil

    // Substitution
    @State private var tutors: [TutorDirectoryEntry]?
    @State private var tutorLoadFailed = false
    @State private var tutorRetry = 0
    @State private var sessionForSubstitute: Session? = nil

    private var isAdmin: Bool { authManager.currentProfile?.role == "admin" }

    private var needsTutors: Bool {
        guard tavClass.canManageSessions == true, tutors == nil else { return false }
        if showingPastSessionForm || sessionForSubstitute != nil { return true }
        let today = todayDateString()
        return sessions.contains { $0.subTutorId != nil && $0.sessionDate < today }
    }

    private let dateFormatter: DateFormatter = {
        let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"
        f.locale = Locale(identifier: "en_US_POSIX"); return f
    }()
    private let prettyFormatter: DateFormatter = {
        let f = DateFormatter(); f.dateStyle = .medium; f.timeStyle = .none; return f
    }()
    private let timeFormatter: DateFormatter = {
        let f = DateFormatter(); f.dateStyle = .none; f.timeStyle = .short; return f
    }()

    // MARK: - Computed punctuality percentages

    private var onTimePct: String {
        guard let p = punctuality, p.totalCount > 0 else { return "—" }
        return "\(Int((Double(p.presentCount) / Double(p.totalCount) * 100).rounded()))%"
    }
    private var latePct: String {
        guard let p = punctuality, p.totalCount > 0 else { return "—" }
        return "\(Int((Double(p.lateCount) / Double(p.totalCount) * 100).rounded()))%"
    }
    private var absentPct: String {
        guard let p = punctuality, p.totalCount > 0 else { return "—" }
        return "\(Int((Double(p.absentCount) / Double(p.totalCount) * 100).rounded()))%"
    }

    var body: some View {
        Group {
            if isLoading && sessions.isEmpty {
                ProgressView("Loading sessions…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if sessions.isEmpty && sessionsLoadFailed {
                ContentUnavailableView {
                    Label("Could Not Load Sessions", systemImage: "exclamationmark.triangle")
                } description: {
                    Text("Check your connection and try again.")
                } actions: {
                    Button("Retry") { sessionReload += 1 }
                }
            } else {
                let today = todayDateString()
                let pastSessions = sessions.filter { $0.sessionDate < today }
                List {
                    // Class-wide analytics remain owner/admin-only. Substitutes
                    // receive just the sessions covered by their appointment.
                    if tavClass.canManageSessions == true {
                        Section {
                            let layout = dynamicTypeSize.isAccessibilitySize
                                ? AnyLayout(VStackLayout(spacing: 10))
                                : AnyLayout(HStackLayout())
                            layout {
                                statCol("On Time", value: onTimePct, color: .green)
                                Divider()
                                statCol("Late", value: latePct, color: .orange)
                                Divider()
                                statCol("Absent", value: absentPct, color: .red)
                            }
                            .frame(minHeight: 56)
                        } header: { Text("Last 30 Days") }
                    }

                    // Today's class controls — state-driven
                    Section {
                        todayClassControls(session: sessions.first { $0.sessionDate == today })
                            .disabled(isLoading)
                        if let sessionEndNotice {
                            Label(sessionEndNotice, systemImage: "exclamationmark.triangle")
                                .font(.callout)
                        }
                    }

                    if pastSessions.isEmpty {
                        Section {
                            Text("No past sessions yet.").foregroundStyle(.secondary)
                        }
                    } else {
                        Section("Past Sessions") {
                            if tutorLoadFailed && needsTutors { tutorStatus }
                            ForEach(pastSessions) { session in
                                Button {
                                    route = .detail(session)
                                } label: {
                                    HStack {
                                        sessionRow(session)
                                        Spacer()
                                        Image(systemName: "chevron.right")
                                            .font(.caption)
                                            .foregroundStyle(.tertiary)
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .swipeActions(edge: .leading) {
                                    if tavClass.canManageSessions == true
                                        && featureFlags.isEnabled(.retrospectiveSessions) {
                                        Button {
                                            route = .edit(session)
                                        } label: {
                                            Label("Edit Session", systemImage: "pencil")
                                        }
                                        .tint(.blue)
                                    } else if tavClass.canManageSessions == true {
                                        Button {
                                            sessionForSubstitute = session
                                        } label: {
                                            Label("Substitute", systemImage: "person.2.badge.key")
                                        }
                                        .tint(.indigo)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle(tavClass.name)
        .analyticsScreen("session_list")
        .navigationBarTitleDisplayMode(.large)
        .navigationDestination(isPresented: Binding(
            get: { route != nil },
            set: { if !$0 { route = nil } }
        )) {
            switch route {
            case .live(let s, let owner):
                RosterView(session: s, tavClass: tavClass, owner: owner)
            case .detail(let s):
                SessionDetailView(session: s, tavClass: tavClass)
            case .edit(let s):
                HistoricalSessionEditorView(session: s, tavClass: tavClass) { _ in
                    sessionReload += 1
                }
            case nil:
                EmptyView()
            }
        }
        .toolbar {
            if tavClass.canManageSessions == true
                && featureFlags.isEnabled(.retrospectiveSessions) {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        showingPastSessionForm = true
                    } label: {
                        Label("Add Past Session", systemImage: "calendar.badge.plus")
                    }
                }
            }
            if isAdmin {
                ToolbarItemGroup(placement: .primaryAction) {
                    Button {
                        showingTutorAssignment = true
                    } label: {
                        Label("Assign Teacher", systemImage: "person.2.badge.gearshape")
                    }
                    Button {
                        showingEnrollment = true
                    } label: {
                        Label("Manage Students", systemImage: "person.badge.plus")
                    }
                }
            }
        }
        .sheet(isPresented: $showingEnrollment) {
            EnrollmentView(tavClass: tavClass)
        }
        .sheet(isPresented: $showingTutorAssignment) {
            TutorAssignmentView(tavClass: tavClass)
        }
        .sheet(isPresented: $showingPastSessionForm) {
            PastSessionFormView(
                tavClass: tavClass, sessions: sessions, tutors: tutors ?? [],
                onCreated: { session in
                    route = .edit(session)
                    sessionReload += 1
                },
                onExisting: { session in route = .edit(session) })
            .safeAreaInset(edge: .bottom) { tutorStatus }
        }
        .sheet(item: $sessionForSubstitute) { session in
            SubstituteTutorSheet(session: session, tutors: tutors ?? []) {
                sessionReload += 1
            }
            .safeAreaInset(edge: .bottom) { tutorStatus }
        }
        // Also refresh on return from the roster. Leaving the list cancels stale reads.
        .task(id: sessionReload) { [sessionReload] in
            await loadSessions(request: sessionReload)
        }
        .task {
            if tavClass.canManageSessions == true { await loadPunctuality() }
        }
        .task(id: needsTutors ? tutorRetry : nil) {
            if needsTutors { await loadTutors() }
        }
        .errorAlert(error: $error)
        .errorAlertWithRetry(error: $loadError) {
            sessionReload += 1
        }
    }

    // MARK: - Today class controls

    @ViewBuilder
    private func todayClassControls(session: Session?) -> some View {
        if tavClass.canOperateTodaySession != true {
            Label(
                "Recent substitute access is read-only. You are not assigned to today's session.",
                systemImage: "clock.badge.exclamationmark"
            )
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .padding(.vertical, 8)
        } else if let session {
            if session.endedAt != nil {
                // Ended sessions are immutable; staff may still review the roster.
                openRow(session: session, title: "View Ended Class", subtitle: "Ended \(timeFormatter.string(from: session.endedAt!))")
            } else if session.startedAt != nil {
                // Class in progress — return or end
                openRow(session: session, title: "Return to Class", subtitle: "Started \(timeFormatter.string(from: session.startedAt!))")
                endClassRow(session: session)
            } else {
                // Session row exists but not yet started
                startRow(session: session)
            }
        } else {
            startRow(session: nil)
        }
    }

    private func startRow(session: Session?) -> some View {
        Button {
            Task { await perform(.start(session)) }
        } label: {
            HStack {
                Image(systemName: "play.circle.fill")
                    .font(.title2)
                Text("Start Today's Class")
                    .font(.headline)
                Spacer()
                if isStartingClass { ProgressView() }
            }
            .foregroundStyle(isStartingClass ? Color.gray : Color.white)
            .padding(.vertical, 8)
            .padding(.horizontal, 4)
            .frame(maxWidth: .infinity)
        }
        .listRowBackground(
            RoundedRectangle(cornerRadius: 10)
                .fill(isStartingClass ? Color.blue.opacity(0.5) : Color.blue)
                .padding(.vertical, 2)
        )
        .disabled(isStartingClass || isEndingClass)
    }

    private func openRow(session: Session, title: LocalizedStringKey, subtitle: String) -> some View {
        Button {
            Task { await perform(.open(session)) }
        } label: {
            HStack {
                Image(systemName: "play.circle.fill")
                    .font(.title2)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title)
                        .font(.headline)
                    Text(subtitle)
                        .font(.caption)
                        .opacity(0.85)
                }
                Spacer()
                if isStartingClass { ProgressView() }
            }
            .foregroundStyle(isStartingClass ? Color.gray : Color.white)
            .padding(.vertical, 8)
            .padding(.horizontal, 4)
            .frame(maxWidth: .infinity)
        }
        .listRowBackground(
            RoundedRectangle(cornerRadius: 10)
                .fill(isStartingClass ? Color.blue.opacity(0.5) : Color.blue)
                .padding(.vertical, 2)
        )
        .disabled(isStartingClass || isEndingClass)
    }

    private func endClassRow(session: Session) -> some View {
        Button(role: .destructive) {
            showEndClassConfirm = true
        } label: {
            if isEndingClass {
                ProgressView("Ending class…")
            } else {
                Label("End Class", systemImage: "stop.circle")
            }
        }
        .disabled(isEndingClass || isStartingClass)
        .endClassConfirmation(isPresented: $showEndClassConfirm) {
            Task { await perform(.end(session)) }
        }
    }

    // MARK: - Subviews

    @ViewBuilder
    private var tutorStatus: some View {
        if needsTutors {
            if tutorLoadFailed {
                Button("Retry Loading Tutors") { tutorRetry += 1 }
                    .padding()
            } else {
                ProgressView("Loading tutors…").padding()
            }
        }
    }

    private func statCol(_ title: String, value: String, color: Color) -> some View {
        VStack(spacing: 2) {
            Text(value)
                .font(.title3.bold())
                .foregroundStyle(color)
            Text(title)
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    private func sessionRow(_ session: Session) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(formattedDate(session.sessionDate)).font(.headline)
                Spacer()
                if let subId = session.subTutorId,
                   let tutor = tutors?.first(where: { $0.id == subId }) {
                    Text("Sub: \(tutor.fullName.split(separator: " ").first.map(String.init) ?? tutor.fullName)")
                        .font(.caption2)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color.indigo.opacity(0.15))
                        .foregroundStyle(.indigo)
                        .clipShape(Capsule())
                }
            }
            HStack(spacing: 8) {
                if let startedAt = session.startedAt {
                    Label(timeFormatter.string(from: startedAt), systemImage: "clock")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                if let topic = session.topic, !topic.isEmpty {
                    Text(topic).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .padding(.vertical, 2)
    }

    // MARK: - Actions

    private var currentOwner: UUID? {
        guard let owner = authManager.currentProfile?.id,
              owner == AttendanceService.shared.currentUserId else { return nil }
        return owner
    }

    private func isCurrent(_ owner: UUID, _ accessID: UUID) -> Bool {
        !Task.isCancelled && owner == currentOwner && accessID == authManager.deviceAccess.sessionID
    }

    private func loadSessions(request: Int) async {
        guard !Task.isCancelled, request == sessionReload else { return }
        guard !isStartingClass, !isEndingClass else {
            reloadAfterAction = true
            return
        }
        isLoading = true
        defer {
            if !Task.isCancelled && request == sessionReload { isLoading = false }
        }
        guard let owner = currentOwner else {
            sessionsLoadFailed = true
            loadError = AppError("Failed to load sessions")
            return
        }
        let accessID = authManager.deviceAccess.sessionID
        do {
            let loaded = try await AttendanceService.shared.fetchSessions(for: tavClass.id)
            guard request == sessionReload, isCurrent(owner, accessID) else { return }
            sessions = loaded
            sessionEndNotice = nil
            sessionsLoadFailed = false
            loadError = nil
            let today = todayDateString()
            if let session = loaded.first(where: { $0.sessionDate == today }),
               AttendanceService.shouldAutoEnd(session, for: tavClass) {
                await perform(.end(session), automatic: true)
            }
        } catch {
            guard request == sessionReload, isCurrent(owner, accessID) else { return }
            sessionsLoadFailed = true
            loadError = AppError("Failed to load sessions", underlyingError: error)
        }
    }

    private func perform(_ action: AttendanceService.TodaySessionAction, automatic: Bool = false) async {
        guard !Task.isCancelled, automatic || !isLoading, !isStartingClass, !isEndingClass,
              tavClass.canOperateTodaySession == true, let owner = currentOwner else { return }
        let accessID = authManager.deviceAccess.sessionID
        let failure: String
        switch action {
        case .start:
            isStartingClass = true
            failure = "Failed to start class"
            Analytics.shared.track(.tap, name: "start_session", properties: ["screen": .string("session_list")])
        case .open:
            isStartingClass = true
            failure = "Failed to open class"
        case .end:
            isEndingClass = true
            failure = automatic ? "Failed to auto-end session" : "Failed to end class"
            if !automatic {
                Analytics.shared.track(.tap, name: "end_session", properties: ["screen": .string("session_list")])
            }
        }
        defer {
            isStartingClass = false
            isEndingClass = false
            if reloadAfterAction {
                reloadAfterAction = false
                sessionReload += 1
            }
        }
        let service = AttendanceService.shared
        do {
            let fresh = try await service.performSessionAction(action, for: tavClass, ownerUserId: owner)
            guard isCurrent(owner, accessID) else { return }
            sessionEndNotice = nil
            if let i = sessions.firstIndex(where: { $0.sessionDate == fresh.sessionDate }) {
                sessions[i] = fresh
            } else {
                sessions.insert(fresh, at: 0)
            }
            if case .end = action { return }
            route = .live(fresh, owner: owner)
        } catch let blocked as PendingAttendanceStore.SessionEndBlocked {
            guard isCurrent(owner, accessID) else { return }
            sessionEndNotice = blocked.localizedDescription
        } catch {
            guard isCurrent(owner, accessID) else { return }
            self.error = AppError(failure, underlyingError: error)
        }
    }

    private func loadPunctuality() async {
        guard !Task.isCancelled, let owner = currentOwner else { return }
        let accessID = authManager.deviceAccess.sessionID
        do {
            let summary = try await AttendanceService.shared.fetchClassPunctuality(classId: tavClass.id)
            guard isCurrent(owner, accessID) else { return }
            punctuality = summary
        } catch {
            guard isCurrent(owner, accessID) else { return }
            self.error = AppError("Failed to load punctuality stats", underlyingError: error)
        }
    }

    private func loadTutors() async {
        guard !Task.isCancelled, needsTutors else { return }
        guard let owner = currentOwner else {
            tutorLoadFailed = true
            return
        }
        let accessID = authManager.deviceAccess.sessionID
        tutorLoadFailed = false
        let loaded = try? await AttendanceService.shared.fetchTutorDirectory()
        guard isCurrent(owner, accessID), needsTutors else { return }
        tutors = loaded
        tutorLoadFailed = loaded == nil
    }

    private func todayDateString() -> String {
        AttendanceService.ymdFormatter.string(from: Date())
    }

    private func formattedDate(_ isoDate: String) -> String {
        guard let date = dateFormatter.date(from: isoDate) else { return isoDate }
        return prettyFormatter.string(from: date)
    }
}

// MARK: - SubstituteTutorSheet

private struct SubstituteTutorSheet: View {
    let session: Session
    let tutors: [TutorDirectoryEntry]
    let onSave: () -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var isSaving = false
    @State private var error: AppError? = nil

    var body: some View {
        NavigationStack {
            List {
                if session.subTutorId != nil {
                    Section {
                        Button(role: .destructive) {
                            Task { await setSubstitute(nil) }
                        } label: {
                            Label("Remove Substitute", systemImage: "person.badge.minus")
                        }
                        .disabled(isSaving)
                    }
                }

                Section("Select Substitute") {
                    ForEach(tutors) { tutor in
                        Button {
                            Task { await setSubstitute(tutor.id) }
                        } label: {
                            HStack {
                                Text(tutor.fullName)
                                    .foregroundStyle(.primary)
                                Spacer()
                                if session.subTutorId == tutor.id {
                                    Image(systemName: "checkmark")
                                        .foregroundStyle(.blue)
                                }
                                if isSaving { ProgressView() }
                            }
                        }
                        .disabled(isSaving)
                    }
                }
            }
            .navigationTitle("Set Substitute")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            .errorAlert(error: $error)
        }
    }

    private func setSubstitute(_ tutorId: UUID?) async {
        isSaving = true
        do {
            try await AttendanceService.shared.setSessionSubstitute(sessionId: session.id, tutorId: tutorId)
            onSave()
            dismiss()
        } catch {
            // Don't dismiss on failure — surface it so the change isn't silently lost.
            self.error = AppError("Could not update the substitute tutor.", underlyingError: error)
        }
        isSaving = false
    }
}
