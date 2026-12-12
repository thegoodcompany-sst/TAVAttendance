import LocalAuthentication
import SwiftUI

struct KioskSettingsSheet: View {
    @Binding var storedPIN: String
    @Binding var isLocked: Bool
    var onPINUnavailable: (() -> Void)? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var showPINSetup = false
    @AppStorage("kioskBiometricUnlock", store: DemoMode.kioskDefaults) private var kioskBiometricUnlock = false

    private enum SecureAction { case change, remove }
    @State private var challenge: SecureAction? = nil

    var body: some View {
        NavigationStack {
            ZStack {
                Form {
                    Section {
                        if storedPIN.isEmpty {
                            Label("No PIN set. Kiosk is unlocked.", systemImage: "lock.open")
                                .foregroundStyle(.secondary)
                            Button("Set Kiosk PIN…") { showPINSetup = true }
                        } else {
                            Label("PIN configured", systemImage: "lock.fill")
                                .foregroundStyle(.green)
                            Button("Change PIN…") { challenge = .change }
                            Button("Lock Kiosk Now") {
                                isLocked = true
                                dismiss()
                            }
                            Button("Remove PIN", role: .destructive) {
                                challenge = .remove
                            }
                        }
                    } header: {
                        Text("Kiosk Lock")
                    } footer: {
                        Text("Saving a PIN locks the kiosk. Hold the lock icon and enter the PIN to return to admin controls.")
                    }

                    if !storedPIN.isEmpty,
                       let name = Biometrics.biometryName(policy: .deviceOwnerAuthenticationWithBiometrics) {
                        Section {
                            Toggle("Allow \(name) Unlock", isOn: $kioskBiometricUnlock)
                        } footer: {
                            Text("Anyone enrolled in \(name) on this iPad can unlock admin mode. Enable only if this device's \(name) is staff-only. The PIN always remains available.")
                        }
                    }
                }
                .disabled(challenge != nil)
                .accessibilityHidden(challenge != nil)

                if let action = challenge {
                    // Only the locked kiosk can offer device-owner recovery.
                    let expectedPIN = storedPIN
                    PINUnlockOverlay(storedPIN: expectedPIN, onPINUnavailable: onPINUnavailable) { success in
                        challenge = nil
                        guard success, storedPIN == expectedPIN else { return }
                        switch action {
                        case .change: showPINSetup = true
                        case .remove:
                            KioskSecurityState.shared.replacePIN(with: "")
                        }
                    }
                    .zIndex(10)
                    .transition(.opacity)
                }
            }
            .onChange(of: storedPIN) { _, pin in
                challenge = nil
                showPINSetup = false
                if !pin.isEmpty && !isLocked {
                    KioskSecurityState.shared.revoke()
                    isLocked = true
                    dismiss()
                }
            }
            .navigationTitle("Kiosk Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
            }
            .sheet(isPresented: $showPINSetup, onDismiss: {
                if isLocked { dismiss() }
            }) {
                PINSetupSheet(storedPIN: $storedPIN, onPINUnavailable: onPINUnavailable) { verifier in
                    KioskSecurityState.shared.replacePIN(with: verifier)
                    showPINSetup = false
                }
            }
        }
    }
}

struct PINSetupSheet: View {
    @Binding var storedPIN: String
    let onPINUnavailable: (() -> Void)?
    let onSave: (String) -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var firstPIN = ""
    @State private var secondPIN = ""
    @State private var step = 1
    @State private var error = ""
    @State private var saving: Task<Void, Never>?

    private var current: String { step == 1 ? firstPIN : secondPIN }

    var body: some View {
        NavigationStack {
            GeometryReader { geometry in
                ScrollView {
                    VStack(spacing: 24) {
                        VStack(spacing: 16) {
                            Text(step == 1 ? "Choose a 4-digit PIN" : "Confirm your PIN")
                                .font(.title2.bold())

                            PINDigits(count: current.count, filled: .accentColor, empty: Color(.systemGray4))

                            if !error.isEmpty {
                                Text(error).foregroundStyle(.red).font(.subheadline)
                            }
                        }

                        PINKeypad(onDigit: append, onDelete: deleteLast)
                    }
                    .multilineTextAlignment(.center)
                    .padding(16)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: geometry.size.height)
                }
            }
            .background(Color(.systemGroupedBackground).ignoresSafeArea())
            .disabled(saving != nil)
            .onDisappear { saving?.cancel() }
            .navigationTitle(storedPIN.isEmpty ? "Set PIN" : "Change PIN")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { saving?.cancel(); dismiss() }
                }
            }
        }
    }

    private func append(_ d: String) {
        error = ""
        if step == 1 {
            guard firstPIN.count < 4 else { return }
            firstPIN += d
            if firstPIN.count == 4 { step = 2 }
        } else {
            guard secondPIN.count < 4 else { return }
            secondPIN += d
            if secondPIN.count == 4 { confirm() }
        }
    }

    private func deleteLast() {
        error = ""
        if step == 2 { if secondPIN.isEmpty { step = 1 } else { secondPIN.removeLast() } }
        else if !firstPIN.isEmpty { firstPIN.removeLast() }
    }

    private func confirm() {
        guard firstPIN == secondPIN else {
            error = "PINs don’t match. Try again."
            firstPIN = ""
            secondPIN = ""
            step = 1
            return
        }
        let original = storedPIN
        let unlockID = KioskSecurityState.shared.unlockID
        let store = KioskPINStore.current
        saving = Task {
            defer { saving = nil }
            let value = try? await store.protect(firstPIN, replacing: original, salt: kioskPINSalt)
            guard !Task.isCancelled, KioskPINStore.current === store,
                  KioskSecurityState.shared.unlockID == unlockID,
                  storedPIN == original else { return }
            guard let value else {
                if !original.isEmpty { onPINUnavailable?() }
                error = "Couldn't save the PIN. Try again."
                secondPIN = ""
                return
            }
            onSave(value)
        }
    }
}

