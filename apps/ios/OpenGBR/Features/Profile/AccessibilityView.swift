import SwiftUI

/// P06. Device settings are always respected; these only add to them.
struct AccessibilityView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion

    var body: some View {
        @Bindable var store = store
        Screen(title: "Accessibility") {
            VStack(alignment: .leading, spacing: 8) {
                SectionHeader(title: "Display")
                Toggle("Larger text", isOn: $store.state.prefs.largerText).frame(minHeight: Metric.tap)
                Toggle("Reduce motion", isOn: $store.state.prefs.reduceMotion).frame(minHeight: Metric.tap)
                if systemReduceMotion {
                    Text("Reduce Motion is on for this device, so motion stays reduced.")
                        .font(.support).foregroundStyle(Color.secondaryInk)
                }
            }
            VStack(alignment: .leading, spacing: 0) {
                SectionHeader(title: "Station access and assistance")
                ForEach([Demo.eus, Demo.bhm]) { s in
                    NavRow(icon: "figure.roll", title: s.name) { router.push(.stationAccess(s)) }
                    Hairline()
                }
            }
        }
    }
}
