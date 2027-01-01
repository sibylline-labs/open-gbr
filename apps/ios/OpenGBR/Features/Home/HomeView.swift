import SwiftUI

/// Lets saved and recent routes bring up the planner while a trip is featured on Home.
@Observable final class HomePlanning {
    static let shared = HomePlanning()
    var isPlanning = false
}

extension SavedRoute {
    var homeTitle: String {
        if let name, !name.isEmpty { return name }
        let short = ["EUS": "Euston", "MAN": "Manchester"][from.code] ?? from.name
        return "\(short) → \(to.name)"
    }
    /// Trains still to leave, or nil when there are none.
    func homeTimes(_ store: AppStore) -> String? {
        let next = store.nextTrains(from: from, to: to)
        return next.isEmpty ? nil : next.map { Fmt.time($0.departure) }.joined(separator: "  •  ")
    }
}

extension AppStore {
    /// Opens a saved or recent route. True means the planner on Home is ready for it.
    /// Off the sample route the planner can only say no, so this shows the next train or the departure board instead.
    func homeOpen(from: Station, to: Station, party: [Traveller]? = nil, router: Router) -> Bool {
        var d = state.draft
        d.from = from; d.to = to
        if query(d) == nil, case .unsupportedRoute = Self.search(d, now: state.now) {
            router.push(nextTrains(from: from, to: to).first.map { .serviceDetail(serviceID: $0.service.id, at: from) } ?? .board(from))
            return false
        }
        prefill(from: from, to: to, party: party)
        HomePlanning.shared.isPlanning = true
        return true
    }
}