private struct PINDigits: View {
    let count: Int
    let filled: Color
    let empty: Color

    var body: some View {
        HStack(spacing: 20) {
            ForEach(0..<4) { index in
                Circle()
                    .fill(index < count ? filled : empty)
                    .frame(width: 18, height: 18)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("PIN")
        .accessibilityValue("\(count) of 4 digits entered")
    }
}

struct PINUnlockOverlay: View {
    let storedPIN: String
    // Clear the lockout only after device-owner authentication succeeds.
    var onReset: (() async -> Bool)? = nil
    var onPINUnavailable: (() -> Void)? = nil
    var recoveryRequired = false
    var allowBiometric = false
    let onDone: (Bool) -> Void

    // Persisted so a device restart can't reset the lockout counter.
    @AppStorage("kioskFailedAttempts", store: DemoMode.kioskDefaults) private var failedAttempts: Int = 0
    @AppStorage("kioskLockoutUntil", store: DemoMode.kioskDefaults) private var lockoutUntil: Double = 0

    @State private var entered = ""
    @State private var error = ""
    @State private var secondsRemaining: Int = 0
    @State private var pending: Task<Void, Never>?
    @State private var pinUnavailable = false

    private var isLockedOut: Bool {
        !DemoMode.isActive && isKioskUnlockBlocked(lockoutUntil: lockoutUntil, now: Date().timeIntervalSince1970)
    }

    private var lockoutMessage: String {
        let s = secondsRemaining
        if s >= 60 { return "Try again in \(s / 60)m \(s % 60)s" }
        return "Try again in \(s)s"
    }

    var body: some View {
        ZStack {
            Color.black.opacity(0.78).ignoresSafeArea()

            GeometryReader { geometry in
                ScrollView {
                    VStack(spacing: 24) {
                        VStack(spacing: 10) {
                            Image(systemName: "lock.shield.fill")
                                .font(.system(size: 56))
                                .foregroundStyle(.white)
                            Text("Admin Access")
                                .font(.largeTitle.bold())
                                .foregroundStyle(.white)
                            Text(recoveryRequired || pinUnavailable
                                 ? "Saved PIN needs secure recovery"
                                 : (isLockedOut ? "Too many attempts" : "Enter PIN to unlock"))
                                .font(.subheadline)
                                .foregroundStyle(.white.opacity(0.7))
                        }

                        if recoveryRequired || pinUnavailable {
                            VStack(spacing: 16) {
                                Text(onReset == nil
                                     ? "Couldn't read the saved PIN. Lock the kiosk for recovery."
                                     : "Couldn't read the saved PIN. Authenticate with the device passcode or biometrics to reset it.")
                                    .multilineTextAlignment(.center)
                                    .foregroundStyle(.white.opacity(0.8))
                                authenticatedResetButton("Reset with Device Authentication")
                                Button("Cancel") { onDone(false) }
                                    .foregroundStyle(.white.opacity(0.7))
                            }
                        } else if isLockedOut {
                            VStack(spacing: 12) {
                                Text(lockoutMessage)
                                    .font(.title2.bold())
                                    .foregroundStyle(.orange)
                                Button("Cancel") { onDone(false) }
                                    .foregroundStyle(.white.opacity(0.7))
                                authenticatedResetButton("Reset PIN")
                                    .padding(.top, 8)
                            }
                        } else {
                            PINDigits(count: entered.count, filled: .white, empty: .white.opacity(0.3))

                            if !error.isEmpty {
                                Text(error).foregroundStyle(.red).font(.subheadline)
                            }

                            PINKeypad(
                                onDigit: appendUnlock,
                                onDelete: { if !entered.isEmpty { entered.removeLast() } },
                                onCancel: { onDone(false) }
                            )
                            .environment(\.colorScheme, .dark)

                            // No auto-prompt: the overlay can be opened accidentally by a student,
                            // so biometrics require an explicit tap.
                            if allowBiometric,
                               let name = Biometrics.biometryName(policy: .deviceOwnerAuthenticationWithBiometrics) {
                                Button {
                                    verify(biometric: true)
                                } label: {
                                    Label("Unlock with \(name)",
                                          systemImage: name == "Touch ID" ? "touchid" : "faceid")
                                        .foregroundStyle(.white)
                                }
                            }
                        }
                    }
                    .multilineTextAlignment(.center)
                    .padding(16)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: geometry.size.height)
                }
            }
        }
        .disabled(pending != nil)
        .onDisappear { pending?.cancel() }
        .onAppear { tick() }
        .onReceive(Timer.publish(every: 1, on: .main, in: .common).autoconnect()) { _ in tick() }
    }

    private func tick() {
        let remaining = lockoutUntil - Date().timeIntervalSince1970
        secondsRemaining = remaining > 0 ? Int(remaining.rounded(.up)) : 0
    }

    @ViewBuilder
    private func authenticatedResetButton(_ title: String) -> some View {
        if let onReset {
            Button(title, role: .destructive) {
                pending = Task {
                    defer { pending = nil }
                    let didReset = await onReset()
                    if didReset {
                        failedAttempts = 0
                        lockoutUntil = 0
                    }
                }
            }
            .foregroundStyle(.red)
        }
    }

    private func appendUnlock(_ d: String) {
        guard !isLockedOut, entered.count < 4 else { return }
        error = ""
        entered += d
        if entered.count == 4 { verify(biometric: false) }
    }

    private func verify(biometric: Bool) {
        guard !isLockedOut, pending == nil else { return }
        let unlockID = KioskSecurityState.shared.unlockID
        let store = KioskPINStore.current
        pending = Task {
            defer { pending = nil }
            let matches: Bool
            do {
                if biometric {
                    guard allowBiometric, await Biometrics.authenticate(
                        reason: "Unlock kiosk admin mode",
                        policy: .deviceOwnerAuthenticationWithBiometrics),
                        !Task.isCancelled, KioskSecurityState.shared.unlockID == unlockID else { return }
                    try await store.validateForBiometrics(storedPIN)
                    matches = true
                } else {
                    matches = try await store.matches(
                        entered: entered, storedPIN: storedPIN, salt: kioskPINSalt)
                }
            } catch {
                guard !Task.isCancelled, KioskPINStore.current === store,
                      KioskSecurityState.shared.unlockID == unlockID else { return }
                pinUnavailable = true
                onPINUnavailable?()
                return
            }
            guard !Task.isCancelled, KioskPINStore.current === store,
                  KioskSecurityState.shared.unlockID == unlockID, !isLockedOut else { return }
            if biometric || DemoMode.isActive {
                onDone(matches)
                return
            }
            let (next, result) = evaluateKioskPINAttempt(
                pinMatches: matches,
                state: KioskPINLockoutState(failedAttempts: failedAttempts, lockoutUntil: lockoutUntil),
                now: Date().timeIntervalSince1970
            )
            failedAttempts = next.failedAttempts
            lockoutUntil = next.lockoutUntil
            switch result {
            case .unlocked:
                onDone(true)
            case .lockedOut:
                // Exponential backoff grows with total failures; the counter is left
                // in place so the next wrong entry after the lockout locks longer.
                tick()
                entered = ""
            case .incorrect(let attemptsLeft):
                error = "Incorrect PIN — \(attemptsLeft) attempt\(attemptsLeft == 1 ? "" : "s") left"
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { entered = ""; error = "" }
            }
        }
    }
}

private struct PINKeypad: View {
    let onDigit: (String) -> Void
    let onDelete: () -> Void
    var onCancel: (() -> Void)?

