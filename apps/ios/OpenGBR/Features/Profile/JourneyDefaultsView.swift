import SwiftUI

/// P04. Saved straight to preferences, so future searches and bookings use them.
struct JourneyDefaultsView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        @Bindable var store = store
        Screen(title: "Journey defaults") {
            VStack(alignment: .leading, spacing: 8) {
                SectionHeader(title: "Seat request")
                Picker("Seat position", selection: $store.state.prefs.seats.position) {
                    ForEach(["No preference", "Window", "Aisle"], id: \.self) { Text($0).tag($0) }
                }
                .pickerStyle(.menu).padding(.leading, -12).frame(minHeight: Metric.tap)
                Toggle("Quiet carriage", isOn: $store.state.prefs.seats.quiet).frame(minHeight: Metric.tap)
                Toggle("Table", isOn: $store.state.prefs.seats.table).frame(minHeight: Metric.tap)
                Text("Requests are not guaranteed.").font(.support).foregroundStyle(Color.secondaryInk)
            }
            Hairline()
            VStack(alignment: .leading, spacing: 8) {
                SectionHeader(title: "Class")
                Picker("Class", selection: $store.state.prefs.travelClass) {
                    ForEach(TravelClass.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.menu).padding(.leading, -12).frame(minHeight: Metric.tap)
                Stepper("Allow \(store.state.prefs.transferBuffer) min to change", value: $store.state.prefs.transferBuffer, in: 5...30, step: 5)
                    .frame(minHeight: Metric.tap)
            }
        }
    }
}
