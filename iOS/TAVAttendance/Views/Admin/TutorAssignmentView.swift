import SwiftUI

struct TutorAssignmentView: View {
    let tavClass: TAVClass

    @Environment(\.dismiss) private var dismiss

    @State private var allTutors: [Profile] = []
    @State private var assignments: [TutorAssignment] = []
    @State private var isLoading = true
    @State private var error: String?
    @State private var showingAddSheet = false
    @State private var searchText = ""

    // MAINT-05: optional end date for new assignments (NULL = open-ended).
    @State private var limitAssignment = false
    @State private var assignedUntil = Calendar.current.date(byAdding: .month, value: 6, to: Date()) ?? Date()

    var body: some View {
        let assignedIds = Set(assignments.map(\.tutorId))
        let assignedTutors = allTutors.filter { assignedIds.contains($0.id) }
        NavigationStack {
            Group {
                if isLoading {
                    ProgressView("Loading…")
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    assignedList(assignedTutors)
                }
            }
            .navigationTitle("Teachers — \(tavClass.name)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        searchText = ""
                        showingAddSheet = true
                    } label: {
                        Image(systemName: "plus")
                    }
                    .disabled(assignedTutors.count == allTutors.count && searchText.isEmpty)
                }
            }
            .sheet(isPresented: $showingAddSheet) {
                addTutorSheet(excluding: assignedIds)
            }
            .task { await load() }
        }
    }

    // MARK: - Assigned list

    private func assignedList(_ assignedTutors: [Profile]) -> some View {
        List {
            if assignedTutors.isEmpty {
                Section {
                    VStack(spacing: 12) {
                        Image(systemName: "person.badge.plus")
                            .font(.largeTitle)
                            .foregroundStyle(.secondary)
                        Text("No teachers assigned yet.")
                            .foregroundStyle(.secondary)
                        Text("Tap + to assign a teacher to this class.")
                            .font(.caption)
                            .foregroundStyle(.tertiary)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 24)
                }
                .listRowBackground(Color.clear)
            } else {
                Section("\(assignedTutors.count) assigned") {
                    ForEach(assignedTutors) { tutor in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(tutor.fullName).font(.headline)
                                if let phone = tutor.phone {
                                    Text(phone).font(.caption).foregroundStyle(.secondary)
                                }
                            }
                            Spacer()
                            Image(systemName: "checkmark.circle.fill")
                                .foregroundStyle(.green)
                        }
                        .swipeActions(edge: .trailing) {
                            Button(role: .destructive) {
                                Task { await unassign(tutor) }
                            } label: {
                                Label("Remove", systemImage: "person.badge.minus")
                            }
                        }
                    }
                }
            }

            if let error {
                Section {
                    Text(error).foregroundStyle(.red).font(.caption)
                }
            }
        }
    }

    // MARK: - Add tutor sheet

    private func addTutorSheet(excluding assignedIds: Set<UUID>) -> some View {
        let query = searchText
        let unassignedTutors = allTutors.filter {
            !assignedIds.contains($0.id) && (query.isEmpty || $0.fullName.localizedCaseInsensitiveContains(query))
        }
        return NavigationStack {
            List {
                Section {
                    Toggle("Set an end date", isOn: $limitAssignment)
                    if limitAssignment {
                        DatePicker("Assigned until", selection: $assignedUntil, displayedComponents: .date)
                    }
                } footer: {
                    Text("Leave off for an open-ended assignment. After the end date the teacher loses access to this class.")
                }

                if allTutors.isEmpty {
                    ContentUnavailableView(
                        "No Teachers",
                        systemImage: "person.slash",
                        description: Text("No tutor accounts exist yet. Invite teachers first.")
                    )
                } else if unassignedTutors.isEmpty {
                    ContentUnavailableView(
                        searchText.isEmpty ? "All Teachers Assigned" : "No Results",
                        systemImage: "checkmark.circle",
                        description: Text(searchText.isEmpty
                            ? "Every teacher is already assigned to this class."
                            : "Try a different name.")
                    )
                } else {
                    ForEach(unassignedTutors) { tutor in
                        Button {
                            Task { await assign(tutor) }
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(tutor.fullName)
                                        .font(.headline)
                                        .foregroundStyle(.primary)
                                    if let phone = tutor.phone {
                                        Text(phone).font(.caption).foregroundStyle(.secondary)
                                    }
                                }
                                Spacer()
                                Image(systemName: "plus.circle.fill")
                                    .foregroundStyle(.blue)
                            }
                        }
                    }
                }
            }
            .searchable(text: $searchText, prompt: "Search teachers")
            .navigationTitle("Add Teacher")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { showingAddSheet = false }
                }
            }
        }
    }

    // MARK: - Actions

    private func load() async {
        isLoading = true
        error = nil
        do {
            async let tutors      = AttendanceService.shared.fetchTutors()
            async let currentAssignments = AttendanceService.shared.fetchTutorAssignments(classId: tavClass.id)
            (allTutors, assignments) = try await (tutors, currentAssignments)
        } catch {
            self.error = error.localizedDescription
        }
        isLoading = false
    }

    private func assign(_ tutor: Profile) async {
        do {
            try await AttendanceService.shared.assignTutor(
                tutorId: tutor.id, classId: tavClass.id,
                assignedUntil: limitAssignment ? assignedUntil : nil)
            assignments = try await AttendanceService.shared.fetchTutorAssignments(classId: tavClass.id)
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func unassign(_ tutor: Profile) async {
        do {
            try await AttendanceService.shared.unassignTutor(tutorId: tutor.id, classId: tavClass.id)
            assignments = try await AttendanceService.shared.fetchTutorAssignments(classId: tavClass.id)
        } catch {
            self.error = error.localizedDescription
        }
    }
}
