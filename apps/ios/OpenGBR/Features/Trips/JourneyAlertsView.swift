import SwiftUI

struct JourneyAlertsView: View {
    var serviceID: String
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Screen(title: "Journey alerts") {
            Text("Alerts for this train appear in OpenGBR.").font(.bodyText)
            if store.state.prefs.permissionDeniedPreview {
                Notice(kind: .warning, title: "Notifications are off", message: "Check Alerts in the app for changes.",
                       action: "Notification settings") { router.push(.notifications) }
            }
            VStack(spacing: 0) {
                ForEach(AlertKind.allCases) { kind in
                    Toggle(kind.rawValue, isOn: binding(kind)).font(.rowTitle)
                        .frame(minHeight: Metric.tap).padding(.vertical, 8)
                    Hairline()
                }
            }
        }
    }

    private func binding(_ kind: AlertKind) -> Binding<Bool> {
        Binding(get: { store.alertKinds(for: serviceID).contains(kind) }, set: { on in
            var set = store.alertKinds(for: serviceID)
            if on { set.insert(kind) } else { set.remove(kind) }
            store.state.alertOverrides[serviceID] = set
        })
    }
}
