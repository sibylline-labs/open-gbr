import SwiftUI

/// A04. The demo login. Checked on the phone only: nothing is sent or saved.
struct EmailEntryView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    private enum Field { case name, password }
    @State private var name = ""
    @State private var password = ""
    @State private var wrong = false
    @State private var rejected = 0
    @FocusState private var focused: Field?

    var body: some View {
        Screen(title: "Log in") {
            box("Username or email", .name) {
                TextField("Username or email", text: $name, prompt: Text("Username or email").foregroundStyle(Color.secondaryInk))
                    .keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .textContentType(.username)
                    .submitLabel(.next).onSubmit { focused = .password }
            }
            box("Password", .password) {
                SecureField("Password", text: $password, prompt: Text("Password").foregroundStyle(Color.secondaryInk))
                    .textContentType(.password)
                    .submitLabel(.go).onSubmit(logIn)
            }
            if wrong { Text("Wrong username or password.").font(.support).foregroundStyle(Color.danger) }
            Button("Log in", action: logIn).buttonStyle(.primary).disabled(name.isEmpty || password.isEmpty)
        }
        .motion(wrong)
        .onChange(of: name) { wrong = false }
        .onChange(of: password) { wrong = false }
    }

    private func box(_ title: String, _ field: Field, @ViewBuilder input: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.support).foregroundStyle(Color.secondaryInk).accessibilityHidden(true)
            input()
                .focused($focused, equals: field)
                .padding(.horizontal, 14).frame(minHeight: 52)
                .overlay(RoundedRectangle(cornerRadius: Metric.buttonRadius)
                    .stroke(wrong ? Color.danger : focused == field ? .accentInk : .outline, lineWidth: focused == field ? 2 : 1))
                .motion(focused)
                .shake(rejected)
        }
    }

    private func logIn() {
        guard AppStore.loginMatches(name: name, password: password) else {
            wrong = true
            rejected += 1
            AccessibilityNotification.Announcement("Wrong username or password.").post()
            return
        }
        store.launchEnter(as: .sample, router: router)
    }
}
