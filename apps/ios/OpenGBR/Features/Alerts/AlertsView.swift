import SwiftUI

/// N01.
struct AlertsView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var confirmClear = false

    var body: some View {
        let unread = store.state.alerts.filter { !$0.read }
        let earlier = store.state.alerts.filter(\.read)
        Screen(title: "Alerts") {
            OfflineNotice()
            if store.state.alerts.isEmpty {
                Notice(title: "No updates", message: "Changes to your journeys appear here.",
                       action: "Open Trips") { router.open(.trips) }
            }
            if !unread.isEmpty {
                section("Unread (\(unread.count))", unread, action: "Mark all as read") {
                    for i in store.state.alerts.indices { store.state.alerts[i].read = true }
                }
            }
            if !earlier.isEmpty { section("Earlier", earlier) }
            if !store.state.alerts.isEmpty {
                Button("Clear all alerts") { confirmClear = true }.buttonStyle(.secondary)
            }
        }
        .motion(store.state.alerts)
        .alert("Clear all alerts?", isPresented: $confirmClear) {
            Button("Clear", role: .destructive) { store.state.alerts = [] }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Your journeys and tickets do not change.")
        }
    }

    private func section(_ title: String, _ alerts: [AppAlert], action: String? = nil, onAction: @escaping () -> Void = {}) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionHeader(title: title, action: action, onAction: onAction)
            ForEach(alerts) { a in
                NavRow(icon: a.read ? nil : "circlebadge.fill", title: a.title,
                       detail: "\(Fmt.time(a.time)) · \(a.station.name)\n\(a.impact)") { router.push(.alertDetail(a.id)) }
                    .accessibilityValue(a.read ? "" : "Unread")
                Hairline()
            }
        }
    }
}
