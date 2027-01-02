import Foundation

/// Where trains and fares came from, and when. Anything not declared live is simulated.
struct FeedStatus: Codable, Hashable {
    enum Source: String, Codable { case sample, model, timetable, timetableEstimatedFares, live }
    var source: Source
    var fetchedAt: Date?
    static let sample = FeedStatus(source: .sample)
    static let staleAfter: TimeInterval = 15 * 60

    /// A source the app does not know is simulated.
    static func source(_ dataSource: String) -> Source {
        switch dataSource {
        case "rdm-live-snapshot": .live
        case "exact-corridor-timetable": .timetable
        case "published-timetable-modelled-fares": .timetableEstimatedFares
        default: .model
        }
    }
    func label(at now: Date) -> String {
        let stale = fetchedAt.map { now.timeIntervalSince($0) > Self.staleAfter } ?? false
        let text = switch source {
        case .sample: "Simulated · Sample trains and fares"
        case .model: "Simulated · Estimated times and fares"
        case .timetable: "Simulated · Published timetable, no live running"
        case .timetableEstimatedFares: "Simulated · Published timetable, estimated fares"
        case .live: stale ? "Last update \(Fmt.time(fetchedAt!))" : "Live"
        }
        return stale ? "Stale · " + text : text
    }
}

/// The journey API. `fetch` is replaceable so tests can supply the data.
struct RailAPI {
    var base: URL
    var fetch: (URL) async throws -> Data = RailAPI.get

    static func get(_ url: URL) async throws -> Data {
        let (data, response) = try await URLSession.shared.data(for: URLRequest(url: url, timeoutInterval: 8))
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return data
    }

    private func url(_ path: String, _ query: [(String, String)]) throws -> URL {
        var c = URLComponents(url: base.appendingPathComponent(path), resolvingAgainstBaseURL: false)
        c?.queryItems = query.map { URLQueryItem(name: $0.0, value: $0.1) }
        guard let url = c?.url else { throw URLError(.badURL) }
        return url
    }

    func stations(matching q: String) async throws -> [Station] {
        try Self.stations(from: await fetch(url("v1/stations", [("q", String(q.prefix(60))), ("limit", "50")])))
    }

