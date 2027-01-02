import Foundation

/// Every time, price and status here is fictional.
enum Demo {
    static let calendar: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        c.locale = Locale(identifier: "en_GB")
        return c
    }()
    /// The trains on sale now. Rolled forward by `AppStore.tick`, so there is always something to book.
    static var table = Timetable(start: Timetable.start(for: Date())) { didSet { previous = oldValue } }
    /// Kept so a screen opened just before the timetable rolled can still find its train.
    static private(set) var previous: Timetable?

    /// A UK time on the timetable's day, optionally offset by days.
    static func at(_ h: Int, _ m: Int, day: Int = 0) -> Date {
        let d = calendar.date(byAdding: .day, value: day, to: calendar.startOfDay(for: table.start))!
        return d.addingTimeInterval(Double(h * 60 + m) * 60)
    }
    static var entry: Date { table.start }
    static let bookingReference = "BHM4K7Q"
    static let passExpiry = Date(timeIntervalSince1970: 1_799_257_786) // 2027-01-06T17:49:46Z

    static var mainJourney: Journey { table.mainJourney }
    static var journeyID: String { mainJourney.id }
    static var serviceID: String { mainJourney.legs[0].service.id }
    /// The journey that changes at Rugby.
    static var connection: Journey { journey("0923")! }
    static var services: [Service] { table.services }
    static var live: [String: LiveStatus] { table.live }
    static var outbound: [Journey] { table.outbound }
    static var inbound: [Journey] { table.inbound }
    static var journeys: [Journey] { table.outbound + table.inbound }
    /// Finds a journey by its timetable slot, such as "0936" or "R1050".
    static func journey(_ slot: String) -> Journey? { journeys.first { $0.id == table.id("J", slot) } }

    static let eus = Station(code: "EUS", name: "London Euston")
    static let bhm = Station(code: "BHM", name: "Birmingham New Street")
    static let cov = Station(code: "COV", name: "Coventry")
    static let bhi = Station(code: "BHI", name: "Birmingham International")
    static let ltv = Station(code: "LTV", name: "Lichfield Trent Valley")
    static let man = Station(code: "MAN", name: "Manchester Piccadilly")
    static let mkc = Station(code: "MKC", name: "Milton Keynes Central")
    static let rug = Station(code: "RUG", name: "Rugby")
    static let wfj = Station(code: "WFJ", name: "Watford Junction")
    static let cre = Station(code: "CRE", name: "Crewe")
    static let wvh = Station(code: "WVH", name: "Wolverhampton")
    static let liv = Station(code: "LIV", name: "Liverpool Lime Street")
    static let glc = Station(code: "GLC", name: "Glasgow Central")

    static let stations: [Station] = [
        Station(code: "LON", name: "London (all stations)", members: ["EUS", "KGX", "PAD", "STP", "VIC", "WAT", "MYB", "LST", "CHX", "LBG"]),
        Station(code: "BIR", name: "Birmingham (all stations)", members: ["BHM", "BMO", "BSW"]),
        Station(code: "MNC", name: "Manchester (all stations)", members: ["MAN", "MCO", "MCV"]),
        eus, bhm, cov, bhi, ltv, man, mkc, rug, wfj, cre, wvh, liv, glc,
        Station(code: "BMO", name: "Birmingham Moor Street"), Station(code: "BSW", name: "Birmingham Snow Hill"),
        Station(code: "MCO", name: "Manchester Oxford Road"), Station(code: "MCV", name: "Manchester Victoria"),
        Station(code: "KGX", name: "London Kings Cross"), Station(code: "PAD", name: "London Paddington"),
        Station(code: "STP", name: "London St Pancras International"), Station(code: "VIC", name: "London Victoria"),
        Station(code: "WAT", name: "London Waterloo"), Station(code: "MYB", name: "London Marylebone"),
        Station(code: "LST", name: "London Liverpool Street"), Station(code: "CHX", name: "London Charing Cross"),
        Station(code: "LBG", name: "London Bridge"), Station(code: "ASF", name: "Ashford International"),
        Station(code: "LDS", name: "Leeds"), Station(code: "YRK", name: "York"),
        Station(code: "NCL", name: "Newcastle"), Station(code: "EDB", name: "Edinburgh"), Station(code: "GLQ", name: "Glasgow Queen Street"),
        Station(code: "CDF", name: "Cardiff Central"), Station(code: "SWA", name: "Swansea"), Station(code: "BRI", name: "Bristol Temple Meads"),
        Station(code: "BTH", name: "Bath Spa"), Station(code: "RDG", name: "Reading"), Station(code: "OXF", name: "Oxford"),
        Station(code: "CBG", name: "Cambridge"), Station(code: "BTN", name: "Brighton"), Station(code: "SOU", name: "Southampton Central"),
        Station(code: "EXD", name: "Exeter St Davids"), Station(code: "PLY", name: "Plymouth"), Station(code: "NOT", name: "Nottingham"),
        Station(code: "SHF", name: "Sheffield"), Station(code: "NRW", name: "Norwich"), Station(code: "LFD", name: "Lichfield City"),
        Station(code: "LLF", name: "Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch"),
    ]
    static func station(_ code: String) -> Station? { stations.first { $0.code == code } }

    /// Stations around central London with their distance in miles, nearest first. The app never asks for a location.
    static let nearby: [(station: Station, miles: Double)] = [
        ("EUS", 0.2), ("STP", 0.6), ("KGX", 0.7), ("MYB", 1.4), ("CHX", 1.7), ("PAD", 2.0), ("WAT", 2.1), ("LST", 2.4), ("VIC", 2.5), ("LBG", 2.9),
    ].map { (station($0.0)!, $0.1) }

    // MARK: Fares and journeys

    static func fare(_ id: String, _ name: String, _ c: TravelClass, _ p: Int?, permitted: String, refund: String, change: String, split: [SplitSegment] = []) -> Fare {
        Fare(id: id, name: name, travelClass: c, adultPence: p, permitted: permitted, route: "Any permitted route", refund: refund, change: change, split: split)
    }
    static func fares(_ tag: String, advance: Int?, anytime: Int?, first: Int?, split: Int? = nil) -> [Fare] {
        var f = [
            fare(tag + "-ADV", "Advance Single", .standard, advance, permitted: "Only the train you choose", refund: "Not refundable", change: "Changes allowed before departure. Fare difference applies."),
            fare(tag + "-ANY", "Anytime Single", .standard, anytime, permitted: "Any train on the day", refund: "Refundable before travel, less a fee", change: "No need to change. Take any train that day."),
            fare(tag + "-1ST", "Advance First Class", .first, first, permitted: "Only the train you choose", refund: "Not refundable", change: "Changes allowed before departure. Fare difference applies."),
        ]
        if let split {
            let a = split * 2 / 3
            f.insert(fare(tag + "-SPL", "Split tickets", .standard, split, permitted: "Only the train you choose", refund: "Not refundable", change: "Each ticket changes separately.",
                          split: [SplitSegment(from: eus, to: cov, pence: a, boundary: .changeSeat), SplitSegment(from: cov, to: bhm, pence: split - a)]), at: 1)
        }
        return f
    }
    static func direct(_ id: String, _ s: Service, _ a: Station, _ b: Station, _ f: [Fare], soldOut: Bool = false) -> Journey {
        Journey(id: id, legs: [Leg(service: s, from: a, to: b)], fares: f, soldOut: soldOut)
    }

    // MARK: Starting state

    private static func date(_ y: Int, _ m: Int, _ d: Int) -> Date { calendar.date(from: DateComponents(year: y, month: m, day: d, hour: 12))! }
    static let you = Traveller(id: UUID(uuidString: "00000000-0000-0000-0000-000000000001")!, name: "Alex B", railcard: .youth, railcardExpiry: date(2027, 9, 14))
    static let companion = Traveller(id: UUID(uuidString: "00000000-0000-0000-0000-000000000002")!, name: "Sam Taylor", railcard: .youth, railcardExpiry: date(2027, 7, 19))
    static let child = Traveller(id: UUID(uuidString: "00000000-0000-0000-0000-000000000003")!, name: "Alex Taylor", isChild: true)

    static var draft: SearchDraft {
        SearchDraft(from: eus, to: bhm, date: entry, returnDate: entry.addingTimeInterval(8 * 3600), party: [you])
    }
    static let savedRoutes = [
        SavedRoute(from: eus, to: bhm, pinned: true),
        SavedRoute(from: bhm, to: eus, pinned: true),
        SavedRoute(from: eus, to: ltv),
    ]
    static let recents = [
        RecentSearch(from: eus, to: bhm, party: [you]),
        RecentSearch(from: bhm, to: eus, party: [you]),
    ]

    /// Finished London to Birmingham trips, newest first.
    static var pastBookings: [Booking] {
        let trips: [(ref: String, daysAgo: Int, h: Int, m: Int, fare: String, pence: Int, coach: String, seat: String)] = [
            ("BHM7R2D", 6, 8, 16, "Advance Single", 2450, "C", "31"),
            ("OGK4T9M", 14, 9, 36, "Advance Single", 3100, "B", "41"),
            ("OGW83HC", 27, 17, 16, "Anytime Single", 6100, "E", "12"),
            ("OGP5N6X", 41, 7, 36, "Advance Single", 2850, "D", "8"),
            ("OGJ2V7B", 62, 10, 16, "Advance First Class", 5800, "K", "17"),
            ("OGD9Q3L", 90, 18, 36, "Advance Single", 1950, "C", "55"),
            ("OGT6F8R", 118, 12, 16, "Advance Single", 2250, "F", "26"),
            ("OGA1Y5S", 160, 6, 56, "Anytime Single", 6100, "B", "3"),
        ]
        return trips.map { t in
            func time(_ minutes: Int) -> Date { at(t.h, t.m + minutes, day: -t.daysAgo) }
            let s = Service(id: "OG" + t.ref, operatorName: Timetable.avanti, stops: [
                Stop(station: eus, departure: time(0), platform: "8"),
                Stop(station: cov, arrival: time(57), departure: time(57)),
                Stop(station: bhm, arrival: time(82)),
            ])
            let first = t.fare == "Advance First Class"
            let j = direct("J" + t.ref, s, eus, bhm, fares(t.ref, advance: t.fare == "Advance Single" ? t.pence : 3100, anytime: 6100, first: 5800))
            return Booking(reference: t.ref, outbound: j, tripType: .single, party: [you], fareName: t.fare, travelClass: first ? .first : .standard,
                           totalPence: Pricing.price(t.pence, you), coach: t.coach, seat: t.seat, ticketState: .expired, bookedAt: at(18, 5, day: -t.daysAgo - 5))
        }
    }
    /// Two adults and a child, return, tomorrow. Shows several tickets on one booking.
    static var groupBooking: Booking {
        func train(_ id: String, _ calls: [(Station, Int, Int)]) -> Service {
            Service(id: id, operatorName: Timetable.avanti, stops: calls.enumerated().map { i, c in
                let t = at(c.1, c.2, day: 1)
                return Stop(station: c.0, arrival: i == 0 ? nil : t, departure: i == calls.count - 1 ? nil : t)
            })
        }
        let out = direct("JG1", train("OGG1", [(eus, 10, 16), (cov, 11, 13), (bhm, 11, 37)]), eus, bhm, fares("G1", advance: 2450, anytime: 6100, first: 5800))
        let back = direct("JG2", train("OGG2", [(bhm, 17, 50), (cov, 18, 11), (eus, 19, 15)]), bhm, eus, fares("G2", advance: 2450, anytime: 6100, first: 5700))
        let party = [you, companion, child]
        return Booking(reference: "OGF3M8N", outbound: out, inbound: back, tripType: .returnTrip, party: party, fareName: "Advance Single", travelClass: .standard,
                       totalPence: Pricing.party(out.fares[0], party)! + Pricing.party(back.fares[0], party)!, coach: "D", seat: "11, 12, 14", bookedAt: entry)
    }
}

