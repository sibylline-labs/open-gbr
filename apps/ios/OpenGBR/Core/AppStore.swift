import Foundation
import Observation

/// Everything the demo remembers. Saved on the device as one JSON value.
struct DemoState: Codable {
    var identity: Identity?
    var hasLaunched = false
    /// Tab a returning session opens on.
    var lastTab: AppTab?
    var now = Demo.entry
    /// How far the clock has been moved from real time by the demo controls.
    var clockOffset: TimeInterval = 0
    var timetableStart = Demo.entry
    var offline = false
    var lastRefreshed = Demo.entry
    var draft = Demo.draft
    var checkout: Checkout?
    /// Pay was pressed while offline and the outcome is not known yet.
    var orderPending = false
    var bookings: [Booking] = Demo.pastBookings
    /// Services followed without a ticket.
    var tracked: [Leg] = []
    /// Journey featured on Home, as a booking reference.
    var featured: String?
    /// Service the passenger said they boarded. Never inferred from the clock.
    var boardedServiceID: String?
    var live = Demo.live
    var savedRoutes = Demo.savedRoutes
    var recents = Demo.recents
    var pinnedStations: [Station] = [Demo.eus]
    var recentBoards: [Station] = []
    var alerts: [AppAlert] = []
    /// Per-service overrides of the default alert kinds (T03).
    var alertOverrides: [String: Set<AlertKind>] = [:]
    var travellers: [Traveller] = [Demo.you, Demo.companion, Demo.child]
    var defaultParty: Set<UUID> = [Demo.you.id]
    var prefs = Preferences()
}

enum BookingError: Error, Equatable { case nothingToBook, unknownPrice, soldOut, cancelled, departed }

enum SearchResult {
    case journeys([Journey])
    case unsupportedRoute
    case noTrains
    case loading
}

/// One request to the journey API.
struct JourneyQuery: Hashable {
    var from: Station
    var to: Station
    var after: Date
}

@Observable final class AppStore {
    var state: DemoState { didSet { save() } }
    @ObservationIgnored private let defaults: UserDefaults?
    private static let key = "demo-state-v2"
    /// nil means sample trains only.
    @ObservationIgnored private let api: RailAPI?
    private var loaded: [JourneyQuery: (journeys: [Journey], feed: FeedStatus)] = [:]
    private var failed: Set<JourneyQuery> = []
    @ObservationIgnored private var loading: [JourneyQuery: Task<Void, Never>] = [:]

    /// Pass nil to keep state in memory only (tests and previews).
    init(defaults: UserDefaults? = .standard, api: RailAPI? = nil) {
        self.defaults = defaults
        self.api = api
        if let data = defaults?.data(forKey: Self.key), let s = try? JSONDecoder().decode(DemoState.self, from: data) {
            state = s
            Demo.table = Timetable(start: s.timetableStart)
        } else {
            state = DemoState()
        }
    }
    private func save() {
        guard let defaults, let data = try? JSONEncoder().encode(state) else { return }
        defaults.set(data, forKey: Self.key)
    }

    /// Restores the starting account. Never touches Apple Wallet.
    func reset() { state = DemoState() }

    // MARK: Identity
    var firstName: String? { state.identity == .sample ? "Alex" : nil }
    var initials: String? { state.identity == .sample ? "AB" : nil }
    // shortcut: a fixed demo login that ships in the app and protects nothing, replace when there is a real account service.
    static func loginMatches(name: String, password: String) -> Bool {
        name.trimmingCharacters(in: .whitespaces).lowercased() == "alex" && password == "1"
    }

    // MARK: Search
    func swapStations() { (state.draft.from, state.draft.to) = (state.draft.to, state.draft.from) }

    var draftProblem: String? {
        let d = state.draft
        if d.from == d.to || d.from.members.contains(d.to.code) || d.to.members.contains(d.from.code) { return "Choose two different stations." }
        if d.party.isEmpty { return "Add at least one traveller." }
        if !d.party.contains(where: { !$0.isChild }) { return "Children need an adult." }
        if d.tripType == .returnTrip && d.returnDate <= d.date { return "The return must be after the outbound journey." }
        return nil
    }
    func hasExpiredRailcard(_ t: Traveller) -> Bool {
        // Children travel on the child fare, so their Railcard never matters. A Railcard is valid through its last day.
        guard !t.isChild, t.railcard != nil, let e = t.railcardExpiry else { return false }
        let travel = state.draft.timeMode == .now ? state.now : state.draft.date
        return e < Demo.calendar.startOfDay(for: travel)
    }
    /// Changes who is travelling, in the search and in any order being assembled.
    func setParty(_ party: [Traveller]) {
        state.draft.party = party
        state.checkout?.party = party
        if let c = state.checkout, c.seatChoices.count > party.count { state.checkout?.seatChoices = [] }
    }

