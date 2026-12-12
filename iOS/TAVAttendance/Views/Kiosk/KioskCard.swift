import SwiftUI

// MARK: - Student card

struct KioskCard: View {
    let entry: KioskEntry
    let isPending: Bool
    let isAdminMode: Bool
    let isSelectionMode: Bool
    let isSelected: Bool
    let showPhoto: Bool
    let onAction: (GlobalKioskView.KioskAction) -> Void
    let onToggleSelection: () -> Void

    @State private var showLateReason = false
    @State private var showLateReasonAlert = false
    // A refresh while a prompt is open must not change which revision the operator confirms.
    @State private var pendingAction: ((GlobalKioskView.KioskAction) -> Void)?
    @State private var showMarkPresentConfirm = false
    @State private var showAbsentSignInConfirm = false
    @State private var photo: (path: String, url: URL)?

    private static let timeFormatter: DateFormatter = {
        let f = DateFormatter(); f.timeStyle = .short; f.dateStyle = .none; return f
    }()

    private var statusColor: Color {
        if entry.isDismissed { return .purple }
        switch entry.status {
        case .present: return .green
        case .late:    return .orange
        case .absent:  return .red
        case nil:      return Color(.tertiaryLabel)
        }
    }

    private var statusIcon: String {
        if entry.isDismissed { return "arrow.up.right.circle.fill" }
        switch entry.status {
        case .present: return "checkmark.circle.fill"
        case .late:    return "clock.badge.exclamationmark.fill"
        case .absent:  return "person.slash.fill"
        case nil:      return "person.circle"
        }
    }

    private var statusLabel: String {
        if entry.isDismissed {
            if let t = entry.dismissedAt {
                return "Dismissed \(Self.timeFormatter.string(from: t))"
            }
            return "Dismissed"
        }
        switch entry.status {
        case .present: return "On Time"
        case .late:    return "Late"
        case .absent:  return AttendanceStatusLabel.text(for: .absent, absenceInformed: entry.absenceInformed)
        case nil:      return "Not Here Yet"
        }
    }

    private var underlyingStatusLabel: String? {
        guard entry.isDismissed else { return nil }
        switch entry.status {
        case .present: return "On Time"
        case .late:    return "Late"
        default:       return nil
        }
    }

    private var canTap: Bool {
        if isSelectionMode {
            return isAdminMode && (isSelected || !entry.hasEndedSession || (entry.isAttending && !entry.isDismissed))
        }
        guard !entry.isDismissed, !entry.hasEndedSession else { return false }
        // Students can tap an absence to see how to ask staff for help.
        return entry.status == nil || entry.status == .absent ||
            (isAdminMode && entry.status == .late)
    }

    private var showsStaffActions: Bool {
        isAdminMode && !isSelectionMode && !isPending &&
            (!entry.hasEndedSession || entry.isDismissed || entry.isAttending)
    }

