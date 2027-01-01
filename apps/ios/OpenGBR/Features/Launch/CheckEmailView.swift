import SwiftUI

/// A05. Email link verification.
struct CheckEmailView: View {
    var email = "alex@example.com"
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var resent = false

    var body: some View {
        Screen(title: "Check email") {
            Text("Check your email").font(.screenTitle).accessibilityAddTraits(.isHeader)
            Text("We’ve sent a sign-in link to \(email). Open it on this phone to continue.")
            if resent {
                Notice(title: "Link sent again", message: "Check your inbox and junk folder.")
            }
            Button("I’ve opened the link") { store.launchEnter(as: .sample, router: router) }.buttonStyle(.primary)
            Button("Resend link") {
                resent = true
                AccessibilityNotification.Announcement("Link sent again.").post()
            }
            .buttonStyle(.secondary)
        }
        .motion(resent)
    }
}