    func search() -> SearchResult { search(state.draft) }

    /// The API request for a search, or nil when only the sample timetable can answer it.
    func query(_ d: SearchDraft) -> JourneyQuery? {
        // shortcut: groups use the sample trains, send the API's own group ids when they should not.
        guard api != nil, !state.offline, !d.from.isGroup, !d.to.isGroup, d.from.code != d.to.code else { return nil }
        // Whole hours from the clock, so a ticking clock does not ask again every minute.
        let hour = Demo.calendar.dateInterval(of: .hour, for: state.now)!.start
        // shortcut: one page of 20 trains from this time, and only that day. Page through when busy routes or late nights need more.
        let after = switch d.timeMode {
        case .now: hour
        case .departAfter: max(d.date, hour)
        case .arriveBy: max(d.date.addingTimeInterval(-4 * 3600), hour)
        }
        return JourneyQuery(from: d.from, to: d.to, after: Demo.calendar.dateInterval(of: .minute, for: after)!.start)
    }
    /// API trains once loaded, or the sample timetable when the API cannot be used.
    func search(_ d: SearchDraft) -> SearchResult {
        guard let q = query(d) else { return Self.search(d, now: state.now) }
        if let reply = loaded[q] {
            let found = Self.matching(reply.journeys, d, now: state.now)
            return found.isEmpty ? .noTrains : .journeys(found)
        }
        return failed.contains(q) ? Self.search(d, now: state.now) : .loading
    }
    /// Why a route cannot be booked when there is an API. nil in sample mode, which has its own wording.
    var apiUnsupported: String? {
        api == nil ? nil : state.offline ? "You’re offline. Only London–Birmingham sample trains are here." : "Choose a single station, not a station group."
    }
    /// The last request failed and there is nothing from earlier to show.
    func unreachable(_ d: SearchDraft) -> Bool { query(d).map { failed.contains($0) && loaded[$0] == nil } ?? false }

    @MainActor func load(_ d: SearchDraft) async {
        guard let api, let q = query(d) else { return }
        if let at = loaded[q]?.feed.fetchedAt, Date().timeIntervalSince(at) < FeedStatus.staleAfter { return }
        if let running = loading[q] { return await running.value }
        // Unstructured, so a screen going away does not cancel a request another may be waiting for.
        let task = Task { @MainActor in
            defer { loading[q] = nil }
            do {
                loaded[q] = try await api.journeys(from: q.from, to: q.to, after: q.after)
                failed.remove(q)
                if loaded.count > 30, let oldest = loaded.min(by: { $0.value.feed.fetchedAt! < $1.value.feed.fetchedAt! }) { loaded[oldest.key] = nil }
            } catch is CancellationError {
            } catch let e as URLError where e.code == .cancelled {
            } catch {
                failed.insert(q)
            }
        }
        loading[q] = task
        await task.value
    }
    /// Shows loading again rather than the fallback while it tries.
    @MainActor func retry(_ d: SearchDraft) async {
        if let q = query(d) { failed.remove(q) }
        await load(d)
    }
    /// Stations the API knows. Empty when there is no API or it fails, leaving the local list.
    func stations(matching q: String) async -> [Station] {
        guard let api, !state.offline else { return [] }
        return (try? await api.stations(matching: q)) ?? []
    }