    var body: some View {
        VStack(spacing: 0) {
            Button(action: performPrimaryAction) {
                cardContent
                    .padding(.horizontal, 10)
                    .padding(.vertical, 16)
                    .frame(maxWidth: .infinity, minHeight: 140)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(isPending || !canTap)
            .accessibilityAddTraits(isSelected ? .isSelected : [])

            if isAdminMode, !isSelectionMode, !isPending, !entry.isDismissed, let reason = entry.lateReason {
                Divider()
                Button {
                    showLateReasonAlert = true
                } label: {
                    Label("Late Reason", systemImage: "info.circle")
                        .font(.subheadline)
                        .padding(.horizontal, 8)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Late reason for \(entry.fullName)")
                .alert("Late Reason", isPresented: $showLateReasonAlert) {
                    Button("OK", role: .cancel) {}
                } message: {
                    Text(reason)
                }
            }
        }
        .background {
            RoundedRectangle(cornerRadius: 16)
                .fill(isSelected ? Color.accentColor.opacity(0.08) : Color(.secondarySystemGroupedBackground))
                .shadow(color: .black.opacity(0.06), radius: 4, x: 0, y: 2)
        }
        .overlay {
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(isSelected ? Color.accentColor : Color.clear, lineWidth: 2)
                .allowsHitTesting(false)
        }
        .contextMenu {
            if showsStaffActions { contextMenuContent }
        }
        .overlay(alignment: .topTrailing) {
            if isSelectionMode && canTap {
                Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                    .font(.title3.weight(.medium))
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .foregroundStyle(isSelected ? Color.accentColor : Color(.tertiaryLabel))
                    .frame(width: 44, height: 44)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            } else if showsStaffActions {
                Menu {
                    contextMenuContent
                } label: {
                    Image(systemName: "ellipsis.circle")
                        .font(.title3)
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Attendance actions for \(entry.fullName)")
            }
        }
        .scaleEffect(isPending ? 0.96 : 1.0)
        .animation(.spring(response: 0.25), value: isPending)
        .animation(.spring(response: 0.3), value: entry.status)
        .animation(.spring(response: 0.3), value: entry.isDismissed)
        .animation(.spring(response: 0.2), value: isSelected)
        .onChange(of: isAdminMode) { _, isAdmin in
            guard !isAdmin else { return }
            showLateReasonAlert = false
            showLateReason = false
            showMarkPresentConfirm = false
            pendingAction = nil
        }
        .confirmationDialog(
            "Mark \(entry.fullName) as On Time?",
            isPresented: $showMarkPresentConfirm,
            titleVisibility: .visible
        ) {
            Button("Mark as On Time") {
                pendingAction?(.markPresent)
                pendingAction = nil
            }
            Button("Cancel", role: .cancel) { pendingAction = nil }
        } message: {
            Text("This will override their current status.")
        }
        .sheet(isPresented: $showLateReason, onDismiss: { pendingAction = nil }) {
            LateReasonSheet(existing: entry.lateReason) { reason in
                pendingAction?(.addLateReason(reason))
                showLateReason = false
            } onCancel: {
                showLateReason = false
            }
        }
        .alert("Marked Absent", isPresented: $showAbsentSignInConfirm) {
            // Only staff can reverse an absence.
            Button("OK", role: .cancel) {}
        } message: {
            Text("\(entry.fullName) is marked Absent. Please ask a teacher to sign you in.")
        }
    }

    private func performPrimaryAction() {
        if isSelectionMode {
            onToggleSelection()
        } else if entry.status == nil {
            onAction(.signIn)
        } else if entry.status == .absent && !isAdminMode {
            showAbsentSignInConfirm = true
        } else if isAdminMode && entry.status != .present {
            pendingAction = onAction
            showMarkPresentConfirm = true
        }
    }

    @ViewBuilder
    private var cardContent: some View {
        if isPending {
            ProgressView()
                .controlSize(.large)
                .accessibilityLabel("Updating attendance for \(entry.fullName)")
        } else {
            VStack(spacing: 8) {
                if showPhoto, entry.avatarUrl != nil {
                    avatarView
                } else {
                    Image(systemName: statusIcon)
                        .font(.largeTitle.weight(.medium))
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .foregroundStyle(statusColor)
                        .accessibilityHidden(true)
                }

                Text(entry.fullName)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)

                VStack(spacing: 2) {
                    Text(statusLabel)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(statusColor)
                    if let secondary = underlyingStatusLabel {
                        Text(secondary)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    if !entry.isDismissed, let status = entry.status {
                        if let t = entry.markedAt {
                            Text(Self.timeFormatter.string(from: t))
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                        if isAdminMode && !isSelectionMode && !entry.hasEndedSession && status != .present {
                            Text("Tap to change…")
                                .font(.caption2.italic())
                                .foregroundStyle(.secondary)
                                .padding(.top, 1)
                        }
                    }
                    if let notice = entry.signInClosedNotice {
                        Label(notice, systemImage: "lock.fill")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .lineLimit(nil)
            .multilineTextAlignment(.center)
        }
    }

    private var avatarView: some View {
        ZStack(alignment: .bottomTrailing) {
            Group {
                if let photo, photo.path == entry.avatarUrl {
                    AsyncImage(url: photo.url) { img in
                        img.resizable().scaledToFill()
                    } placeholder: {
                        Color(.systemGray5)
                    }
                } else {
                    Color(.systemGray5)
                }
            }
            .frame(width: 48, height: 48)
            .clipShape(Circle())

            Image(systemName: statusIcon)
                .font(.system(size: 14, weight: .bold))
                .foregroundStyle(statusColor)
                .padding(3)
                .background(Circle().fill(Color(.secondarySystemGroupedBackground)))
        }
        .accessibilityHidden(true)
        .task(id: entry.avatarUrl) {
            guard let path = entry.avatarUrl, photo?.path != path else { return }
            photo = nil
            guard let url = try? await AttendanceService.shared.signedStudentPhotoURL(path: path),
                  !Task.isCancelled else { return }
            photo = (path, url)
        }
    }

    @ViewBuilder
    private var contextMenuContent: some View {
        if entry.isDismissed {
            Button {
                onAction(.undoDismissal)
            } label: {
                Label("Undo Dismissal", systemImage: "arrow.uturn.left")
            }
        } else if entry.isAttending {
            Button {
                onAction(.markDismissed)
            } label: {
                Label("Mark as Dismissed", systemImage: "figure.walk.departure")
            }
        }
        if !entry.isDismissed && !entry.hasEndedSession {
            if entry.status != .late && entry.status != .absent {
                Button {
                    onAction(.markLate)
                } label: {
                    Label("Mark as Late", systemImage: "clock.badge.exclamationmark")
                }
            }
            if entry.status == .late || entry.status == .present {
                Button {
                    onAction(.clearAttendance)
                } label: {
                    Label("Mark as Not Here Yet", systemImage: "person.badge.minus")
                }
            }
            if isAdminMode {
                if entry.status == .late {
                    Button {
                        pendingAction = onAction
                        showLateReason = true
                    } label: {
                        Label(entry.lateReason == nil ? "Add Late Reason…" : "Edit Late Reason…", systemImage: "pencil")
                    }
                }
                if entry.status != .present && entry.status != nil {
                    Button {
                        onAction(.markPresent)
                    } label: {
                        Label("Mark as On Time", systemImage: "checkmark.circle")
                    }
                }
                // Allow correcting informed/no-notice without clearing first.
                Menu {
                    if entry.status != .absent || entry.absenceInformed != true {
                        Button(role: .destructive) {
                            onAction(.markAbsent(informed: true))
                        } label: {
                            Label("Informed", systemImage: "person.slash")
                        }
                    }
                    if entry.status != .absent || entry.absenceInformed != false {
                        Button(role: .destructive) {
                            onAction(.markAbsent(informed: false))
                        } label: {
                            Label("Did not inform", systemImage: "person.slash")
                        }
                    }
                } label: {
                    Label("Mark as Absent", systemImage: "person.slash")
                }
            }
        }
    }
}

private struct LateReasonSheet: View {
    private static let presets = ["Traffic", "Bus delay", "Overslept", "Sick", "Family"]

    @State private var preset: String?
    @State private var customReason: String
    let onSave: (String) -> Void
    let onCancel: () -> Void

    init(existing: String?, onSave: @escaping (String) -> Void, onCancel: @escaping () -> Void) {
        let reason = existing?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let isPreset = Self.presets.contains(reason)
        _preset = State(initialValue: isPreset ? reason : nil)
        _customReason = State(initialValue: isPreset ? "" : reason)
        self.onSave = onSave
        self.onCancel = onCancel
    }

    private var reason: String {
        preset ?? customReason.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        NavigationStack {
            Form {
                Picker("Reason", selection: $preset) {
                    ForEach(Self.presets, id: \.self) { value in
                        Text(value).tag(Optional(value))
                    }
                    Text("Other").tag(nil as String?)
                }
                if preset == nil {
                    TextField("Enter reason", text: $customReason, axis: .vertical)
                        .lineLimit(2...5)
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Late Reason")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: onCancel)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { onSave(reason) }
                        .disabled(reason.isEmpty)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
