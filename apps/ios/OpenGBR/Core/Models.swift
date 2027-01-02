import Foundation

// Core is Foundation-only so its rules can be tested without a simulator.

struct Station: Codable, Hashable, Identifiable {
    var code: String
    var name: String
    /// Member station codes. Non-empty means this is a group such as "London (all stations)".
    var members: [String] = []
    var id: String { code }
    var isGroup: Bool { !members.isEmpty }
}

struct Stop: Codable, Hashable, Identifiable {
    var station: Station
    var arrival: Date?
    var departure: Date?
    var platform: String?
    var id: String { station.code }
    var time: Date? { departure ?? arrival }
}

/// A dated train. Times here are always the PLANNED ones. Estimates live in `LiveStatus`.
struct Service: Codable, Hashable, Identifiable {
    var id: String
    var operatorName: String
    var stops: [Stop]
    var isReplacementBus = false
    var origin: Station { stops[0].station }
    /// Destination shown on station boards, which may be beyond the passenger's own stop.
    var destination: Station { stops[stops.count - 1].station }
    func stop(_ code: String) -> Stop? { stops.first { $0.station.code == code } }
}

/// Live overlay for a service, kept apart from the plan so estimates never rewrite a ticket.
struct LiveStatus: Codable, Hashable {
    /// nil means unknown: show the scheduled time and say no estimate is available.
    var delayMinutes: Int? = 0
    var cancelled = false
    var platform: String?
    var previousPlatform: String?
    var platformConfirmed = true
}

enum ServiceState: Hashable {
    case onTime, late(Int), cancelled, unknown
    var label: String {
        switch self {
        case .onTime: "On time"
        case .late(let m): "\(m) min late"
        case .cancelled: "Cancelled"
        case .unknown: "No live estimate"
        }
    }
}

struct Leg: Codable, Hashable, Identifiable {
    var service: Service
    var from: Station
    var to: Station
    var id: String { service.id + from.code + to.code }
    var departure: Date { service.stop(from.code)?.departure ?? .distantPast }
    var arrival: Date { service.stop(to.code)?.arrival ?? .distantPast }
    /// Stops from boarding to alighting, inclusive.
    var callingPoints: [Stop] {
        guard let a = service.stops.firstIndex(where: { $0.station == from }),
              let b = service.stops.firstIndex(where: { $0.station == to }), a <= b else { return [] }
        return Array(service.stops[a...b])
    }
}

struct Journey: Codable, Hashable, Identifiable {
    var id: String
    var legs: [Leg]
    var fares: [Fare]
    var soldOut = false
    /// nil means the sample timetable. Optional so saved state still loads.
    var feed: FeedStatus?
    var from: Station { legs[0].from }
    var to: Station { legs[legs.count - 1].to }
    var departure: Date { legs[0].departure }
    var arrival: Date { legs[legs.count - 1].arrival }
    var changes: Int { legs.count - 1 }
    var minutes: Int { Int(arrival.timeIntervalSince(departure) / 60) }
    var changesText: String { changes == 0 ? "Direct" : changes == 1 ? "1 change" : "\(changes) changes" }
}

enum TravelClass: String, Codable, CaseIterable, Identifiable {
    case standard = "Standard", first = "First Class"
    var id: String { rawValue }
    /// Fare name with its class, without repeating a class the name already says.
    func label(_ fareName: String) -> String { fareName.contains(rawValue) ? fareName : "\(fareName) · \(rawValue)" }
}

/// What happens at the boundary between two split tickets.
enum SplitBoundary: String, Codable { case stayOnTrain, changeSeat, changeTrain }

struct SplitSegment: Codable, Hashable, Identifiable {
    var from: Station
    var to: Station
    var pence: Int
    /// What the passenger does at the END of this segment. nil on the last one.
    var boundary: SplitBoundary?
    var id: String { from.code + to.code }
}

struct Fare: Codable, Hashable, Identifiable {
    var id: String
    var name: String
    var travelClass: TravelClass
    /// Per adult, before discounts. nil means price unknown. Never show nil as free.
    var adultPence: Int?
    var permitted: String
    var route: String
    var refund: String
    var change: String
    var split: [SplitSegment] = []
}

enum TripType: String, Codable, CaseIterable, Identifiable {
    case single = "Single", returnTrip = "Return", openReturn = "Open return"
    var id: String { rawValue }
}

enum TimeMode: String, Codable, CaseIterable, Identifiable {
    case now = "Leave now", departAfter = "Depart after", arriveBy = "Arrive by"
    var id: String { rawValue }
}

enum Railcard: String, Codable, CaseIterable, Identifiable {
    case youth = "16–25 Railcard", twoTogether = "Two Together Railcard", senior = "Senior Railcard"
    case family = "Family & Friends Railcard", network = "Network Railcard", disabled = "Disabled Persons Railcard"
    var id: String { rawValue }
}

struct Traveller: Codable, Hashable, Identifiable {
    var id = UUID()
    var name: String
    var isChild = false
    var railcard: Railcard?
    var railcardExpiry: Date?
}

struct SearchDraft: Codable, Hashable {
    var tripType: TripType = .single
    var from: Station
    var to: Station
    var timeMode: TimeMode = .now
    var date: Date
    var returnDate: Date
    var party: [Traveller]

