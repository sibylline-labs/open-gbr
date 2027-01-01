import SwiftUI

/// A03. A step of our own before signing in: it must never imitate the provider's sign-in screen.
struct ProviderPreviewView: View {
    var provider: String
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Screen(title: "Sign in") {
            Text("Continue with \(provider)").font(.screenTitle).accessibilityAddTraits(.isHeader)
            Text("Use your \(provider) account to sign in to OpenGBR.")
            Button("Continue as Alex") { store.launchEnter(as: .sample, router: router) }.buttonStyle(.primary)
        }
    }
}
