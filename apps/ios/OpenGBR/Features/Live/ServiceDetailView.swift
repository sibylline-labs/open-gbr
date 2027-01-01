import SwiftUI

/// L02.
struct ServiceDetailView: View {
    var serviceID: String
    var station: Station
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var chosen: Station?
    @State private var showAll = false

    var body: some View {
        Screen(title: "Train details") {
            if let service = store.service(serviceID) {
                content(service)
            } else {
                Notice(kind: .problem, title: "Train not found", message: "This train is no longer available.",
                       action: "Go back") { router.pop() }
            }
        }
        .motion(showAll).motion(store.isTracking(serviceID)).motion(store.live(serviceID))
    }

    @ViewBuilder private func content(_ service: Service) -> some View {
        // At the last stop (an arrivals board) the passenger's stop is this station.
        let from = station == service.destination || service.stop(station.code) == nil ? service.origin : station
        let start = service.stops.firstIndex { $0.station == from } ?? 0
        let after = service.stops[(start + 1)...].map(\.station)
        let tracked = store.activeTracked.first { $0.service.id == serviceID }
        let booked = store.upcomingBookings.flatMap { $0.outbound.legs + ($0.inbound?.legs ?? []) }.first { $0.service.id == serviceID }
        // A tracked train keeps its stop; otherwise the passenger's choice, booking or search.
        let mine = tracked?.to
            ?? [chosen, booked?.to, station, store.state.draft.to].compactMap { $0 }.first(where: after.contains)
            ?? service.destination
        let end = service.stops.firstIndex { $0.station == mine } ?? service.stops.count - 1
        let hidden = start > 0 || end < service.stops.count - 1
        let shown = showAll ? service.stops : Array(service.stops[start...max(start, end)])
        let leg = Leg(service: service, from: from, to: mine)
        let finished = store.hasEnded(Journey(id: leg.id, legs: [leg], fares: []))

        VStack(alignment: .leading, spacing: 6) {
            Text("\(Fmt.time(service.stops[0].time ?? .distantPast)) to \(service.destination.name)").font(.sectionTitle)
                .accessibilityAddTraits(.isHeader)
            Text(service.operatorName + (service.isReplacementBus ? " · Replacement bus" : ""))
                .font(.support).foregroundStyle(Color.secondaryInk)
            StatusLabel(state: store.serviceState(serviceID))
        }
        OfflineNotice()
        if tracked == nil, after.count > 1 {
            Picker("Your stop", selection: Binding(get: { mine }, set: { chosen = $0 })) {
                ForEach(after) { Text("Your stop: \($0.name)").tag($0) }
            }
            .pickerStyle(.menu).frame(minHeight: Metric.tap).padding(.leading, -12)
        } else {
            ValueRow(label: "Your stop", value: mine.name)
        }

        VStack(alignment: .leading, spacing: 0) {
            SectionHeader(title: "Calling points")
            ForEach(shown) { stop in
                HStack(spacing: 12) {
                    RouteNode(isFirst: stop == shown.first, isLast: stop == shown.last)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(stop.station.name).font(.rowTitle)
                        if let t = stop.time { LiveTimes(planned: t, serviceID: serviceID) }
                        if let platform = livePlatform(service, at: stop.station, store) {
                            Text(platform).font(.support).foregroundStyle(Color.secondaryInk).contentTransition(.numericText())
                        }
                        // Unexpanded, the list already ends at your stop.
                        if showAll, stop.station == mine { Text("Your stop").font(.support).foregroundStyle(Color.accentInk) }
                    }
                    .padding(.vertical, 10)
                    Spacer(minLength: 0)
                }
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine)
            }
            if hidden {
                Button(showAll ? "Show your part only" : "Show all calling points") { showAll.toggle() }
                    .font(.rowTitle).foregroundStyle(Color.accentInk).frame(minHeight: Metric.tap)
            }
        }

        if tracked != nil {
            Text("You’re tracking this train. Tracking is not a ticket.").font(.support)
            Button("View tracked journey") { router.push(.trackedTrip(serviceID: serviceID)) }.buttonStyle(.primary)
            Button("Stop tracking") { store.stopTracking(serviceID) }.buttonStyle(.secondary)
        } else if finished {
            Text("This train has finished.").font(.support)
        } else {
            Button("Track this train") {
                store.stopTracking(serviceID)  // Clears a finished entry for an earlier stop, which would block the new one.
                store.track(leg)
            }
            .buttonStyle(.primary)
        }
        VStack(spacing: 0) {
            NavRow(icon: "figure.roll", title: "Station access", detail: station.name) { router.push(.stationAccess(station)) }
            Hairline()
        }
    }
}