    static func search(_ d: SearchDraft, now: Date) -> SearchResult {
        func matches(_ s: Station, _ code: String) -> Bool { s.code == code || s.members.contains(code) }
        let out = matches(d.from, "EUS") && matches(d.to, "BHM")
        guard out || (matches(d.from, "BHM") && matches(d.to, "EUS")) else { return .unsupportedRoute }
        // Other times and days get their own timetable, built around the time asked for.
        let around = switch d.timeMode {
        case .now: Demo.table.start
        case .departAfter: Timetable.start(for: max(d.date, now))
        case .arriveBy: Timetable.start(for: max(d.date.addingTimeInterval(-4 * 3600), now))
        }
        let table = around == Demo.table.start ? Demo.table : Timetable(start: around)
        let pool = out ? table.outbound : table.inbound
        let found = matching(pool, d, now: now)
        return found.isEmpty ? .noTrains : .journeys(found)
    }
    private static func matching(_ journeys: [Journey], _ d: SearchDraft, now: Date) -> [Journey] {
        journeys.filter {
            switch d.timeMode {
            case .now: $0.departure >= now
            case .departAfter: $0.departure >= max(d.date, now)
            case .arriveBy: $0.arrival <= d.date && $0.departure >= now
            }
        }
    }

    func recordSearch() {
        let d = state.draft
        state.recents.removeAll { $0.from == d.from && $0.to == d.to }
        state.recents.insert(RecentSearch(from: d.from, to: d.to, party: d.party), at: 0)
        state.recents = Array(state.recents.prefix(6))
    }
    /// Prefills the planner with a fresh time.
    func prefill(from: Station, to: Station, party: [Traveller]? = nil) {
        state.draft.from = from; state.draft.to = to
        state.draft.timeMode = .now; state.draft.date = state.now
        if let party { state.draft.party = party }
    }
    func useBirminghamDemo() { state.draft = Demo.draft; state.draft.date = state.now }

    // MARK: Checkout
    func beginCheckout(_ j: Journey, fare: Fare) {
        state.orderPending = false
        state.checkout = Checkout(outbound: j, inbound: nil, tripType: state.draft.tripType, party: state.draft.party, fare: fare,
                                  inboundFare: nil, seats: state.prefs.seats)
    }
    /// Why a journey cannot be booked now, or nil when it can.
    func bookingBlock(_ j: Journey) -> BookingError? {
        if j.soldOut { return .soldOut }
        if j.legs.contains(where: { live($0.service.id).cancelled }) { return .cancelled }
        return state.now > (expected(j.departure, j.legs[0].service.id) ?? j.departure) ? .departed : nil
    }
    /// The one way to create a booking. Clears the checkout, so repeated taps return the same booking.
    @discardableResult
    func simulateBooking() -> Result<Booking, BookingError> {
        guard let c = state.checkout else {
            if let b = lastConfirmed { return .success(b) }
            return .failure(.nothingToBook)
        }
        if let block = bookingBlock(c.outbound) ?? c.inbound.flatMap(bookingBlock) { return .failure(block) }
        guard let total = c.totalPence else { return .failure(.unknownPrice) }
        // The first reference is used once. Buying the same train again is a second booking.
        let isMain = booking(Demo.bookingReference) == nil && c.outbound.id == Demo.journeyID && Self.isSpecimenItinerary(c.outbound, tripType: c.tripType, party: c.party)
        var n = 2
        func reference(_ n: Int) -> String { "OG" + String(n * 48_611 + 1_234_567, radix: 36).uppercased() }
        while booking(reference(n)) != nil { n += 1 }
        let ref = isMain ? Demo.bookingReference : reference(n)
        // Seats are used only when everyone has one.
        let picked = c.seatChoices.count == c.party.count ? c.seatChoices : []
        let b = Booking(reference: ref, outbound: c.outbound, inbound: c.inbound, tripType: c.tripType, party: c.party,
                        fareName: c.fare.name, travelClass: c.fare.travelClass, totalPence: total, coach: picked.first?.coach ?? (isMain ? "C" : c.fare.travelClass == .first ? "K" : ["D", "E", "F", "B"][n % 4]),
                        seat: !picked.isEmpty ? picked.map { String($0.number) }.joined(separator: ", ")
                            : isMain ? "24" : (0..<c.party.count).map { String(5 + n * 11 % 50 + $0) }.joined(separator: ", "),
                        bookedAt: state.now, inboundFareName: c.inboundFare?.name)
        var s = state
        s.bookings.insert(b, at: 0)
        s.checkout = nil
        s.orderPending = false
        if c.outbound.legs.contains(where: { $0.service.id == s.boardedServiceID }) { s.boardedServiceID = nil }
        s.featured = ref
        state = s
        lastConfirmedReference = ref
        return .success(b)
    }
    private(set) var lastConfirmedReference: String?
    var lastConfirmed: Booking? { lastConfirmedReference.flatMap(booking) }