    var partySummary: String {
        let a = party.filter { !$0.isChild }.count, c = party.count - a
        var parts: [String] = []
        if a > 0 { parts.append(a == 1 ? "1 adult" : "\(a) adults") }
        if c > 0 { parts.append(c == 1 ? "1 child" : "\(c) children") }
        let cards = party.compactMap(\.railcard)
        let discount = cards.isEmpty ? "No Railcard" : cards.count == 1 ? cards[0].rawValue : "\(cards.count) Railcards"
        return parts.joined(separator: ", ") + " · " + discount
    }
}

struct SeatPreference: Codable, Hashable {
    var position = "No preference"   // "Window", "Aisle"
    var quiet = false
    var table = false
}

/// The booking being assembled. Separate from the search draft and from confirmed bookings.
struct Checkout: Codable, Hashable {
    var outbound: Journey
    var inbound: Journey?
    var tripType: TripType
    var party: [Traveller]
    var fare: Fare
    var inboundFare: Fare?
    var seats = SeatPreference()
    /// Seats picked on the outbound train, all in one coach. Empty means the train company chooses.
    var seatChoices: [SeatChoice] = []
    /// Whole-party total, with chosen seats. nil when any part is unknown.
    var totalPence: Int? { farePence.map { $0 + seatChoices.reduce(0) { $0 + $1.pence } } }
    var farePence: Int? {
        guard let out = Pricing.party(fare, party) else { return nil }
        switch tripType {
        case .single: return out
        case .openReturn: return out * 2
        case .returnTrip:
            guard let inboundFare, let back = Pricing.party(inboundFare, party) else { return nil }
            return out + back
        }
    }
}

enum Pricing {
    static func party(_ fare: Fare, _ party: [Traveller]) -> Int? {
        guard let adult = fare.adultPence else { return nil }
        return party.reduce(0) { $0 + price(adult, $1) }
    }
    /// Simplified sample discounts: child half price, any Railcard a third off.
    static func price(_ adult: Int, _ t: Traveller) -> Int {
        t.isChild ? adult / 2 : t.railcard != nil ? adult * 2 / 3 : adult
    }
}

enum Direction: String, Codable, Hashable { case outbound = "Outbound", inbound = "Return" }

enum TicketState: String, Codable, CaseIterable, Identifiable {
    case ready = "Ready", pending = "Pending", failedDownload = "Download failed", collection = "Collect at station"
    case expired = "Expired", replaced = "Replaced", refunded = "Refunded"
    var id: String { rawValue }
}

struct Booking: Codable, Hashable, Identifiable {
    var id: String { reference }
    var reference: String
    var outbound: Journey
    var inbound: Journey?
    var tripType: TripType
    var party: [Traveller]
    var fareName: String
    var travelClass: TravelClass
    var totalPence: Int
    var coach: String
    var seat: String
    var ticketState: TicketState = .ready
    var bookedAt: Date
    /// Set when the return was bought on a different fare. Optional so older saved bookings still load.
    var inboundFareName: String?

    func fareName(_ d: Direction) -> String { d == .inbound ? inboundFareName ?? fareName : fareName }
    func fare(_ d: Direction) -> Fare? { journey(d)?.fares.first { $0.name == fareName(d) } }
    func journey(_ d: Direction) -> Journey? { d == .outbound ? outbound : inbound }
    var directions: [Direction] { inbound == nil ? [.outbound] : [.outbound, .inbound] }
    var tickets: [TicketRef] {
        directions.flatMap { d in party.map { TicketRef(booking: reference, traveller: $0.id, direction: d) } }
    }
}

/// Points at one passenger's ticket for one direction. Tickets are derived, never stored separately.
struct TicketRef: Codable, Hashable, Identifiable {
    var booking: String
    var traveller: UUID
    var direction: Direction
    var id: String { booking + traveller.uuidString + direction.rawValue }
}

struct SavedRoute: Codable, Hashable, Identifiable {
    var id = UUID()
    var name: String?
    var from: Station
    var to: Station
    /// A favourite, offered on Home.
    var pinned = false
}

struct RecentSearch: Codable, Hashable, Identifiable {
    var id = UUID()
    var from: Station
    var to: Station
    var party: [Traveller]
}

enum AlertKind: String, Codable, CaseIterable, Identifiable {
    case platformPublished = "Platform published", platformChanged = "Platform changed", delay = "Delay"
    case cancellation = "Cancellation", connectionRisk = "Connection risk", arrivalReminder = "Arrival reminder"
    var id: String { rawValue }
}

struct AppAlert: Codable, Hashable, Identifiable {
    var id = UUID()
    var kind: AlertKind
    var title: String
    var impact: String
    var old: String?
    var new: String?
    var station: Station
    var serviceID: String
    var time: Date
    var read = false
}

struct Preferences: Codable, Hashable {
    var seats = SeatPreference()
    var travelClass: TravelClass = .standard
    var maxWalkMinutes = 10
    var stepFree = false
    var transferBuffer = 10
    var alertKinds: Set<AlertKind> = Set(AlertKind.allCases)
    var quietHours = false
    var quietFrom = 22
    var quietTo = 7
    var permissionDeniedPreview = false
    var largerText = false
    var highContrast = false
    var reduceMotion = false
    var theme = "System"      // "System", "Light", "Dark"
    var language = "English"  // Welsh is listed but disabled until translation is validated.
}

enum Identity: String, Codable { case guest, sample }

/// How the current trip should be presented on Home, Trips and T01.
enum TripPhase: Hashable { case planned, onBoard, disrupted, finished }