    // Never send passengers or Railcards: `Pricing` applies the discounts, so the API would discount twice.
    func journeys(from: Station, to: Station, after: Date) async throws -> (journeys: [Journey], feed: FeedStatus) {
        let c = Demo.calendar.dateComponents([.year, .month, .day, .hour, .minute], from: after)
        let data = try await fetch(url("v1/journeys/search", [
            ("from", from.code), ("to", to.code), ("date", String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)),
            ("departAfter", String(format: "%02d:%02d", c.hour!, c.minute!)), ("limit", "20"),
        ]))
        return try Self.journeys(from: data, on: after, fetchedAt: Date())
    }

    // MARK: Decoding

    /// One bad entry is dropped rather than losing the whole reply.
    private struct Lossy<T: Decodable>: Decodable {
        var value: T?
        init(from decoder: Decoder) { value = try? T(from: decoder) }
    }
    private struct Place: Decodable { var crs: String; var name: String }
    private struct Moment: Decodable { var time: String; var dayOffset: Int }
    private struct Call: Decodable { var crs: String; var name: String; var arrival: Moment?; var departure: Moment?; var platform: String? }
    private struct APILeg: Decodable { var trainUid: String; var toc: String?; var mode: String?; var from: Place; var to: Place; var calls: [Call] }
    private struct Ticket: Decodable { var code: String; var description: String; var travelClass: String }
    private struct Route: Decodable { var code: String; var description: String }
    private struct TopFare: Decodable { var ticket: Ticket; var route: Route }
    private struct Option: Decodable {
        var id: String; var description: String; var band: String; var travelClass: String; var kind: String
        var validForDeparture: Bool; var amountPence: Int
    }
    private struct Split: Decodable {
        struct Part: Decodable {
            struct Restriction: Decodable { var valid: Bool }
            var from: Place; var to: Place; var amountPence: Int; var ticket: Ticket; var route: Route; var restriction: Restriction
        }
        var isSplit: Bool; var splitPence: Int?; var legs: [Part]
    }
    private struct APIJourney: Decodable { var legs: [APILeg]; var ticketOptions: [Lossy<Option>]?; var splitTicket: Lossy<Split>? }
    private struct Reply: Decodable { var dataSource: String; var journeys: [Lossy<APIJourney>]; var fares: [Lossy<TopFare>]? }
    private struct FoundStation: Decodable { var crs: String; var name: String; var kind: String? }
    private struct StationsReply: Decodable { var stations: [Lossy<FoundStation>] }

    static func stations(from data: Data) throws -> [Station] {
        var make = Stations()
        var seen = Set<String>()
        return try JSONDecoder().decode(StationsReply.self, from: data).stations.compactMap(\.value)
            // shortcut: cities are left out, pass their group ids to the journey search when the app should use them.
            .filter { $0.kind != "group" && !$0.crs.isEmpty && seen.insert($0.crs).inserted }.map { make($0.crs, $0.name) }
    }

    static func journeys(from data: Data, on date: Date, fetchedAt: Date) throws -> (journeys: [Journey], feed: FeedStatus) {
        let reply = try JSONDecoder().decode(Reply.self, from: data)
        let feed = FeedStatus(source: FeedStatus.source(reply.dataSource), fetchedAt: fetchedAt)
        var routes: [String: String] = [:]
        for f in (reply.fares ?? []).compactMap(\.value) { routes[f.ticket.code + "-" + f.route.code] = route(f.route.description) }
        var make = Stations()
        var seen = Set<String>()
        let found = reply.journeys.compactMap(\.value).compactMap { journey($0, on: date, feed: feed, routes: routes, &make) }
        return (found.filter { seen.insert($0.id).inserted }.sorted { $0.departure < $1.departure }, feed)
    }

    /// Every station in a reply comes from here, so the same CRS always compares equal.
    private struct Stations {
        var made: [String: Station] = [:]
        mutating func callAsFunction(_ crs: String, _ name: String) -> Station {
            if let s = made[crs] { return s }
            let s = Demo.station(crs).flatMap { $0.isGroup ? nil : $0 } ?? Station(code: crs, name: RailAPI.titled(name))
            made[crs] = s
            return s
        }
    }

    /// Puts an all-capitals name into title case. Other names are left alone.
    static func titled(_ name: String) -> String {
        guard name == name.uppercased() else { return name }
        var out = name.capitalized(with: Locale(identifier: "en_GB"))
        for word in ["And", "By", "De", "In", "Le", "Of", "On", "The", "Under", "Upon"] {
            out = out.replacingOccurrences(of: "(?<=[ -])\(word)(?=[ -])", with: word.lowercased(), options: .regularExpression)
        }
        return out
    }

    /// Built from calendar parts: adding seconds to midnight is wrong on clock-change days.
    private static func date(_ m: Moment, on day: Date) -> Date? {
        let p = m.time.split(separator: ":").compactMap { Int($0) }
        guard m.time.count == 5, p.count == 2, (0..<24).contains(p[0]), (0..<60).contains(p[1]), (0...7).contains(m.dayOffset) else { return nil }
        var c = Demo.calendar.dateComponents([.year, .month, .day], from: day)
        c.day! += m.dayOffset; c.hour = p[0]; c.minute = p[1]
        return Demo.calendar.date(from: c)
    }

    private static let operators = [
        "AW": "Transport for Wales", "CC": "c2c", "CH": "Chiltern Railways", "CS": "Caledonian Sleeper", "EM": "East Midlands Railway",
        "GC": "Grand Central", "GN": "Great Northern", "GR": "LNER", "GW": "Great Western Railway", "GX": "Gatwick Express",
        "HT": "Hull Trains", "HX": "Heathrow Express", "IL": "Island Line", "LD": "Lumo", "LE": "Greater Anglia",
        "LM": Timetable.lnr, "LO": "London Overground", "ME": "Merseyrail", "NT": "Northern", "SE": "Southeastern",
        "SN": "Southern", "SR": "ScotRail", "SW": "South Western Railway", "TL": "Thameslink", "TP": "TransPennine Express",
        "VT": Timetable.avanti, "XC": "CrossCountry", "XR": "Elizabeth line",
    ]

    private static func leg(_ l: APILeg, on day: Date, live: Bool, _ make: inout Stations) -> Leg? {
        guard l.calls.count >= 2, Set(l.calls.map(\.crs)).count == l.calls.count,
              let a = l.calls.firstIndex(where: { $0.crs == l.from.crs }), let b = l.calls.firstIndex(where: { $0.crs == l.to.crs }), a < b else { return nil }
        var stops: [Stop] = []
        var last = Date.distantPast
        for c in l.calls {
            let arrival = c.arrival.flatMap { date($0, on: day) }, departure = c.departure.flatMap { date($0, on: day) }
            guard (c.arrival == nil) == (arrival == nil), (c.departure == nil) == (departure == nil) else { return nil }
            for t in [arrival, departure].compactMap({ $0 }) {
                guard t >= last else { return nil }
                last = t
            }
            // Only a live feed's platforms are real. The others are made up.
            stops.append(Stop(station: make(c.crs, c.name), arrival: arrival, departure: departure, platform: live ? c.platform : nil))
        }
        guard let departs = stops[a].departure, stops[b].arrival != nil else { return nil }
        let d = Demo.calendar.dateComponents([.year, .month, .day], from: departs)
        let service = Service(id: l.trainUid + "-" + String(format: "%04d%02d%02d", d.year!, d.month!, d.day!),
                              operatorName: l.mode.map(titled) ?? l.toc.map { operators[$0] ?? $0 } ?? "Train",
                              stops: stops, isReplacementBus: l.mode == "BUS")
        return Leg(service: service, from: stops[a].station, to: stops[b].station)
    }

    private static func journey(_ j: APIJourney, on day: Date, feed: FeedStatus, routes: [String: String], _ make: inout Stations) -> Journey? {
        var legs: [Leg] = []
        for l in j.legs {
            guard let next = leg(l, on: day, live: feed.source == .live, &make),
                  next.departure >= (legs.last?.arrival ?? .distantPast) else { return nil }
            legs.append(next)
        }
        guard !legs.isEmpty else { return nil }
        var result = Journey(id: legs.map(\.id).joined(separator: "+"), legs: legs, fares: [])
        result.feed = feed
        result.fares = fares(j, result, routes: routes, &make)
        return result
    }

    // MARK: Fares

    private static let prices = 0...10_000_000

    /// "SUPER OFFPEAK S" becomes "Super Off-Peak Single".
    private static func name(_ description: String) -> String {
        var words = description.uppercased().split(separator: " ").map(String.init)
        if words.last == "S" || words.last == "SINGLE" { words.removeLast() }
        let named = words.map { ["OFFPEAK": "Off-Peak", "OFF-PEAK": "Off-Peak", "1ST": "1st"][$0] ?? $0.capitalized }
        return (named + ["Single"]).joined(separator: " ")
    }
    private static func route(_ description: String) -> String {
        let d = description.trimmingCharacters(in: CharacterSet(charactersIn: "+ "))
        return d == "ANY PERMITTED" ? "Any permitted route" : titled(d)
    }
    private static func permitted(_ band: String) -> String {
        switch band {
        case "advance": "Only the train you choose"
        case "anytime": "Any train on the day"
        case "offPeak": "Off-peak trains only"
        default: "Check your ticket"
        }
    }

    private static func fare(_ id: String, _ name: String, _ c: TravelClass, _ pence: Int, band: String, route: String) -> Fare {
        // The API has no refund or change terms, so none are stated.
        Fare(id: id, name: name, travelClass: c, adultPence: pence, permitted: permitted(band), route: route,
             refund: "Ask the train company about refunds", change: "Ask the train company about changes.")
    }

    private static func fares(_ j: APIJourney, _ journey: Journey, routes: [String: String], _ make: inout Stations) -> [Fare] {
        var result: [Fare] = []
        let options = (j.ticketOptions ?? []).compactMap(\.value)
            .filter { $0.validForDeparture && $0.kind == "single" && prices.contains($0.amountPence) }
            .sorted { $0.amountPence < $1.amountPence }
        // Bookings find fares by name, so names are unique. Cheapest first, so a repeat is the dearer one.
        for o in options {
            guard let c: TravelClass = o.travelClass == "first" ? .first : o.travelClass == "standard" ? .standard : nil else { continue }
            var n = name(o.description)
            if result.contains(where: { $0.name == n && $0.travelClass != c }) { n += " " + c.rawValue }
            if result.contains(where: { $0.name == n }) { continue }
            result.append(fare(journey.id + "-" + o.id, n, c, o.amountPence, band: o.band, route: routes[o.id] ?? "Check your ticket"))
        }
        if let split = splitFare(j.splitTicket?.value, journey, &make) {
            result.append(split)
            result.sort { $0.adultPence ?? 0 < $1.adultPence ?? 0 }
        }
        return result
    }

    private static func splitFare(_ split: Split?, _ journey: Journey, _ make: inout Stations) -> Fare? {
        guard let split, split.isSplit, let total = split.splitPence, split.legs.count > 1,
              split.legs.allSatisfy({ $0.restriction.valid && prices.contains($0.amountPence) }),
              split.legs.reduce(0, { $0 + $1.amountPence }) == total,
              split.legs.first?.from.crs == journey.from.code, split.legs.last?.to.crs == journey.to.code,
              zip(split.legs, split.legs.dropFirst()).allSatisfy({ $0.to.crs == $1.from.crs }),
              Set(split.legs.map(\.ticket.travelClass)).count == 1 else { return nil }
        // The split sheet says "same train" unless a boundary is the change, so a change inside a ticket rules the split out.
        let changes = Set(journey.legs.dropLast().map(\.to.code))
        guard changes.isSubset(of: split.legs.dropLast().map(\.to.crs)) else { return nil }
        let segments = split.legs.enumerated().map { i, p in
            SplitSegment(from: make(p.from.crs, p.from.name), to: make(p.to.crs, p.to.name), pence: p.amountPence,
                         boundary: i == split.legs.count - 1 ? nil : changes.contains(p.to.crs) ? .changeTrain : .stayOnTrain)
        }
        // The strictest ticket decides which trains can be used.
        let names = split.legs.map(\.ticket.description)
        let band = names.contains { $0.contains("ADVANCE") } ? "advance" : names.allSatisfy { $0.contains("ANYTIME") } ? "anytime" : "offPeak"
        let anyRoute = split.legs.allSatisfy { route($0.route.description) == "Any permitted route" }
        var f = fare(journey.id + "-SPL", "Split tickets", split.legs[0].ticket.travelClass == "first" ? .first : .standard, total,
                     band: band, route: anyRoute ? "Any permitted route" : "Check your ticket")
        f.split = segments
        return f
    }
}