    // MARK: Bookings and tickets
    func booking(_ ref: String) -> Booking? { state.bookings.first { $0.reference == ref } }
    func updateBooking(_ ref: String, _ change: (inout Booking) -> Void) {
        guard let i = state.bookings.firstIndex(where: { $0.reference == ref }) else { return }
        change(&state.bookings[i])
    }
    private static func usable(_ b: Booking) -> Bool { ![.refunded, .replaced, .expired].contains(b.ticketState) }

    var upcomingBookings: [Booking] {
        state.bookings.filter { Self.usable($0) && !isOver($0) }
            .sorted { $0.outbound.departure < $1.outbound.departure }
    }
    var pastBookings: [Booking] { state.bookings.filter { b in !upcomingBookings.contains { $0.id == b.id } } }

    /// The trip Home shows. nil means show the planner.
    var currentBooking: Booking? {
        let live = upcomingBookings.filter { !hasEnded($0.inbound ?? $0.outbound) }
        return live.first { $0.reference == state.featured } ?? live.first
    }
    /// An open return can still be used for a month after the outward journey.
    private func isOver(_ b: Booking) -> Bool {
        if b.tripType == .openReturn, b.inbound == nil { return state.now >= openReturnExpiry(b) }
        return hasEnded(b.inbound ?? b.outbound)
    }
    /// The last second it is valid, so its date is the last day of travel.
    func openReturnExpiry(_ b: Booking) -> Date {
        Demo.calendar.date(byAdding: .month, value: 1, to: Demo.calendar.startOfDay(for: b.outbound.departure))!.addingTimeInterval(-1)
    }
    /// A late train ends when it is expected to arrive. A cancelled trip stays in view until the end of its day.
    func hasEnded(_ j: Journey) -> Bool {
        if j.legs.contains(where: { live($0.service.id).cancelled }) {
            return state.now >= Demo.calendar.startOfDay(for: j.arrival).addingTimeInterval(24 * 3600)
        }
        let last = j.legs[j.legs.count - 1]
        return state.now >= (expected(last.arrival, last.service.id) ?? last.arrival)
    }
    /// The leg group in play for a booking: outbound until it ends or the return leaves, then the return.
    func currentDirection(_ b: Booking) -> Direction {
        guard let back = b.inbound else { return .outbound }
        return hasEnded(b.outbound) || state.now >= back.departure ? .inbound : .outbound
    }

    /// True for the kind of trip the signed Wallet pass shows: one adult, direct, Euston to Birmingham.
    // shortcut: the pass file has a fixed date and time, sign one per booking when there is a pass server.
    static func isSpecimenItinerary(_ j: Journey, tripType: TripType, party: [Traveller]) -> Bool {
        j.feed == nil && j.from == Demo.eus && j.to == Demo.bhm && j.changes == 0 && tripType == .single && party.count == 1 && !party[0].isChild
    }
    func matchesSpecimen(_ b: Booking) -> Bool {
        Self.usable(b) && Self.isSpecimenItinerary(b.outbound, tripType: b.tripType, party: b.party)
    }
    /// Uses the real clock, because the real pass really expires.
    func specimenExpired(at date: Date = Date()) -> Bool { date >= Demo.passExpiry }