/// H00 and H01.
struct HomeView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    private let planning = HomePlanning.shared
    /// The entrance plays once per app run, even if the tabs are rebuilt.
    private static var entered = false
    @State private var skipEntrance = HomeView.entered

    private var todays: [Booking] {
        store.pastBookings.filter {
            ![.refunded, .replaced, .expired].contains($0.ticketState)
                && Demo.calendar.isDate(($0.inbound ?? $0.outbound).departure, inSameDayAs: store.state.now)
        }
    }
    private func journey(_ b: Booking) -> Journey { b.journey(store.currentDirection(b)) ?? b.outbound }

    /// The trip to feature. A late train stays here after its planned arrival.
    private var trip: (booking: Booking?, journey: Journey)? {
        if let b = todays.first(where: { store.phase(journey($0)) != .finished }) ?? store.currentBooking {
            if store.phase(journey(b)) != .finished { return (b, journey(b)) }
        }
        let tracked = store.activeTracked.map { Journey(id: $0.id, legs: [$0], fares: []) }
        return tracked.first { store.phase($0) != .finished }.map { (nil, $0) }
    }

    var body: some View {
        let trip = trip
        ScrollViewReader { scroll in
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    header.id("top")
                    OfflineNotice()
                    Text(greeting)
                        .font(.system(.largeTitle, weight: .bold)).accessibilityAddTraits(.isHeader)
                        .fixedSize(horizontal: false, vertical: true)

                    if let trip {
                        HomeTripCard(booking: trip.booking, journey: trip.journey)
                        if store.upcomingBookings.count > 1 {
                            textLink("Switch journey") { router.sheet = .switchJourney }
                        }
                    } else if let done = todays.first(where: { store.phase(journey($0)) == .finished }) {
                        finished(done)
                    }

                    VStack(spacing: 8) {
                        if trip == nil {
                            PlannerPanel()
                        } else if planning.isPlanning {
                            PlannerPanel()
                            textLink("Hide planner") { planning.isPlanning = false }
                        } else {
                            planAnother
                        }
                    }
                    .id("planner")

                    favourites { r in
                        if store.homeOpen(from: r.from, to: r.to, router: router) {
                            scroll.scrollTo(trip == nil ? "top" : "planner", anchor: .top)
                        }
                    }
                }
                .motion(store.state.draft).motion(planning.isPlanning).motion(trip?.journey.id)
                .entrance { view, shown in view.opacity(shown || skipEntrance ? 1 : 0).offset(y: shown || skipEntrance ? 0 : 8) }
                .onAppear { Self.entered = true }
                .padding(.horizontal, Metric.gutter).padding(.vertical, 12)
                .frame(maxWidth: Metric.maxContent, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
        }
        .background(Color.page)
        .foregroundStyle(Color.ink)
        .navigationTitle("Home")
        .toolbar(.hidden, for: .navigationBar)
        .onChange(of: store.state.bookings) { planning.isPlanning = false }
    }

    /// UK time. The no-break space keeps "Where to?" together when the line wraps.
    private var greeting: String {
        let part = switch Demo.calendar.component(.hour, from: store.state.now) {
        case 5..<12: "morning"
        case 12..<17: "afternoon"
        default: "evening"
        }
        let hello = store.firstName.map { "\(part.capitalized) \($0)!" } ?? "Good \(part)."
        return hello + " Where\u{00A0}to?"
    }

    private var header: some View {
        HStack(spacing: 8) {
            Wordmark()
            Spacer(minLength: 8)
            TabActions()
        }
    }

    private var planAnother: some View {
        Button { planning.isPlanning = true } label: {
            HStack(spacing: 14) {
                Image(systemName: "magnifyingglass").accessibilityHidden(true)
                Text("Plan another journey").multilineTextAlignment(.leading)
                Spacer(minLength: 8)
                Image(systemName: "chevron.right").accessibilityHidden(true)
            }
        }
        .buttonStyle(.secondary)
    }

    private func finished(_ b: Booking) -> some View {
        let j = journey(b)
        return VStack(alignment: .leading, spacing: 10) {
            Text("Journey finished").font(.sectionTitle)
            Text("\(j.to.name) · due \(Fmt.time(j.arrival))").font(.support).foregroundStyle(Color.secondaryInk)
            Button("Plan return") {
                store.prefill(from: j.to, to: j.from, party: b.party)
                store.state.draft.tripType = .single
                store.recordSearch()
                router.push(.results)
            }
            .buttonStyle(.secondary)
            textLink("Get help") { router.push(.help) }
        }
    }

    private func textLink(_ title: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.rowTitle).foregroundStyle(Color.accentInk)
                .frame(maxWidth: .infinity, minHeight: Metric.tap).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private func favourites(select: @escaping (SavedRoute) -> Void) -> some View {
        let pinned = store.state.savedRoutes.filter(\.pinned).prefix(2)
        return VStack(alignment: .leading, spacing: 0) {
            SectionHeader(title: "Favourites", action: "See all") { router.open(.trips) }
            if pinned.isEmpty {
                Text("No favourites yet.").font(.support).foregroundStyle(Color.secondaryInk).padding(.top, 8)
                HeadingButton(title: "Add one in Trips", alignment: .leading) { router.open(.trips) }
            }
            ForEach(pinned) { r in
                NavRow(icon: "star", title: r.homeTitle, detail: r.homeTimes(store)) { select(r) }
                    .accessibilityLabel(["\(r.from.name) to \(r.to.name)", r.homeTimes(store)].compactMap { $0 }.joined(separator: ", "))
                Hairline()
            }
            if !store.state.recents.isEmpty {
                NavRow(icon: "clock", title: "Recent searches") { router.push(.recentSearches) }
            }
        }
    }
}