    var body: some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            GlassEffectContainer(spacing: 0) {
                keys.buttonStyle(.glass)
            }
        } else {
            keys.buttonStyle(.bordered)
        }
        #else
        keys.buttonStyle(.bordered)
        #endif
    }

    private var keys: some View {
        Grid(horizontalSpacing: 8, verticalSpacing: 12) {
            ForEach(0..<3) { row in
                GridRow {
                    ForEach(1...3, id: \.self) { column in
                        digit(String(row * 3 + column))
                    }
                }
            }
            GridRow {
                if let onCancel {
                    Button(action: onCancel) {
                        Text("Cancel")
                            .lineLimit(1)
                            .minimumScaleFactor(0.65)
                            .frame(maxWidth: .infinity, minHeight: 64)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                } else {
                    Color.clear.frame(height: 64).accessibilityHidden(true)
                }
                digit("0")
                Button(action: onDelete) {
                    Label("Delete", systemImage: "delete.left")
                        .labelStyle(.iconOnly)
                        .font(.title2)
                        .frame(maxWidth: .infinity, minHeight: 64)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .controlSize(.large)
        .frame(maxWidth: 272)
    }

    private func digit(_ value: String) -> some View {
        Button { onDigit(value) } label: {
            Text(value)
                .font(.title)
                .foregroundStyle(.primary)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                .frame(width: 34, height: 36)
        }
        .buttonBorderShape(.circle)
        .frame(maxWidth: .infinity, minHeight: 64)
    }
}
