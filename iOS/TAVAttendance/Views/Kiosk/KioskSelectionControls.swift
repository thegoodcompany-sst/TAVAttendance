import SwiftUI

struct KioskSelectionControls: View {
    let selectionCount: Int
    let dismissal: KioskDismissalPlan
    let attendanceClosed: Bool
    let onAction: (GlobalKioskView.PendingBulkAction) -> Void
    let onStatusInfo: () -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack {
                Menu("Attendance", systemImage: "checklist") { attendanceActions }
                dismissButton
            }
            .fixedSize(horizontal: true, vertical: false)

            Menu("Actions", systemImage: "ellipsis.circle") {
                dismissButton
                Section("Attendance") { attendanceActions }
            }
        }
        .buttonStyle(.bordered)
        .controlSize(.large)
        .padding(.vertical, 8)
        .padding(.horizontal)
        .frame(maxWidth: .infinity)
        .background(.bar)
    }

    private var dismissButton: some View {
        Button("Dismiss (\(dismissal.eligible.count))", systemImage: "figure.walk.departure") {
            onAction(.dismiss(dismissal))
        }
        .accessibilityLabel("Dismiss students")
        .accessibilityValue("\(dismissal.eligible.count) eligible, \(dismissal.skipped) skipped")
        .disabled(dismissal.eligible.isEmpty)
    }

    @ViewBuilder
    private var attendanceActions: some View {
        if attendanceClosed {
            Label("Deselect closed cards to edit attendance", systemImage: "lock.fill")
        } else {
            Group {
                Button("On Time", systemImage: "checkmark.circle") { onAction(.status(.present)) }
                Button("Late", systemImage: "clock.badge.exclamationmark") { onAction(.status(.late)) }
                Button("Not Here Yet", systemImage: "person.badge.minus") { onAction(.clear) }
                Menu("Absent", systemImage: "person.slash") {
                    Button("Informed", role: .destructive) { onAction(.absent(informed: true)) }
                    Button("No notice", role: .destructive) { onAction(.absent(informed: false)) }
                }
            }
            .disabled(selectionCount == 0)
        }
        Button("What do these mean?", systemImage: "info.circle", action: onStatusInfo)
    }
}
