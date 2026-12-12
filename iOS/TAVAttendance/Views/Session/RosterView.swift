import SwiftUI

struct RosterSnapshot {
    var entries: [RosterEntry] = []
    private(set) var revision = 0
    private(set) var requiresReload = false

    @discardableResult
    mutating func beginRequest() -> Int {
        revision += 1
        return revision
    }

    mutating func acknowledgeReplay(_ batch: [PendingAttendanceRecord], sessionId: UUID) {
        guard batch.contains(where: { $0.sessionId == sessionId }) else { return }
        // Replay only returns totals. A conflict can invalidate any row in the
        // batch, so no old observation is safe to use for another offline edit.
        beginRequest()
        entries.removeAll()
        requiresReload = true
    }

    mutating func install(_ updated: [RosterEntry], revision: Int) -> Bool {
        guard revision == self.revision else { return false }
        entries = updated
        requiresReload = false
        return true
    }
}

extension View {
    func endClassConfirmation(isPresented: Binding<Bool>, confirm: @escaping () -> Void) -> some View {
        confirmationDialog("End Class", isPresented: isPresented, titleVisibility: .visible) {
            Button("End Class", role: .destructive, action: confirm)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Students can no longer be marked after the class ends. The roster remains available for review.")
        }
    }
}

struct RosterView: View {
    let session: Session
    let tavClass: TAVClass
    let owner: UUID

    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @EnvironmentObject private var featureFlags: FeatureFlagStore
    @State private var roster = RosterSnapshot()
    @State private var showSessionNotes = false
    @State private var sessionNotes: String? = nil
    @State private var isLoading = true
    @State private var isSaving = false
    @State private var isEndingClass = false
    @State private var showEndClassConfirm = false
    @State private var showMarkAbsentConfirm = false
    @State private var endClassError: String? = nil
    @State private var error: AppError? = nil
    @State private var loadError: AppError? = nil
    @State private var rosterLoadFailed = false
    @StateObject private var network = NetworkMonitor()
    @ObservedObject private var pendingStore = PendingAttendanceStore.shared

    // Only one write runs at once. Once it finishes the queue or the server
    // receipt owns the mark, including clears and rejected offline changes.
    @State private var savingMark: (studentId: UUID, mark: RosterPendingMarks.Mark)? = nil
    @State private var syncFailed = false

    @State private var selectedStudent: RosterEntry? = nil

