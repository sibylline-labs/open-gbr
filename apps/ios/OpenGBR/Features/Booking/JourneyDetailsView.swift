import SwiftUI

struct JourneyDetailsView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.dynamicTypeSize) private var typeSize
    var journey: Journey

    private var state: ServiceState { SearchInfo.state(journey, store) }
    private var tracked: Bool { journey.legs.allSatisfy { store.isTracking($0.service.id) } }

    var body: some View {
        Screen(title: "Journey") {
            OfflineNotice()
            VStack(alignment: .leading, spacing: 4) {
                Text(Fmt.longDate(journey.departure)).font(.support).foregroundStyle(Color.secondaryInk)
                Text(SearchInfo.times(journey)).font(.screenTitle).monospacedDigit()
                Text(SearchInfo.summary(journey)).font(.support)
                if state != .onTime && state != .unknown { StatusLabel(state: state) }
            }
            FeedLabel(feed: journey.feed)
            if let block {
                Notice(kind: block == .soldOut ? .warning : .problem, title: block.trainLabel, message: blockMessage(block),
                       action: "Back to trains") { router.pop() }
            }
            VStack(alignment: .leading, spacing: 20) {
                ForEach(Array(journey.legs.enumerated()), id: \.element.id) { i, leg in
                    if i > 0 { transfer(i - 1) }
                    legView(leg, index: i)
                }
            }
            VStack(spacing: 0) {
                ForEach(stations) { s in
                    NavRow(icon: "figure.roll", title: "\(s.name) access") {
                        router.push(.stationAccess(s))
                    }
                    Hairline()
                }
                NavRow(icon: "questionmark.circle", title: "Help and assistance") { router.push(.help) }
                Hairline()
            }
            if block == nil {
                if typeSize.isAccessibilitySize { faresButton }
                trackButton.buttonStyle(.secondary)
            } else if !store.hasEnded(journey) {
                trackButton.buttonStyle(.primary)
            }
            if !store.hasEnded(journey) {
                Text("Tracking does not buy a ticket.").font(.support).foregroundStyle(Color.secondaryInk)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if block == nil, !typeSize.isAccessibilitySize {
                faresButton.padding(.horizontal, Metric.gutter).padding(.vertical, 8).frame(maxWidth: Metric.maxContent)
                    .frame(maxWidth: .infinity).background(Color.page).overlay(alignment: .top) { Hairline() }
            }
        }
    }

    private var faresButton: some View {
        Button("View fares") { router.push(.fares(journey)) }.buttonStyle(.primary)
    }

    private var block: BookingError? { store.bookingBlock(journey) }

    private func blockMessage(_ block: BookingError) -> String {
        switch block {
        case .soldOut: "No fares on this train. You can still track it."
        case .cancelled: "You can’t book it. Choose another train."
        default: "You can’t book it. Choose a later train."
        }
    }

    private var trackButton: some View {
        Button(tracked ? "View tracked train" : "Track only") {
            journey.legs.forEach(store.track)
            router.push(.trackedTrip(serviceID: journey.legs[0].service.id))
        }
    }

    /// Ends of the journey and every change.
    private var stations: [Station] {
        journey.legs.flatMap { [$0.from, $0.to] }.reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
    }

    private func legView(_ leg: Leg, index: Int) -> some View {
        let stops = leg.callingPoints
        let live = store.live(leg.service.id)
        return VStack(alignment: .leading, spacing: 0) {
            if leg.service.isReplacementBus {
                Notice(kind: .warning, title: "Replacement bus", message: "This part of the journey is by road, not by train.")
            }
            // The calling points already end where this passenger gets off, so name the destination only when the train runs on.
            Text(leg.service.operatorName + (leg.service.destination == leg.to ? "" : " towards \(leg.service.destination.name)"))
                .font(.support).foregroundStyle(Color.secondaryInk).padding(.bottom, 4)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(stops.enumerated()), id: \.element.id) { n, stop in
                    let first = n == 0, last = n == stops.count - 1
                    let change = (first && index > 0) || (last && index < journey.changes)
                    HStack(spacing: 12) {
                        RouteNode(mark: change ? .change : .stop, isFirst: first, isLast: last)
                        VStack(alignment: .leading, spacing: 2) {
                            if let planned = last ? stop.arrival : stop.time {
                                Text(Fmt.time(planned)).font(.rowTitle).monospacedDigit()
                                if case .late = store.serviceState(leg.service.id), let e = store.expected(planned, leg.service.id) {
                                    Text("Expected \(Fmt.time(e))").font(.support).foregroundStyle(Color.amber)
                                }
                            }
                            Text(stop.station.name).font(.rowTitle)
                            if first, let platform = live.platform {
                                Text("Platform \(platform)" + (live.platformConfirmed ? "" : ", not confirmed")).font(.support)
                            }
                        }
                        .padding(.vertical, 8)
                        Spacer(minLength: 0)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityElement(children: .combine)
                }
            }
            // Draws the route line down once: only the node column is masked in, the text stays put.
            .entrance(.draw) { view, shown in
                view.mask {
                    HStack(spacing: 0) {
                        Rectangle().frame(width: 28).scaleEffect(y: shown ? 1 : 0, anchor: .top)
                        Rectangle()
                    }
                    .padding(.leading, -2)
                }
            }
        }
    }

    private func transfer(_ i: Int) -> some View {
        let station = journey.legs[i].to
        let planned = Int(journey.legs[i + 1].departure.timeIntervalSince(journey.legs[i].arrival) / 60)
        let expected = store.transferMinutes(journey, after: i)
        let time = expected.map { "\($0) minutes expected to change." } ?? "\(planned) minutes scheduled to change. No live estimate."
        return Notice(kind: (expected ?? planned) < store.state.prefs.transferBuffer ? .warning : .info,
                      title: "Change trains at \(station.name)",
                      message: time)
    }
}
