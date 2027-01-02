import SwiftUI

/// N02. Opening it marks the alert as read.
struct AlertDetailView: View {
    var id: UUID
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Screen(title: "Update") {
            if let a = store.state.alerts.first(where: { $0.id == id }) {
                OfflineNotice()
                VStack(alignment: .leading, spacing: 8) {
                    Text(a.title).font(.screenTitle).accessibilityAddTraits(.isHeader)
                    Text(a.impact).font(.bodyText)
                    Text("\(a.station.name), \(Fmt.shortDate(a.time)) at \(Fmt.time(a.time))")
                        .font(.support).foregroundStyle(Color.secondaryInk)
                }
                links(a)
                Button("Clear this alert") {
                    router.pop()
                    store.state.alerts.removeAll { $0.id == id }
                }
                .font(.rowTitle).foregroundStyle(Color.accentInk).frame(minHeight: Metric.tap)
            } else {
                Notice(title: "Update no longer here", message: "It was cleared. Check your journeys in Trips.",
                       action: "Open Trips") { router.open(.trips) }
            }
        }
        .onAppear {
            if let i = store.state.alerts.firstIndex(where: { $0.id == id }), !store.state.alerts[i].read {
                store.state.alerts[i].read = true
            }
        }
    }

    @ViewBuilder private func links(_ a: AppAlert) -> some View {
        if a.kind == .cancellation || a.kind == .connectionRisk {
            Button("Find alternatives") { router.open(.trips, .alternatives(serviceID: a.serviceID)) }.buttonStyle(.primary)
        } else if let journey = journeyRoute(a.serviceID) {
            Button("View journey") { router.open(.trips, journey) }.buttonStyle(.primary)
        } else {
            Button("View train") { router.push(.serviceDetail(serviceID: a.serviceID, at: a.station)) }.buttonStyle(.primary)
        }
    }

    private func journeyRoute(_ serviceID: String) -> Route? {
        let booking = (store.upcomingBookings + store.pastBookings).first { b in
            b.directions.compactMap(b.journey).flatMap(\.legs).contains { $0.service.id == serviceID }
        }
        if let booking { return .bookedTrip(booking.reference) }
        return store.isTracking(serviceID) ? .trackedTrip(serviceID: serviceID) : nil
    }
}
