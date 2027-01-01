import SwiftUI

extension AppStore {
    /// Live platform applies to the service's origin only. nil means not known.
    func tripsPlatform(_ leg: Leg) -> String? {
        leg.from == leg.service.origin ? live(leg.service.id).platform : leg.service.stop(leg.from.code)?.platform
    }
    func tripsPlatformText(_ leg: Leg) -> String {
        guard let p = tripsPlatform(leg) else { return "Platform not announced" }
        // Only the service's first station has a live, confirmable platform.
        return leg.from == leg.service.origin && live(leg.service.id).platformConfirmed ? "Platform \(p)" : "Platform \(p), not confirmed"
    }
    /// "09:16", or "Expected 09:31, originally 09:16".
    func tripsTime(_ planned: Date, _ serviceID: String) -> String {
        if live(serviceID).cancelled { return "\(Fmt.time(planned)) cancelled" }
        guard let e = expected(planned, serviceID), e != planned else { return Fmt.time(planned) }
        return "Expected \(Fmt.time(e)), originally \(Fmt.time(planned))"
    }
    /// Index of the first change with less time than asked for.
    func tripsRisk(_ j: Journey) -> Int? {
        j.legs.indices.first { i in
            guard let m = transferMinutes(j, after: i), state.now < (expected(j.legs[i + 1].departure, j.legs[i + 1].service.id) ?? j.legs[i + 1].departure) else { return false }
            return m < state.prefs.transferBuffer
        }
    }
    /// What the passenger is doing now. Boarding is only ever what they told us.
    func tripsMoment(_ j: Journey) -> TripsMoment {
        if j.legs.contains(where: { live($0.service.id).cancelled }) { return .cancelled }
        if phase(j) == .finished { return .arrived }
        let leg = currentLeg(j), id = leg.service.id
        let departure = expected(leg.departure, id) ?? leg.departure
        let boarded = state.boardedServiceID == id
        if tripsRisk(j) != nil { return .atRisk }
        if !boarded, leg != j.legs[0], state.now < departure { return .connection }
        if boarded { return .onBoard }
        if state.now >= departure { return .departed }
        if case .late = serviceState(id) { return .delayed }
        return state.now >= departure.addingTimeInterval(-15 * 60) ? .boarding : .before
    }
    /// The booked or tracked journey that uses this service.
    func tripsOriginal(_ serviceID: String) -> (booking: Booking?, journey: Journey)? {
        func uses(_ j: Journey) -> Bool { j.legs.contains { $0.service.id == serviceID } }
        for b in upcomingBookings + pastBookings {
            if let j = b.directions.compactMap({ b.journey($0) }).first(where: uses) { return (b, j) }
        }
        if let leg = state.tracked.first(where: { $0.service.id == serviceID }) { return (nil, .tripsSingle(leg)) }
        guard let s = service(serviceID) else { return nil }
        return (nil, .tripsSingle(Leg(service: s, from: s.origin, to: s.destination)))
    }
}

enum TripsMoment { case before, boarding, departed, onBoard, connection, delayed, atRisk, cancelled, arrived
    var isDisrupted: Bool { self == .delayed || self == .atRisk || self == .cancelled }
}

extension Journey {
    static func tripsSingle(_ leg: Leg) -> Journey { Journey(id: leg.id, legs: [leg], fares: []) }
    var tripsRoute: String { "\(from.name) to \(to.name)" }
    var tripsTimes: String { "\(Fmt.time(departure)) – \(Fmt.time(arrival))" }
}

/// The most useful fact right now, as the largest thing on the screen.
struct TripsHero: View {
    @Environment(AppStore.self) private var store
    var journey: Journey

