import SwiftUI

struct TrackedTripView: View {
    var serviceID: String
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    private var leg: Leg? {
        store.state.tracked.first { $0.service.id == serviceID }
            ?? store.service(serviceID).map { Leg(service: $0, from: $0.origin, to: $0.destination) }
    }

    var body: some View {
        Screen(title: "Tracked train") {
            if let leg { content(leg) }
            else {
                Notice(title: "Train not available", message: "We no longer have this train saved.",
                       action: "Go to Trips") { router.open(.trips) }
            }
        }
        .motion(store.isTracking(serviceID)).motion(store.state.boardedServiceID)
    }

    @ViewBuilder private func content(_ leg: Leg) -> some View {
        let j = Journey.tripsSingle(leg)
        let moment = store.tripsMoment(j)
        let tracking = store.isTracking(serviceID)
        let canBoard = moment != .cancelled && moment != .arrived && store.state.boardedServiceID != serviceID
            && store.state.now >= (store.expected(leg.departure, serviceID) ?? leg.departure).addingTimeInterval(-15 * 60)
        Text(tracking ? "Tracking only. No booking or ticket." : "Not tracked. No booking or ticket.")
            .font(.rowTitle)
        OfflineNotice()
        TripsHero(journey: j)

        VStack(spacing: 10) {
            if moment.isDisrupted {
                Button("Find alternatives") { router.push(.alternatives(serviceID: serviceID)) }.buttonStyle(.primary)
                if canBoard { Button("I’m on this train") { store.confirmBoarded(serviceID) }.buttonStyle(.secondary) }
            } else if canBoard {
                Button("I’m on this train") { store.confirmBoarded(serviceID) }.buttonStyle(.primary)
            }
        }

        SectionHeader(title: "Calling points")
        TripsTimeline(journey: j)

        VStack(spacing: 0) {
            NavRow(icon: "bell", title: "Journey alerts") { router.push(.journeyAlerts(serviceID: serviceID)) }
            Hairline()
        }
        if tracking || !store.hasEnded(j) {
            Button(tracking ? "Stop tracking" : "Track this train") {
                if tracking { store.stopTracking(serviceID); router.pop() } else { store.track(leg) }
            }
            .buttonStyle(.secondary)
        }
    }
}