/// The pine panel for a booked or tracked trip, in each of the Home states.
private struct HomeTripCard: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(Router.self) private var router
    var booking: Booking?
    var journey: Journey

    private var leg: Leg { store.currentLeg(journey) }
    private var cancelledLeg: Leg? { journey.legs.first { store.live($0.service.id).cancelled } }
    private var onBoard: Bool { store.phase(journey) == .onBoard }
    private var state: ServiceState { store.serviceState((cancelledLeg ?? leg).service.id) }

    /// The next change still to be made, if there is one.
    private var pendingChange: Int? {
        (0..<journey.legs.count - 1).first {
            let next = journey.legs[$0 + 1]
            return store.state.now < (store.expected(next.departure, next.service.id) ?? next.departure)
        }
    }
    private var connection: (index: Int, minutes: Int?, atRisk: Bool)? {
        guard cancelledLeg == nil, let i = pendingChange else { return nil }
        let m = store.transferMinutes(journey, after: i)
        let atRisk = m.map { $0 < store.state.prefs.transferBuffer } ?? false
        // "Changing" means between the two trains, or a change that is now at risk.
        return atRisk || leg == journey.legs[i + 1] ? (i, m, atRisk) : nil
    }
    private var platformChange: (old: String, new: String)? {
        let l = store.live(leg.service.id)
        guard cancelledLeg == nil, !onBoard, leg.from == leg.service.origin,
              let old = l.previousPlatform, let new = l.platform, old != new else { return nil }
        return (old, new)
    }
    private var platformText: String {
        let l = store.live(leg.service.id)
        // Live platforms are published for the service's first station only.
        let origin = leg.from == leg.service.origin
        guard let p = origin ? l.platform : leg.service.stop(leg.from.code)?.platform else { return "Platform not announced" }
        return origin && l.platformConfirmed ? "Platform \(p)" : "Platform \(p), not confirmed"
    }

    var body: some View {
        let connection = connection
        let change = platformChange
        VStack(alignment: .leading, spacing: 12) {
            ViewThatFits(in: .horizontal) {
                HStack { dateLine; Spacer(); StatusLabel(state: state, onPanel: true) }
                VStack(alignment: .leading, spacing: 6) { dateLine; StatusLabel(state: state, onPanel: true) }
            }

            if let cancelledLeg {
                headline("The \(Fmt.time(cancelledLeg.departure)) has been cancelled.",
                         "You can’t reach \(journey.to.name) at \(Fmt.time(journey.arrival)) on this train.", .dangerOnPanel)
            } else if let connection {
                let next = journey.legs[connection.index + 1]
                let p = store.live(next.service.id).platform.map { "platform \($0)" } ?? "a platform not yet announced"
                headline("Change at \(next.from.name)",
                         (connection.minutes.map { "\($0) minutes to change." } ?? "Change time unknown.")
                            + (connection.atRisk ? " You asked for \(store.state.prefs.transferBuffer)." : "")
                            + " The \(Fmt.time(next.departure)) leaves from \(p).",
                         connection.atRisk ? .amberOnPanel : .warmWhite)
            } else if onBoard, let stop = store.nextStop(leg).flatMap({ $0.station == leg.from ? leg.callingPoints.dropFirst().first : $0 }),
                      let planned = stop.time {
                headline("Next stop: \(stop.station.name)",
                         store.expected(planned, leg.service.id).map { "Expected \(Fmt.time($0))" }
                            ?? "Scheduled \(Fmt.time(planned)). No live estimate.", .warmWhite)
            } else if let change {
                headline("Go to platform \(change.new)", "Changed from platform \(change.old).", .amberOnPanel)
            }

            Button { openJourney() } label: {
                VStack(alignment: .leading, spacing: 0) {
                    stopRow(journey.departure, journey.legs[0], journey.from, first: true)
                    stopRow(journey.arrival, journey.legs[journey.legs.count - 1], journey.to, first: false)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain).accessibilityHint("Opens the journey")

            // A cancelled train has no platform or seat to go to.
            if cancelledLeg == nil {
                // Left out on board, and where the headline already names this train's platform.
                let showPlatform = !onBoard && (connection.map { leg != journey.legs[$0.index + 1] } ?? (change == nil))
                Hairline(color: .warmWhite.opacity(0.35))
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline) { if showPlatform { platform; Spacer() }; seat }
                    VStack(alignment: .leading, spacing: 4) { if showPlatform { platform }; seat }
                }
            }

            actions(connection: connection)
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(Color.warmWhite)
        .background(Color.panel, in: .rect(cornerRadius: Metric.panelRadius))
    }

    private var dateLine: some View {
        Text(Fmt.day(journey.departure, now: store.state.now)).font(.rowTitle)
    }
    private var platform: some View {
        Text(platformText).font(.system(.title2, weight: .bold)).foregroundStyle(Color.lime)
    }
    @ViewBuilder private var seat: some View {
        if let booking {
            Text("Coach \(booking.coach) · \(booking.party.count > 1 ? "Seats" : "Seat") \(booking.seat)").font(.support.weight(.semibold))
        } else {
            Text("Tracked · no ticket").font(.support.weight(.semibold))
        }
    }

    private func headline(_ title: String, _ detail: String, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.system(.title2, weight: .bold)).foregroundStyle(color)
            Text(detail).font(.bodyText)
        }
        .accessibilityElement(children: .combine)
    }

    private func stopRow(_ planned: Date, _ l: Leg, _ station: Station, first: Bool) -> some View {
        let expected = store.expected(planned, l.service.id)
        let time = VStack(alignment: .leading, spacing: 0) {
            Text(Fmt.time(planned)).font(.timeText).strikethrough(store.live(l.service.id).cancelled)
            if let expected, expected != planned {
                Text("Exp \(Fmt.time(expected))").font(.support.weight(.semibold).monospacedDigit()).foregroundStyle(Color.amberOnPanel)
                    .accessibilityLabel("Expected \(Fmt.time(expected))")
            }
        }
        .fixedSize()
        let name = Text(station.name).font(.rowTitle).multilineTextAlignment(.leading)
        // One layout for both rows, so the line joins up.
        return Group {
            if typeSize.isAccessibilitySize {
                HStack(spacing: 10) {
                    RouteNode(isFirst: first, isLast: !first, color: .lime, background: .panel)
                    VStack(alignment: .leading) { time; name }.padding(.vertical, 6)
                    Spacer(minLength: 0)
                }
            } else {
                HStack(spacing: 14) {
                    time.padding(.vertical, 4)
                    RouteNode(isFirst: first, isLast: !first, color: .lime, background: .panel)
                    name
                    Spacer(minLength: 0)
                }
            }
        }
        .frame(minHeight: 40).fixedSize(horizontal: false, vertical: true)
    }

    private func openJourney() {
        if let booking { router.push(.bookedTrip(booking.reference)) }
        else { router.push(.trackedTrip(serviceID: leg.service.id)) }
    }

    /// One primary button and at most one secondary. The card itself opens the journey.
    @ViewBuilder private func actions(connection: (index: Int, minutes: Int?, atRisk: Bool)?) -> some View {
        if let cancelledLeg {
            Button("Find alternatives") { router.push(.alternatives(serviceID: cancelledLeg.service.id)) }.buttonStyle(.primary)
            if let booking { ticketButton(booking).buttonStyle(PlannerPanelButtonStyle()) }
            else { Button("Get help") { router.push(.help) }.buttonStyle(PlannerPanelButtonStyle()) }
        } else if let connection {
            Button("View connection") { router.push(.connection(journey)) }.buttonStyle(.primary)
            if connection.atRisk { alternatives(journey.legs[connection.index]) }
            else if let booking { ticketButton(booking).buttonStyle(PlannerPanelButtonStyle()) }
        } else {
            if let booking { ticketButton(booking).buttonStyle(.primary) }
            else { Button("View train") { openJourney() }.buttonStyle(.primary) }
            if case .late = state { alternatives(leg) }
        }
    }

    private func alternatives(_ l: Leg) -> some View {
        Button("Find alternatives") { router.push(.alternatives(serviceID: l.service.id)) }.buttonStyle(PlannerPanelButtonStyle())
    }

    private func ticketButton(_ b: Booking) -> some View {
        let ready = b.ticketState == .ready
        return Button {
            if ready, let t = b.party.first {
                router.ticket = TicketRef(booking: b.reference, traveller: t.id, direction: store.currentDirection(b))
            } else {
                router.push(.ticketRecovery(b.reference))
            }
        } label: {
            Label(ready ? "Show ticket" : "Check ticket", systemImage: "ticket")
        }
    }
}