/// Shared text formatting. Always UK time, 24-hour clock.
enum Fmt {
    private static func f(_ p: String) -> DateFormatter {
        let d = DateFormatter()
        d.locale = Locale(identifier: "en_GB"); d.timeZone = Demo.calendar.timeZone; d.calendar = Demo.calendar; d.dateFormat = p
        return d
    }
    private static let t = f("HH:mm"), d = f("d MMM"), l = f("EEEE d MMMM yyyy"), w = f("EEE d MMM")
    static func time(_ x: Date) -> String { t.string(from: x) }
    static func shortDate(_ x: Date) -> String { d.string(from: x) }
    static func weekday(_ x: Date) -> String { w.string(from: x) }
    static func longDate(_ x: Date) -> String { l.string(from: x) }
    /// "Today, 31 Dec", "Tomorrow, 1 Jan" or "Mon 4 Jan", relative to the app clock.
    static func day(_ x: Date, now: Date) -> String {
        let c = Demo.calendar
        let n = c.dateComponents([.day], from: c.startOfDay(for: now), to: c.startOfDay(for: x)).day
        return n == 0 ? "Today, " + shortDate(x) : n == 1 ? "Tomorrow, " + shortDate(x) : weekday(x)
    }
    static func money(_ pence: Int?) -> String {
        guard let pence else { return "Price unavailable" }
        return "£" + (pence / 100).formatted(.number.locale(Locale(identifier: "en_GB"))) + String(format: ".%02d", pence % 100)
    }
    static func duration(_ m: Int) -> String { m < 60 ? "\(m) min" : m % 60 == 0 ? "\(m / 60) h" : "\(m / 60) h \(m % 60) min" }
}
