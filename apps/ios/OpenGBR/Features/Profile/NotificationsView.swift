import SwiftUI

/// P05. The demo never asks for the system permission and sends no phone notifications.
struct NotificationsView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        @Bindable var store = store
        Screen(title: "Notifications") {
            Text("Updates appear in Alerts.").font(.support)
            if store.state.prefs.permissionDeniedPreview {
                Notice(kind: .warning, title: "Notifications are off",
                       message: "Turn them on in the iPhone Settings app.",
                       action: "Open alerts") { router.push(.alerts) }
            }
            VStack(alignment: .leading, spacing: 8) {
                SectionHeader(title: "Alert me about")
                ForEach(AlertKind.allCases) { kind in
                    Toggle(kind.rawValue, isOn: Binding(
                        get: { store.state.prefs.alertKinds.contains(kind) },
                        set: { if $0 { store.state.prefs.alertKinds.insert(kind) } else { store.state.prefs.alertKinds.remove(kind) } }))
                        .frame(minHeight: Metric.tap)
                    Hairline()
                }
            }
        }
        .motion(store.state.prefs.permissionDeniedPreview)
    }
}