    private let displayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        f.locale = Locale(identifier: "en_US_POSIX")
        return f
    }()

    private let prettyFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateStyle = .medium
        f.timeStyle = .none
        return f
    }()

    private let timeFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateStyle = .none
        f.timeStyle = .short
        return f
    }()

    var body: some View {
        let pending = pendingMarks
        let unmarkedCount = roster.entries.lazy.filter { effectiveStatus(for: $0, pending: pending) == nil }.count
        Group {
            if isLoading || (isSaving && roster.requiresReload) {
                ProgressView("Loading roster…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if roster.entries.isEmpty && !pending.hasPending {
                emptyRoster
            } else {
                rosterList(pending: pending)
            }
        }
        .navigationTitle(navigationTitle)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if session.endedAt == nil && featureFlags.isEnabled(.sessionNotes) {
                    Button {
                        showSessionNotes = true
                    } label: {
                        Label("Session Notes", systemImage: "note.text")
                    }
                }
                if !network.isConnected {
                    Label("Offline", systemImage: "wifi.slash")
                        .foregroundStyle(.orange)
                        .labelStyle(.iconOnly)
                }
                if network.isConnected && pending.hasPending {
                    Button {
                        Task { await syncPending() }
                    } label: {
                        Label("Sync", systemImage: "arrow.triangle.2.circlepath")
                    }
                    .disabled(isLoading || isSaving || isEndingClass)
                }
                if session.endedAt == nil && unmarkedCount > 0 {
                    Button {
                        showMarkAbsentConfirm = true
                    } label: {
                        Label("Mark Rest Absent", systemImage: "person.fill.xmark")
                    }
                    .disabled(editingLocked)
                }
                if session.endedAt != nil {
                    Label("Ended", systemImage: "lock.fill")
                        .foregroundStyle(.secondary)
                } else if isEndingClass {
                    ProgressView()
                } else {
                    Button("End Class", role: .destructive) {
                        showEndClassConfirm = true
                    }
                    .disabled(editingLocked || !pending.byStudent.isEmpty)
                }
            }
        }
        .confirmationDialog(
            "Mark Remaining as Absent",
            isPresented: $showMarkAbsentConfirm,
            titleVisibility: .visible
        ) {
            Button("Mark \(unmarkedCount) Absent (no notice)", role: .destructive) {
                Task { await markAllUnmarkedAbsent() }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("\(unmarkedCount) student\(unmarkedCount == 1 ? " is" : "s are") Not Here Yet. Mark them all as Absent (no notice)? Bulk end-of-class marking means nobody told us in advance.")
        }
        .endClassConfirmation(isPresented: $showEndClassConfirm) {
            Task { await endClass() }
        }
        .alert("Could Not End Class", isPresented: Binding(
            get: { endClassError != nil },
            set: { if !$0 { endClassError = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(endClassError ?? "")
        }
        .errorAlert(error: $error)
        .errorAlertWithRetry(error: $loadError) {
            Task { await loadRoster() }
        }
        .sheet(isPresented: $showSessionNotes) {
            SessionNotesSheet(initial: sessionNotes ?? session.notes ?? "") { text in
                let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                try await AttendanceService.shared.updateSessionNotes(id: session.id, notes: trimmed.isEmpty ? nil : trimmed)
                sessionNotes = trimmed
                Analytics.shared.track(.tap, name: "save_note", properties: ["screen": .string("roster")])
            }
        }
        .task {
            guard currentOwnerUserId != nil else {
                isLoading = false
                rosterLoadFailed = true
                error = AppError("Your session changed. Sign in again before marking attendance.")
                return
            }
            await loadRoster()
            if network.isConnected { await syncPending() }
        }
        .onChange(of: network.isConnected) { _, connected in
            if connected {
                Task { await syncPending() }
            }
        }
        .analyticsScreen("roster")
    }

    // MARK: - Roster List

    @ViewBuilder
    private var emptyRoster: some View {
        if roster.requiresReload || rosterLoadFailed {
            ContentUnavailableView {
                Label("Could Not Load Roster", systemImage: "exclamationmark.triangle")
            } description: {
                Text(roster.requiresReload
                     ? "Reload the latest attendance before making more changes."
                     : "Check your connection and try again.")
            } actions: {
                Button("Retry") { Task { await loadRoster() } }
            }
        } else {
            ContentUnavailableView(
                "No Students",
                systemImage: "person.3",
                description: Text("No students are enrolled in this class.")
            )
        }
    }

    private func rosterList(pending: RosterPendingMarks) -> some View {
        let needsSync = session.endedAt == nil && !pending.byStudent.isEmpty
        return List {
            if needsSync || pending.needsReconciliation || (syncFailed && pending.hasPending) {
                Section {
                    if needsSync {
                        Label("Sync attendance before ending class.", systemImage: "arrow.triangle.2.circlepath")
                    }
                    if pending.needsReconciliation {
                        Label("Some marks need review. They remain on this device. Check the website register before signing out.", systemImage: "exclamationmark.triangle")
                    }
                    if syncFailed {
                        Text("Sync failed. Unsynced marks are still on this device.")
                        Button("Retry Sync") { Task { await syncPending() } }
                            .disabled(!network.isConnected || isSaving || isLoading || isEndingClass)
                    }
                }
                .font(.callout)
            }
            if roster.entries.isEmpty {
                emptyRoster
            }
            ForEach(roster.entries) { entry in
                rosterRow(entry, pending: pending)
                    .listRowSeparator(.visible)
            }
        }
        .listStyle(.plain)
        .refreshable { await loadRoster() }
        .sheet(item: $selectedStudent) { entry in
            StudentProfileView(studentId: entry.studentId, fullName: entry.fullName)
        }
    }

    private func rosterRow(_ entry: RosterEntry, pending: RosterPendingMarks) -> some View {
        let mark = pending.byStudent[entry.studentId]
        let current = effectiveStatus(for: entry, pending: pending)
        let saving = savingMark(for: entry)
        let displayed = saving ?? mark
        let informed = displayed == nil ? entry.absenceInformed : displayed?.absenceInformed
        let summary = studentSummary(entry, current: current, informed: informed, saving: saving != nil, mark: mark)
        let controls = attendanceControls(entry, current: current, informed: informed)

        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                summary.fixedSize(horizontal: true, vertical: true)
                Spacer(minLength: 0)
                controls.fixedSize()
            }
            VStack(alignment: .leading, spacing: 8) {
                summary
                controls
            }
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder
    private func studentSummary(
        _ entry: RosterEntry, current: AttendanceStatus?, informed: Bool?, saving: Bool, mark: RosterPendingMarks.Mark?
    ) -> some View {
        let status = AttendanceStatusLabel.rosterText(for: current, absenceInformed: informed)
        let summary = VStack(alignment: .leading, spacing: 2) {
            Text(entry.fullName).font(.title3.weight(.medium))
            if saving {
                Label("\(status) · Saving…", systemImage: "arrow.triangle.2.circlepath")
            } else if let mark {
                Label("\(status) · Unsynced", systemImage: "icloud.slash")
                if current != nil {
                    Text("Marked \(timeFormatter.string(from: mark.markedAt))")
                        .foregroundStyle(.secondary)
                }
            } else if current != nil, let time = entry.markedAt {
                Text("\(status) · \(timeFormatter.string(from: time))")
                    .foregroundStyle(.secondary)
            } else {
                Text(status).foregroundStyle(.secondary)
            }
        }
        .font(.caption)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)

        if tavClass.canManageSessions == true {
            Button {
                selectedStudent = entry
            } label: {
                HStack {
                    summary
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.tertiary)
                        .accessibilityHidden(true)
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("View student profile")
        } else {
            summary
        }
    }

    @ViewBuilder
    private func attendanceControls(_ entry: RosterEntry, current: AttendanceStatus?, informed: Bool?) -> some View {
        if session.endedAt == nil {
            if dynamicTypeSize.isAccessibilitySize {
                Menu("Attendance", systemImage: "checklist") {
                    ForEach(AttendanceStatus.allCases, id: \.self) { status in
                        Button(fullLabel(for: status, absenceInformed: informed)) {
                            Task { await markAttendance(entry: entry, status: status) }
                        }
                    }
                    Button("Not Here Yet") {
                        Task { await clearAttendance(entry: entry) }
                    }
                }
                .buttonStyle(.bordered)
                .disabled(editingLocked)
                .accessibilityLabel("Attendance for \(entry.fullName)")
            } else {
                HStack(spacing: 8) {
                    ForEach(AttendanceStatus.allCases, id: \.self) { status in
                        statusButton(status: status, entry: entry, isSelected: current == status, absenceInformed: informed)
                    }
                    clearButton(entry: entry, isSelected: current == nil)
                }
            }
        }
    }

    private func statusButton(
        status: AttendanceStatus, entry: RosterEntry, isSelected: Bool, absenceInformed: Bool?
    ) -> some View {
        Button {
            guard session.endedAt == nil else { return }
            Task { await markAttendance(entry: entry, status: status) }
        } label: {
            Text(label(for: status))
                .font(.subheadline.weight(.semibold))
                .frame(minWidth: 44, minHeight: 44)
                .foregroundStyle(isSelected ? .white : color(for: status))
                .background(
                    isSelected
                        ? color(for: status)
                        : color(for: status).opacity(0.12)
                )
                .clipShape(Capsule())
                .overlay(
                    Capsule()
                        .strokeBorder(
                            isSelected ? .clear : color(for: status).opacity(0.4),
                            lineWidth: 1
                        )
                )
        }
        .buttonStyle(.plain)
        .disabled(session.endedAt != nil || editingLocked)
        .accessibilityLabel("Mark \(entry.fullName) as \(fullLabel(for: status, absenceInformed: absenceInformed))")
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func clearButton(entry: RosterEntry, isSelected: Bool) -> some View {
        Button {
            guard session.endedAt == nil else { return }
            Task { await clearAttendance(entry: entry) }
        } label: {
            Text("N")
                .font(.subheadline.weight(.semibold))
                .frame(minWidth: 44, minHeight: 44)
                .foregroundStyle(isSelected ? .white : .gray)
                .background(isSelected ? Color.gray : Color.gray.opacity(0.12))
                .clipShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(session.endedAt != nil || editingLocked)
        .accessibilityLabel("Mark \(entry.fullName) as Not Here Yet")
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    // MARK: - Computed helpers

    private var currentOwnerUserId: UUID? {
        guard pendingStore.activeOwnerUserId == owner,
              AttendanceService.shared.currentUserId == owner else { return nil }
        return owner
    }

    private var pendingMarks: RosterPendingMarks {
        pendingStore.marks(ownerUserId: currentOwnerUserId, sessionId: session.id)
    }

    private var editingLocked: Bool {
        isSaving || isEndingClass || isLoading || roster.requiresReload
    }

    private var navigationTitle: String {
        let dateStr = formattedDate(session.sessionDate)
        return "\(dateStr) · \(tavClass.name)"
    }

    private func savingMark(for entry: RosterEntry) -> RosterPendingMarks.Mark? {
        savingMark?.studentId == entry.studentId ? savingMark?.mark : nil
    }

    private func effectiveStatus(for entry: RosterEntry, pending: RosterPendingMarks) -> AttendanceStatus? {
        let local = savingMark(for: entry)
        return pending.status(for: entry, local: local?.status, cleared: local != nil && local?.status == nil)
    }

    // MARK: - Actions

    private func endClass() async {
        guard !editingLocked else { return }
        isEndingClass = true
        defer { isEndingClass = false }
        do {
            try await AttendanceService.shared.endSession(id: session.id, ownerUserId: owner)
            if currentOwnerUserId == owner { dismiss() }
        } catch {
            endClassError = error.localizedDescription
        }
    }

    private func loadRoster(afterReplay: Bool = false) async {
        guard !isSaving || afterReplay, !isEndingClass, let owner = currentOwnerUserId,
              pendingStore.activeOwnerUserId == owner else { return }
        let revision = roster.beginRequest()
        let showFullScreenLoading = roster.entries.isEmpty
        if showFullScreenLoading { isLoading = true }
        defer {
            if showFullScreenLoading && revision == roster.revision { isLoading = false }
        }
        do {
            let updated = try await Analytics.shared.time("roster_load", extra: ["screen": .string("roster")]) {
                try await AttendanceService.shared.fetchRoster(sessionId: session.id)
            }
            guard !Task.isCancelled, owner == currentOwnerUserId, pendingStore.activeOwnerUserId == owner,
                  roster.install(updated, revision: revision) else { return }
            rosterLoadFailed = false
            loadError = nil
        } catch {
            guard !Task.isCancelled, owner == currentOwnerUserId, pendingStore.activeOwnerUserId == owner,
                  revision == roster.revision else { return }
            rosterLoadFailed = true
            // The full-screen retry already explains reconciliation failures.
            if !roster.requiresReload {
                loadError = AppError("Could not load roster", underlyingError: error)
            }
        }
    }

    private func markAllUnmarkedAbsent() async {
        let pending = pendingMarks
        let unmarkedEntries = roster.entries.filter { effectiveStatus(for: $0, pending: pending) == nil }
        for entry in unmarkedEntries {
            guard currentOwnerUserId != nil, !Task.isCancelled else { return }
            // Bulk end-of-class remainder = nobody told us (absence_informed = false).
            await markAttendance(entry: entry, status: .absent, absenceInformed: false)
        }
    }

    @MainActor
    private func markAttendance(
        entry: RosterEntry, status: AttendanceStatus,
        absenceInformed: Bool? = nil
    ) async {
        guard !editingLocked else { return }
        isSaving = true
        roster.beginRequest()
        defer {
            savingMark = nil
            isSaving = false
        }
        let entry = roster.entries.first { $0.studentId == entry.studentId } ?? entry
        guard let ownerUserId = currentOwnerUserId else {
            self.error = AppError("Your session changed. Sign in again before marking attendance.")
            return
        }
        savingMark = (entry.studentId, .init(
            status: status, absenceInformed: status == .absent ? absenceInformed : nil, markedAt: Date()))

        if network.isConnected {
            do {
                // Snapshot IDs before awaiting: a newer queued correction must survive.
                let pendingMutationIds = Set(pendingStore.allPending(ownerUserId: ownerUserId)
                    .filter { $0.sessionId == session.id && $0.studentId == entry.studentId }
                    .map(\.clientMutationId))
                let receipt = try await AttendanceService.shared.markAttendance(
                    sessionId: session.id,
                    studentId: entry.studentId,
                    status: status,
                    notes: nil,
                    absenceInformed: status == .absent ? absenceInformed : nil
                )
                if currentOwnerUserId == ownerUserId, !pendingMutationIds.isEmpty {
                    pendingStore.markSynced(ownerUserId: ownerUserId, clientMutationIds: pendingMutationIds)
                }
                if currentOwnerUserId == ownerUserId,
                   let index = roster.entries.firstIndex(where: { $0.studentId == entry.studentId }) {
                    roster.entries[index].acknowledge(
                        status: status, absenceInformed: absenceInformed, markedAt: receipt.markedAt)
                }
            } catch {
                // Only a transport failure (network dropped mid-request) should fall
                // through to the offline pending store. A hard rejection — RLS denial,
                // ended session — is permanent: queuing it disguises a failure as
                // "pending" and re-sends it forever. Surface those as an error and drop
                // the optimistic override so the row reverts to server truth.
                if error is URLError {
                    queuePending(
                        ownerUserId: ownerUserId, entry: entry, status: status,
                        absenceInformed: status == .absent ? absenceInformed : nil,
                        afterTransportFailure: true)
                } else {
                    self.error = AppError("Could not save attendance", underlyingError: error)
                }
            }
        } else {
            queuePending(
                ownerUserId: ownerUserId, entry: entry, status: status,
                absenceInformed: status == .absent ? absenceInformed : nil)
        }
    }

    @MainActor
    private func clearAttendance(entry: RosterEntry) async {
        guard !editingLocked else { return }
        isSaving = true
        roster.beginRequest()
        defer {
            savingMark = nil
            isSaving = false
        }
        let entry = roster.entries.first { $0.studentId == entry.studentId } ?? entry
        guard let ownerUserId = currentOwnerUserId else {
            self.error = AppError("Your session changed. Sign in again before clearing attendance.")
            return
        }
        savingMark = (entry.studentId, .init(status: nil, absenceInformed: nil, markedAt: Date()))

        if network.isConnected {
            do {
                // Snapshot IDs before awaiting: a newer queued correction must survive.
                let pendingMutationIds = Set(pendingStore.allPending(ownerUserId: ownerUserId)
                    .filter { $0.sessionId == session.id && $0.studentId == entry.studentId }
                    .map(\.clientMutationId))
                try await AttendanceService.shared.clearAttendance(
                    sessionId: session.id, studentId: entry.studentId)
                if currentOwnerUserId == ownerUserId, !pendingMutationIds.isEmpty {
                    pendingStore.markSynced(ownerUserId: ownerUserId, clientMutationIds: pendingMutationIds)
                }
                if currentOwnerUserId == ownerUserId,
                   let index = roster.entries.firstIndex(where: { $0.studentId == entry.studentId }) {
                    roster.entries[index].acknowledge(status: nil, absenceInformed: nil, markedAt: nil)
                }
            } catch {
                if error is URLError {
                    queuePending(ownerUserId: ownerUserId, entry: entry, status: nil, afterTransportFailure: true)
                } else {
                    self.error = AppError("Could not clear attendance", underlyingError: error)
                }
            }
        } else {
            queuePending(ownerUserId: ownerUserId, entry: entry, status: nil)
        }
    }

    private func queuePending(
        ownerUserId: UUID,
        entry: RosterEntry,
        status: AttendanceStatus?,
        absenceInformed: Bool? = nil,
        afterTransportFailure: Bool = false
    ) {
        let stillCurrent = currentOwnerUserId == ownerUserId
        let queued = stillCurrent && pendingStore.add(
            ownerUserId: ownerUserId,
            sessionId: session.id,
            studentId: entry.studentId,
            status: status,
            notes: nil,
            absenceInformed: absenceInformed,
            observedMarkedAt: entry.status != nil ? entry.markedAt : nil,
            observedMarkedAtRaw: entry.status != nil ? entry.observedMarkedAtRaw : nil,
            afterTransportFailure: afterTransportFailure
        )
        guard queued else {
            self.error = AppError(stillCurrent
                ? "Could not queue this change. Check the register before retrying."
                : "Attendance was not queued because the signed-in account changed. Please retry.")
            return
        }
    }

    private func syncPending() async {
        guard !isSaving, !isEndingClass, !isLoading, !Task.isCancelled else { return }
        guard let ownerUserId = currentOwnerUserId else { return }
        syncFailed = false
        let unsynced = pendingStore.allPending(ownerUserId: ownerUserId)
        if unsynced.contains(where: { $0.isQuarantined }) {
            self.error = AppError("Attendance marks need reconciliation and remain on this device. Check the website register and use paper before signing out.")
        }
        guard !unsynced.isEmpty else { return }
        isSaving = true
        roster.beginRequest()
        defer { isSaving = false }
        let started = Date()
        let pendingBefore = unsynced.count
        do {
            try await pendingStore.replayTasks.run {
                try await OfflineAttendanceSync.run(unsynced.filter { !$0.isQuarantined }, send: { batch in
                    let result = try await AttendanceService.shared.syncPending(batch)
                    try Task.checkCancellation()
                    guard currentOwnerUserId == ownerUserId else { throw CancellationError() }
                    Analytics.shared.track(.ops, name: "sync_result", properties: [
                        "synced": .integer(result.synced),
                        "skipped": .integer(result.skipped),
                        "blocked_ended_session": .integer(result.blockedEndedSession),
                        "skipped_conflict": .integer(result.skippedConflict),
                        "pending_before": .integer(batch.count),
                        "duration_ms": Analytics.ms(since: started),
                    ])
                    // Terminal outcomes (synced, skipped, blocked, conflict) must leave
                    // the queue so they are not retried forever — but the tutor has to
                    // see that dropped marks were not saved.
                    roster.acknowledgeReplay(batch, sessionId: session.id)
                    pendingStore.markSynced(
                        ownerUserId: ownerUserId,
                        clientMutationIds: Set(batch.map(\.clientMutationId))
                    )
                    if result.blockedEndedSession > 0 || result.skippedConflict > 0 {
                        self.error = AppError(
                            "Attendance marks were not saved. Check the website for the current register, and use paper if you still need to record them."
                        )
                    }
                }, quarantine: { record in
                    guard currentOwnerUserId == ownerUserId else { return }
                    pendingStore.quarantine(ownerUserId: ownerUserId, clientMutationId: record.clientMutationId)
                    self.error = AppError("Attendance marks need reconciliation and remain on this device. Check the website register and use paper before signing out.")
                })
            }
        } catch {
            guard !(error is CancellationError), !Task.isCancelled, currentOwnerUserId == ownerUserId else { return }
            syncFailed = true
            // Unacknowledged records remain queued after transport or unknown failures.
            Analytics.shared.track(.ops, name: "sync_failure", properties: [
                // Exception descriptions may echo submitted row values.
                "message": .string(String(describing: type(of: error))),
                "pending_count": .integer(pendingBefore),
            ])
        }
        // A later batch can fail after the first one has already been acknowledged.
        if roster.requiresReload {
            // Keep the follow-up fetch cancellable on sign-out, including a
            // sign-out followed immediately by sign-in to the same account.
            try? await pendingStore.replayTasks.run {
                guard currentOwnerUserId == ownerUserId else { return }
                await loadRoster(afterReplay: true)
            }
        }
    }

    // MARK: - Formatting helpers

    private func formattedDate(_ isoDate: String) -> String {
        guard let date = displayFormatter.date(from: isoDate) else { return isoDate }
        return prettyFormatter.string(from: date)
    }

    private func color(for status: AttendanceStatus) -> Color {
        switch status {
        case .present: return .green
        case .absent:  return .red
        case .late:    return .orange
        }
    }

    private func label(for status: AttendanceStatus) -> String {
        switch status {
        case .present: return "P"
        case .absent:  return "A"
        case .late:    return "L"
        }
    }

    private func fullLabel(for status: AttendanceStatus, absenceInformed: Bool? = nil) -> String {
        AttendanceStatusLabel.rosterText(for: status, absenceInformed: absenceInformed)
    }
}

// MARK: - Session notes sheet (flag `session_notes`)

private struct SessionNotesSheet: View {
    let initial: String
    let onSave: (String) async throws -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var text: String
    @State private var isSaving = false
    @State private var error: AppError? = nil

    init(initial: String, onSave: @escaping (String) async throws -> Void) {
        self.initial = initial
        self.onSave = onSave
        _text = State(initialValue: initial)
    }

    var body: some View {
        NavigationStack {
            TextEditor(text: $text)
                .disabled(isSaving)
                .accessibilityLabel("Session notes")
                .safeAreaInset(edge: .top, alignment: .leading) {
                    Text("Leave out NRIC and FIN numbers and other sensitive identifiers.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                .padding(12)
                .navigationTitle("Session Notes")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { dismiss() }
                            .disabled(isSaving)
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        if isSaving {
                            ProgressView()
                        } else {
                            Button("Save") { Task { await save() } }
                                .disabled(text == initial)
                        }
                    }
                }
                .errorAlertWithRetry(error: $error) {
                    Task { await save() }
                }
        }
        .interactiveDismissDisabled(isSaving || text != initial)
        .presentationDetents([.medium, .large])
    }

    private func save() async {
        isSaving = true
        defer { isSaving = false }
        do {
            try await onSave(text)
            dismiss()
        } catch {
            self.error = AppError("Couldn’t save notes. Check your connection and try again.")
        }
    }
}
