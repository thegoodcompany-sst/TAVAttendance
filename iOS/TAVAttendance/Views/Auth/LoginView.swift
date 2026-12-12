import SwiftUI

struct LoginView: View {
    @EnvironmentObject private var authManager: AuthManager
    @State private var email = ""
    @State private var password = ""
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var showingPrivacy = false
    @FocusState private var focusedField: Field?
    @AccessibilityFocusState private var readingError: Bool

    private enum Field: Hashable { case email, password }

    private var address: String {
        email.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var canSignIn: Bool {
        !isLoading && !address.isEmpty && (!password.isEmpty || DemoMode.isDemoEmail(address))
    }

    var body: some View {
        Form {
            Section {
                VStack(spacing: 12) {
                    Image("TavaLogo")
                        .resizable()
                        .scaledToFit()
                        .frame(maxWidth: 184, maxHeight: 52)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .background(.white, in: RoundedRectangle(cornerRadius: 14))
                        .accessibilityHidden(true)
                    Text("Attendance")
                        .font(.largeTitle.bold())
                        .accessibilityLabel("TAVA Attendance")
                        .accessibilityAddTraits(.isHeader)
                }
                .frame(maxWidth: .infinity)
                .padding(.top, 20)
                .listRowBackground(Color.clear)
            }

            Section {
                TextField("Email address", text: $email)
                    .accessibilityIdentifier("login.email")
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .textContentType(.username)
                    .focused($focusedField, equals: .email)
                    .submitLabel(.next)
                    .onSubmit { focusedField = .password }

                SecureField("Password", text: $password)
                    .accessibilityIdentifier("login.password")
                    .textContentType(.password)
                    .focused($focusedField, equals: .password)
                    .submitLabel(.go)
                    .onSubmit(signIn)
            } footer: {
                if let errorMessage {
                    Text(errorMessage)
                        .foregroundStyle(.red)
                        .accessibilityFocused($readingError)
                        .onAppear { readingError = true }
                }
            }
            .disabled(isLoading)

            Section {
                Button(action: signIn) {
                    HStack {
                        if isLoading { ProgressView() }
                        Text(isLoading ? "Signing In…" : "Sign In")
                            .font(.headline)
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(!canSignIn)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            }

            Section {
                Button("Privacy Notice") { showingPrivacy = true }
                    .frame(maxWidth: .infinity)
                    .buttonStyle(.borderless)
                    .listRowBackground(Color.clear)
            } footer: {
                Text("thegoodcompany")
                    .frame(maxWidth: .infinity)
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .frame(maxWidth: 560)
        .frame(maxWidth: .infinity)
        .background(Color(.systemGroupedBackground).ignoresSafeArea())
        .sheet(isPresented: $showingPrivacy) {
            PrivacyNoticeView()
        }
    }

    private func signIn() {
        guard canSignIn else { return }
        focusedField = nil
        errorMessage = nil
        isLoading = true
        Task {
            defer { isLoading = false }
            do {
                try await authManager.signIn(email: address, password: password)
            } catch is URLError {
                errorMessage = "Check your connection and try again."
            } catch {
                errorMessage = "Couldn’t sign in. Check your email and password and try again."
            }
        }
    }
}

#Preview {
    LoginView()
        .environmentObject(AuthManager())
}