    // MARK: Live status
    func service(_ id: String) -> Service? {
        (state.bookings.flatMap { $0.outbound.legs + ($0.inbound?.legs ?? []) } + state.tracked).first { $0.service.id == id }?.service
            ?? Demo.services.first { $0.id == id }
            ?? Demo.previous?.services.first { $0.id == id }
    }
    /// The next trains that call at both stations, soonest first.
    func nextTrains(from: Station, to: Station, limit: Int = 2) -> [Leg] {
        Demo.services.map { Leg(service: $0, from: from, to: to) }
            .filter { !$0.callingPoints.isEmpty && $0.departure >= state.now && !live($0.service.id).cancelled }
            .sorted { $0.departure < $1.departure }.prefix(limit).map { $0 }
    }
    /// A service with no overlay has no estimate and no confirmed platform.
    func live(_ serviceID: String) -> LiveStatus {
        state.live[serviceID] ?? LiveStatus(delayMinutes: nil, platform: nil, platformConfirmed: false)
    }
    func serviceState(_ serviceID: String) -> ServiceState {
        let l = live(serviceID)
        if l.cancelled { return .cancelled }
        guard let d = l.delayMinutes else { return .unknown }
        return d == 0 ? .onTime : .late(d)
    }
    /// Expected time for a planned time, or nil when cancelled or unknown.
    func expected(_ planned: Date, _ serviceID: String) -> Date? {
        let l = live(serviceID)
        guard !l.cancelled, let d = l.delayMinutes else { return nil }
        return planned.addingTimeInterval(Double(d) * 60)
    }
    func phase(_ j: Journey) -> TripPhase {
        if j.legs.contains(where: { live($0.service.id).cancelled }) { return .disrupted }
        if hasEnded(j) { return .finished }
        if let b = state.boardedServiceID, j.legs.contains(where: { $0.service.id == b }) { return .onBoard }
        return .planned
    }
    /// First leg not yet finished.
    func currentLeg(_ j: Journey) -> Leg {
        j.legs.first { state.now < (expected($0.arrival, $0.service.id) ?? $0.arrival) } ?? j.legs[j.legs.count - 1]
    }
    func nextStop(_ leg: Leg) -> Stop? {
        leg.callingPoints.first { s in s.time.map { (expected($0, leg.service.id) ?? $0) > state.now } ?? false }
    }
    /// Minutes between expected arrival and the next departure, or nil if either is unknown.
    func transferMinutes(_ j: Journey, after i: Int) -> Int? {
        guard i + 1 < j.legs.count, let a = expected(j.legs[i].arrival, j.legs[i].service.id),
              let d = expected(j.legs[i + 1].departure, j.legs[i + 1].service.id) else { return nil }
        return Int(d.timeIntervalSince(a) / 60)
    }

    // MARK: Tracking (never creates a ticket)
    func isTracking(_ serviceID: String) -> Bool { state.tracked.contains { $0.service.id == serviceID } }
    /// Tracked trains still running. Finished ones drop off by themselves.
    var activeTracked: [Leg] { state.tracked.filter { !hasEnded(Journey(id: $0.id, legs: [$0], fares: [])) } }
    func track(_ leg: Leg) { if !isTracking(leg.service.id) { state.tracked.append(leg) } }
    func stopTracking(_ serviceID: String) { state.tracked.removeAll { $0.service.id == serviceID } }
    func confirmBoarded(_ serviceID: String) { state.boardedServiceID = serviceID }

    // MARK: Alerts
    var unreadCount: Int { state.alerts.filter { !$0.read }.count }
    func alertKinds(for serviceID: String) -> Set<AlertKind> { state.alertOverrides[serviceID] ?? state.prefs.alertKinds }
    private func post(_ kind: AlertKind, _ serviceID: String, _ title: String, _ impact: String, old: String? = nil, new: String? = nil, station: Station? = nil) {
        guard alertKinds(for: serviceID).contains(kind) else { return }
        state.alerts.insert(AppAlert(kind: kind, title: title, impact: impact, old: old, new: new,
                                     station: station ?? service(serviceID)?.origin ?? Demo.eus, serviceID: serviceID, time: state.now), at: 0)
    }

