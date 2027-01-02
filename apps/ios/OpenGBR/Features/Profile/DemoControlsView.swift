import SwiftUI

/// D01. Every control calls one of the store's demo actions.
struct DemoControlsView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var confirmReset = false

    var body: some View {
        @Bindable var store = store
        let live = store.live(Demo.serviceID)
        let offline = store.state.offline
        let hasConnection = store.state.bookings.contains { $0.outbound.id == Demo.connection.id }
        let train = Fmt.time(Demo.mainJourney.departure)
        let blocked = offline || live.cancelled
        Screen(title: "Demo controls") {
            VStack(alignment: .leading, spacing: 8) {
                SectionHeader(title: "Time")
                DatePicker("Demo time", selection: Binding(get: { store.state.now }, set: { store.setNow($0) }))
                    .environment(\.timeZone, Demo.calendar.timeZone).environment(\.calendar, Demo.calendar)
                    .frame(minHeight: Metric.tap)
                ViewThatFits(in: .horizontal) {
                    HStack { advance }
                    VStack { advance }
                }
            }

            VStack(alignment: .leading, spacing: 8) {
                SectionHeader(title: "Train")
                ValueRow(label: "\(train) platform", value: live.platform ?? "Unknown")
                ValueRow(label: "\(train) status", value: store.serviceState(Demo.serviceID).label)
                Toggle("Offline", isOn: Binding(get: { store.state.offline }, set: { store.setOffline($0) }))
                    .frame(minHeight: Metric.tap)
                if offline {
                    note("Go online to change trains.")
                } else if live.cancelled {
                    note("Cancelled. Clear the disruption to change platform or delay.")
                }
                action("Platform 11", done: live.platform == "11", blocked: blocked) { store.simulatePlatformChange() }
                action("Delay 15 minutes", done: live.delayMinutes == 15, blocked: blocked) { store.simulateDelay() }
                action("Cancel train", done: live.cancelled, blocked: offline) { store.simulateCancellation() }
                action("Tight connection at Rugby", done: store.live(Demo.connection.legs[0].service.id).delayMinutes == 7, blocked: offline) { store.simulateConnectionRisk() }
                Button("Clear disruption") { store.clearDisruption() }.buttonStyle(.secondary)
                    .disabled(offline || store.state.live == Demo.live)
            }

            VStack(alignment: .leading, spacing: 8) {
                SectionHeader(title: "Bookings")
                Button("Open booked trip") { jump() }.buttonStyle(.primary)
                action("Add group booking", done: store.booking(Demo.groupBooking.reference) != nil) { store.addGroupBooking() }
                action("Add connection booking", done: hasConnection) { store.addConnectionTrip() }
            }

            VStack(alignment: .leading, spacing: 8) {
                SectionHeader(title: "Notifications")
                Toggle("Notifications refused", isOn: $store.state.prefs.permissionDeniedPreview).frame(minHeight: Metric.tap)
            }

            VStack(alignment: .leading, spacing: 8) {
                SectionHeader(title: "Reset")
                Button("Reset demo") { confirmReset = true }.buttonStyle(.secondary)
            }
        }
        .alert("Reset the demo?", isPresented: $confirmReset) {
            Button("Reset", role: .destructive) {
                store.reset()
                router.reset()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Bookings, alerts, settings and history made in this demo are removed. It cannot be undone. Anything in Apple Wallet stays there.")
        }
    }

    private var advance: some View {
        ForEach([5, 15, 60], id: \.self) { m in
            Button("+\(m) min") { store.advance(minutes: m) }.buttonStyle(.secondary)
                .accessibilityLabel("Advance \(m) minutes")
        }
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.support).foregroundStyle(Color.secondaryInk)
    }

    private func action(_ title: String, done: Bool, blocked: Bool = false, run: @escaping () -> Void) -> some View {
        Button(done ? "\(title) · done" : title, action: run).buttonStyle(.secondary).disabled(done || blocked)
    }

    private func jump() {
        if store.state.now >= Demo.mainJourney.arrival { store.setNow(Demo.entry) }
        store.jumpToBookedTrip()
        router.open(.home)
    }
}