    var body: some View {
        let t = text
        VStack(alignment: .leading, spacing: 6) {
            Text(t.label).font(.rowTitle).foregroundStyle(Color.secondaryInk)
            Text(t.value).font(.platformText)
            if let platformChange {
                Label(platformChange, systemImage: "exclamationmark.triangle.fill").font(.rowTitle).foregroundStyle(Color.amber)
            }
            Text(t.detail).font(.bodyText)
            if ![.cancelled, .arrived].contains(store.tripsMoment(journey)) {
                StatusLabel(state: store.serviceState(store.currentLeg(journey).service.id))
            }
            if store.state.offline {
                Text("Last known at \(Fmt.time(store.state.lastRefreshed))").font(.support).foregroundStyle(Color.secondaryInk)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentTransition(.numericText())
        .motion([t.label, t.value, t.detail, platformChange ?? ""])
        .accessibilityElement(children: .combine)
        // Keyed by train too, so moving to the next leg is not read as a platform change.
        // The alert banner reads the change out, unless platform alerts are off for this train.
        .onChange(of: [store.currentLeg(journey).service.id, store.tripsPlatform(store.currentLeg(journey)) ?? ""]) { old, new in
            if old[0] == new[0], !old[1].isEmpty, !new[1].isEmpty, !store.alertKinds(for: new[0]).contains(.platformChanged) {
                AccessibilityNotification.Announcement("Platform changed from \(old[1]) to \(new[1]).").post()
            }
        }
    }

    /// Only while the passenger still has to reach the platform.
    private var platformChange: String? {
        let leg = store.currentLeg(journey), l = store.live(leg.service.id)
        guard [.before, .boarding, .delayed, .connection, .atRisk].contains(store.tripsMoment(journey)),
              store.state.boardedServiceID != leg.service.id, leg.from == leg.service.origin,
              let old = l.previousPlatform, let new = l.platform, old != new else { return nil }
        return "Platform changed from \(old) to \(new)"
    }

    private var text: (label: String, value: String, detail: String) {
        let leg = store.currentLeg(journey), id = leg.service.id
        let platform = store.tripsPlatformText(leg)
        let departs = store.tripsTime(leg.departure, id)
        let arrives = Fmt.time(store.expected(journey.arrival, journey.legs[journey.legs.count - 1].service.id) ?? journey.arrival)
        switch store.tripsMoment(journey) {
        case .before:
            return ("\(Fmt.day(leg.departure, now: store.state.now)) · departs", Fmt.time(leg.departure), "\(platform)\n\(leg.from.name) to \(journey.to.name)")
        case .boarding:
            return ("Leaving soon from \(leg.from.name)", platform, "\(departs) to \(leg.to.name)")
        case .departed:
            return ("Due to have left at \(Fmt.time(store.expected(leg.departure, id) ?? leg.departure))", "Arrive \(arrives)", "\(journey.to.name). Tell us if you are on this train.")
        case .onBoard:
            guard let next = leg.callingPoints.dropFirst().first(where: { s in s.time.map { (store.expected($0, id) ?? $0) > store.state.now } ?? false }),
                  let time = next.arrival else { return ("Arriving", leg.to.name, "Due \(arrives)") }
            return ("Next stop", next.station.name, "\(store.tripsTime(time, id)). Arrive \(journey.to.name) \(arrives).")
        case .connection:
            let i = journey.legs.firstIndex(of: leg) ?? 0
            let minutes = i > 0 ? store.transferMinutes(journey, after: i - 1) : nil
            return ("Change at \(leg.from.name)", platform, "\(departs) to \(leg.to.name)" + (minutes.map { " · \($0) min to change" } ?? ""))
        case .delayed:
            return ("Your train is late", "Expected \(Fmt.time(store.expected(leg.departure, id) ?? leg.departure))", "Originally \(Fmt.time(leg.departure)). \(platform).")
        case .atRisk:
            let i = store.tripsRisk(journey) ?? 0
            let m = store.transferMinutes(journey, after: i) ?? 0
            return ("Your change at \(journey.legs[i].to.name) is at risk", "\(max(m, 0)) min to change", "You asked for \(store.state.prefs.transferBuffer) minutes.")
        case .cancelled:
            let gone = journey.legs.first { store.live($0.service.id).cancelled } ?? leg
            return ("\(gone.from.name) to \(gone.to.name)", "Cancelled", "The \(Fmt.time(gone.departure)) has been cancelled.")
        case .arrived:
            return ("Journey finished", "Arrived", "\(journey.to.name) · due \(arrives)")
        }
    }
}

/// Every calling point, leg by leg, with planned times kept beside estimates.
struct TripsTimeline: View {
    @Environment(AppStore.self) private var store
    var journey: Journey

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(journey.legs.enumerated()), id: \.element.id) { i, leg in
                if i > 0 {
                    Text("Change trains at \(leg.from.name)").font(.rowTitle).padding(.vertical, 8)
                }
                Text("\(leg.service.operatorName) to \(leg.service.destination.name)")
                    .font(.support).foregroundStyle(Color.secondaryInk).padding(.bottom, 4)
                let stops = leg.callingPoints
                ForEach(stops) { stop in
                    // Timetable and expected times only: this is how far the service should be, not a tracked position.
                    let arrived = passed(stop.arrival ?? stop.departure, leg)
                    let departed = stop.id != stops.last?.id && passed(stop.departure, leg)
                    let next = passed(stops.first?.departure, leg) && leg == store.currentLeg(journey) && stop == store.nextStop(leg)
                    HStack(spacing: 12) {
                        RouteNode(mark: stop.station != journey.from && stop.station != journey.to && (stop.station == leg.from || stop.station == leg.to) ? .change : .stop,
                                  isFirst: stop.id == stops.first?.id, isLast: stop.id == stops.last?.id)
                            .overlay { TripsProgress(arrived: arrived, departed: departed, next: next, isFirst: stop.id == stops.first?.id) }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(stop.station.name).font(.rowTitle)
                            if let time = stop.time {
                                Text(store.tripsTime(time, leg.service.id)).font(.support).monospacedDigit()
                            }
                            if stop.station == leg.from, !store.live(leg.service.id).cancelled, store.tripsPlatform(leg) != nil {
                                Text(store.tripsPlatformText(leg)).font(.support).foregroundStyle(Color.secondaryInk)
                            }
                        }
                        .padding(.vertical, 10)
                        .contentTransition(.numericText())
                        Spacer(minLength: 0)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .motion([stop.time.map { store.tripsTime($0, leg.service.id) } ?? "", store.tripsPlatformText(leg), "\(arrived) \(departed) \(next)"])
                    .accessibilityElement(children: .combine)
                    .accessibilityValue(next ? "Next stop, by expected times" : arrived ? "Passed, by expected times" : "")
                }
            }
        }
    }

    private func passed(_ planned: Date?, _ leg: Leg) -> Bool {
        guard let planned, !store.live(leg.service.id).cancelled else { return false }
        return (store.expected(planned, leg.service.id) ?? planned) <= store.state.now
    }
}

/// Drawn over a RouteNode: a heavier line and filled node where the service has been, a ring on the next stop.
private struct TripsProgress: View {
    var arrived: Bool
    var departed: Bool
    var next: Bool
    var isFirst: Bool

    var body: some View {
        ZStack {
            // The gap keeps the line clear of the largest node.
            VStack(spacing: 22) {
                Rectangle().scaleEffect(y: arrived && !isFirst ? 1 : 0, anchor: .top)
                Rectangle().scaleEffect(y: departed ? 1 : 0, anchor: .top)
            }
            .frame(width: 5)
            Circle().frame(width: 13, height: 13).scaleEffect(arrived ? 1 : 0).opacity(arrived ? 1 : 0)
            Circle().stroke(lineWidth: 2).frame(width: 24, height: 24).scaleEffect(next ? 1 : 0.5).opacity(next ? 1 : 0)
        }
        .foregroundStyle(Color.accentInk)
        .accessibilityHidden(true)
    }
}