    // MARK: Demo controls
    /// Updates arrive only while online. Offline keeps the last known picture.
    private func changeLive(_ id: String, _ change: (inout LiveStatus) -> Void) {
        var l = live(id); change(&l); state.live[id] = l
        state.lastRefreshed = state.now
    }
    func advance(minutes: Int) { setNow(state.now.addingTimeInterval(Double(minutes) * 60)) }
    func setNow(_ d: Date) {
        state.clockOffset = d.timeIntervalSinceNow
        moveClock(to: d)
    }
    /// Follows the real clock and rolls the timetable on, so there are always trains ahead.
    func tick(_ real: Date = Date()) {
        moveClock(to: real.addingTimeInterval(state.clockOffset))
        let start = Timetable.start(for: state.now)
        guard start != Demo.table.start else { return }
        var used = Set((state.bookings.flatMap { $0.outbound.legs + ($0.inbound?.legs ?? []) } + state.tracked).map(\.service.id))
        used.formUnion(Demo.live.keys) // Screens already open keep their live status.
        Demo.table = Timetable(start: start)
        var s = state
        s.timetableStart = start
        s.live = Demo.live.merging(s.live.filter { used.contains($0.key) }) { new, _ in new }
        state = s
    }
    private func moveClock(to d: Date) {
        if d < state.now { state.boardedServiceID = nil }
        state.now = d
        if !state.offline { state.lastRefreshed = d }
        remindBeforeArrival()
    }
    /// One reminder per train, in the last 10 minutes of a journey the passenger said they boarded.
    private func remindBeforeArrival() {
        guard let id = state.boardedServiceID,
              let leg = (state.bookings.flatMap { $0.outbound.legs + ($0.inbound?.legs ?? []) } + state.tracked).first(where: { $0.service.id == id }),
              let arrival = expected(leg.arrival, id), arrival > state.now, arrival.timeIntervalSince(state.now) <= 600,
              !state.alerts.contains(where: { $0.kind == .arrivalReminder && $0.serviceID == id }) else { return }
        post(.arrivalReminder, id, "You arrive at \(leg.to.name) at \(Fmt.time(arrival)).", "Get your things together.", station: leg.to)
    }
    func setOffline(_ on: Bool) { state.offline = on; if !on { state.lastRefreshed = state.now } }
    func simulatePlatformChange(_ id: String = Demo.serviceID, to new: String = "11") {
        let old = live(id).platform
        guard !state.offline, !live(id).cancelled, old != new else { return }
        changeLive(id) { $0.previousPlatform = old; $0.platform = new; $0.platformConfirmed = true }
        if let old { post(.platformChanged, id, "Platform changed from \(old) to \(new).", "Go to platform \(new).", old: "Platform \(old)", new: "Platform \(new)") }
        else { post(.platformPublished, id, "Your train leaves from platform \(new).", "Go to platform \(new).", new: "Platform \(new)") }
    }
    func simulateDelay(_ id: String = Demo.serviceID, minutes: Int = 15) {
        guard !state.offline, !live(id).cancelled, live(id).delayMinutes != minutes, let p = service(id)?.stops.first?.departure else { return }
        changeLive(id) { $0.delayMinutes = minutes }
        let e = p.addingTimeInterval(Double(minutes) * 60)
        post(.delay, id, "Expected at \(Fmt.time(e)). Originally \(Fmt.time(p)).", "\(minutes) minutes late.", old: Fmt.time(p), new: Fmt.time(e))
    }
    func simulateCancellation(_ id: String = Demo.serviceID) {
        guard !state.offline, !live(id).cancelled, let p = service(id)?.stops.first?.departure else { return }
        changeLive(id) { $0.cancelled = true }
        post(.cancellation, id, "The \(Fmt.time(p)) has been cancelled.", "See other trains or get booking help.", old: Fmt.time(p), new: "Cancelled")
    }
    /// Makes the change at Rugby tight: 3 minutes instead of 10.
    func simulateConnectionRisk() {
        let id = Demo.connection.legs[0].service.id
        guard !state.offline, live(id).delayMinutes != 7 else { return }
        changeLive(id) { $0.delayMinutes = 7 }
        post(.connectionRisk, id, "You have 3 minutes to change. You asked for \(state.prefs.transferBuffer).", "Your change at Rugby is at risk.", old: "10 minutes", new: "3 minutes", station: Demo.rug)
    }
    func clearDisruption() { if !state.offline { state.live.merge(Demo.live) { $1 } } }
    /// Jumps straight to the booked Birmingham trip.
    func jumpToBookedTrip() {
        if let b = booking(Demo.bookingReference), upcomingBookings.contains(b) { state.featured = b.reference; return }
        state.bookings.removeAll { $0.reference == Demo.bookingReference }
        makeBookable(Demo.mainJourney)
        useBirminghamDemo()
        state.checkout = Checkout(outbound: Demo.mainJourney, tripType: .single, party: [Demo.you], fare: Demo.mainJourney.fares[0])
        simulateBooking()
    }
    func addGroupBooking() {
        guard booking(Demo.groupBooking.reference) == nil else { return }
        state.bookings.append(Demo.groupBooking)
    }
    func addConnectionTrip() {
        let j = Demo.connection
        makeBookable(j)
        state.checkout = Checkout(outbound: j, tripType: .single, party: [Demo.you], fare: j.fares[0])
        simulateBooking()
    }
    /// Demo shortcuts always work: put the clock back if the train has gone, and clear a cancellation.
    private func makeBookable(_ j: Journey) {
        for l in j.legs where live(l.service.id).cancelled { state.live[l.service.id] = Demo.live[l.service.id] }
        if bookingBlock(j) != nil { setNow(Demo.entry) }
    }
}
