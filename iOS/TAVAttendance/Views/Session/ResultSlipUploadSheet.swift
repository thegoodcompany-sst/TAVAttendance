import SwiftUI

struct ResultSlipUploadSheet: View {
    let studentId: UUID
    /// Parent submissions require an exam name and use the parent-only RPC.
    var requireParentFields: Bool = false
    let onSaved: () async -> Void

    @State private var subject: ResultSlipSubject = .math
    @State private var examName = ""
    @State private var examDate = Date()
    @State private var scoreText = ""
    @State private var maxScoreText = ""
    @State private var isSaving = false
    @State private var saveError: String?

    @Environment(\.dismiss) private var dismiss

    private var canSubmit: Bool {
        !isSaving
        && !scoreText.trimmingCharacters(in: .whitespaces).isEmpty
        && !maxScoreText.trimmingCharacters(in: .whitespaces).isEmpty
        && (!requireParentFields || !examName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Subject") {
                    Picker("Subject", selection: $subject) {
                        ForEach(ResultSlipSubject.allCases) { s in
                            Text(s.rawValue).tag(s)
                        }
                    }
                    .pickerStyle(.segmented)
                }

                Section("Exam Details") {
                    TextField(
                        requireParentFields ? "Exam name" : "Exam name (optional)",
                        text: $examName
                    )
                    DatePicker("Date", selection: $examDate, displayedComponents: .date)
                }

                Section {
                    HStack(spacing: 12) {
                        TextField("25", text: $scoreText)
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity)
                        Text("/")
                            .font(.title2.bold())
                            .foregroundStyle(.secondary)
                        TextField("35", text: $maxScoreText)
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity)
                    }
                } header: {
                    Text("Score")
                } footer: {
                    Text("Enter the score as a fraction, e.g. 25 / 35")
                }

                if let err = saveError {
                    Section {
                        Text(err)
                            .foregroundStyle(.red)
                            .font(.footnote)
                    }
                }
            }
            .navigationTitle("Add Result Slip")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(isSaving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        Task { await save() }
                    }
                    .disabled(!canSubmit)
                    .overlay {
                        if isSaving { ProgressView().scaleEffect(0.8) }
                    }
                }
            }
        }
    }

    private func save() async {
        isSaving = true
        saveError = nil

        let trimmedName = examName.trimmingCharacters(in: .whitespacesAndNewlines)
        let score = Double(scoreText.trimmingCharacters(in: .whitespaces))
        let maxScore = Double(maxScoreText.trimmingCharacters(in: .whitespaces))

        let dateFmt = DateFormatter()
        dateFmt.dateFormat = "yyyy-MM-dd"
        dateFmt.locale = Locale(identifier: "en_US_POSIX")
        let date = dateFmt.string(from: examDate)

        do {
            if requireParentFields {
                if let failure = ResultSlipInputValidation.validate(
                    examName: trimmedName, score: score, maxScore: maxScore
                ) {
                    saveError = failure.message
                    isSaving = false
                    return
                }
                guard let score, let maxScore else {
                    saveError = String(localized: "Couldn't submit result. Please try again.")
                    isSaving = false
                    return
                }
                _ = try await AttendanceService.shared.submitResultSlip(
                    studentId: studentId, examName: trimmedName, examDate: date,
                    subject: subject.rawValue, score: score, maxScore: maxScore)
            } else {
                _ = try await AttendanceService.shared.submitStaffResultSlip(
                    studentId: studentId, examName: trimmedName.isEmpty ? nil : trimmedName,
                    examDate: date, subject: subject.rawValue, score: score, maxScore: maxScore)
            }
            await onSaved()
            dismiss()
        } catch {
            saveError = String(localized: "Couldn't confirm whether the result was saved. Reopen the student profile and check results before trying again.")
            isSaving = false
        }
    }
}
