import SwiftUI

/// P09.
struct AccountView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var confirmSignOut = false
    @State private var confirmClear = false
    @State private var cleared = false

    private var sample: Bool { store.state.identity == .sample }

    var body: some View {
        Screen(title: "Account") {
            ValueRow(label: "Using OpenGBR as", value: sample ? store.firstName ?? "" : "Guest")
            if sample {
                Button("Sign out") { confirmSignOut = true }.buttonStyle(.secondary)
            } else {
                Button("Sign in") { leave() }.buttonStyle(.primary)
            }
            VStack(alignment: .leading, spacing: 8) {
                SectionHeader(title: "Data on this device")
                Button("Clear journeys and history") { confirmClear = true }.buttonStyle(.secondary)
                if cleared { Label("Journeys and history cleared.", systemImage: "checkmark").font(.support) }
            }
        }
        .motion(cleared)
        .alert("Sign out?", isPresented: $confirmSignOut) {
            Button("Sign out") { store.state.identity = nil; leave() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("You return to Welcome. Your tickets and settings stay on this device.")
        }
        .alert("Clear journeys and history?", isPresented: $confirmClear) {
            Button("Clear", role: .destructive) { clear() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This removes every booking and ticket, tracked train, alert and recent search from this device. It cannot be undone. Anything in Apple Wallet stays there.")
        }
    }

    private func leave() { router.reset(); router.phase = .welcome }

    private func clear() {
        var s = store.state
        s.bookings = []; s.tracked = []; s.alerts = []; s.alertOverrides = [:]; s.recents = []
        s.checkout = nil; s.featured = nil; s.boardedServiceID = nil; s.orderPending = false
        store.state = s
        cleared = true
    }
}
