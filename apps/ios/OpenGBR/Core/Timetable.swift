import Foundation

/// Sample trains for the few hours after `start`. The same pattern repeats whatever the hour, so times always look current.
final class Timetable {
    static let avanti = "Avanti West Coast", lnr = "London Northwestern Railway"
    let start: Date
    /// Hours between the written pattern, which begins at 08:46, and `start`.
    private let shift: Int
    private let day: Date
    private let tag: String

    init(start: Date) {
        self.start = start
        day = Demo.calendar.startOfDay(for: start)
        let c = Demo.calendar.dateComponents([.year, .month, .day, .hour], from: start)
        shift = c.hour! - 8
        tag = String(format: "%04d%02d%02d%02d", c.year!, c.month!, c.day!, c.hour!)
    }

    /// Always quarter to the hour. Moves on once the four regular trains of the hour have gone, and to the morning late at night.
    static func start(for now: Date) -> Date {
        let day = Demo.calendar.startOfDay(for: now), m = Int(now.timeIntervalSince(day) / 60)
        if m >= 22 * 60 + 37 { return Demo.calendar.date(byAdding: .day, value: 1, to: day)!.addingTimeInterval((5 * 60 + 46) * 60) }
        return day.addingTimeInterval(Double(min(max((m - 37) / 60, 5), 20) * 60 + 46) * 60)
    }

    /// Unique per timetable, so yesterday's 09:16 never shares live status with today's.
    func id(_ kind: String, _ slot: String) -> String { kind + slot + "-" + tag }
    private func at(_ h: Int, _ m: Int) -> Date { day.addingTimeInterval(Double((h + shift) * 60 + m) * 60) }

    private func svc(_ slot: String, _ op: String, _ calls: [(Station, Int, Int)], platform: String? = nil) -> Service {
        // Any steady number the smaller stations also have will do for the later stops.
        let later = String(1 + slot.unicodeScalars.reduce(0) { $0 + Int($1.value) } % 4)
        return Service(id: id("OG", slot), operatorName: op, stops: calls.enumerated().map { i, c in
            let t = at(c.1, c.2)
            return Stop(station: c.0, arrival: i == 0 ? nil : t, departure: i == calls.count - 1 ? nil : t, platform: i == 0 ? platform : later)
        })
    }

    // MARK: Euston and Birmingham

    lazy var mainJourney: Journey = Demo.direct(id("J", "0916"), svc("0916", Self.avanti, [(Demo.eus, 9, 16), (Demo.cov, 10, 10), (Demo.bhi, 10, 24), (Demo.bhm, 10, 38)], platform: "8"),
                                                Demo.eus, Demo.bhm, fares("0916", 2450, 6100, 5800))

    lazy var outbound: [Journey] = {
        let eus = Demo.eus, bhm = Demo.bhm, cov = Demo.cov, bhi = Demo.bhi, mkc = Demo.mkc, rug = Demo.rug
        func direct(_ slot: String, _ calls: [(Station, Int, Int)], platform: String? = nil, _ f: [Fare], soldOut: Bool = false) -> Journey {
            Demo.direct(id("J", slot), svc(slot, Self.avanti, calls, platform: platform), eus, bhm, f, soldOut: soldOut)
        }
        return [
            direct("0856", [(eus, 8, 56), (mkc, 9, 27), (cov, 9, 56), (bhi, 10, 7), (bhm, 10, 20)], platform: "5", fares("0856", 3900, 6100, 7200)),
            mainJourney,
            Journey(id: id("J", "0923"), legs: [
                Leg(service: svc("0923", Self.lnr, [(eus, 9, 23), (Demo.wfj, 9, 39), (mkc, 10, 2), (rug, 10, 31)], platform: "9"), from: eus, to: rug),
                Leg(service: svc("1041", Self.lnr, [(rug, 10, 41), (cov, 10, 53), (bhi, 11, 5), (bhm, 11, 21)], platform: "2"), from: rug, to: bhm),
            ], fares: fares("0923", 1650, 3800, 3400)),
            direct("0936", [(eus, 9, 36), (cov, 10, 33), (bhi, 10, 44), (bhm, 10, 57), (Demo.wvh, 11, 19)], platform: "11", fares("0936", 3100, 6100, 6400, split: 2680)),
            direct("1016", [(eus, 10, 16), (cov, 11, 13), (bhi, 11, 24), (bhm, 11, 37)], fares("1016", 2800, 6100, 5900), soldOut: true),
            direct("1036", [(eus, 10, 36), (cov, 11, 33), (bhm, 11, 58)], fares("1036", nil, nil, nil)),
            direct("1116", [(eus, 11, 16), (cov, 12, 13), (bhm, 12, 37)], fares("1116", 2250, 6100, 5200)),
            direct("1136", [(eus, 11, 36), (cov, 12, 33), (bhi, 12, 44), (bhm, 12, 57)], fares("1136", 2650, 6100, 5600)),
            direct("1156", [(eus, 11, 56), (mkc, 12, 27), (cov, 12, 56), (bhm, 13, 20)], fares("1156", 2950, 6100, 6000)),
            direct("1216", [(eus, 12, 16), (cov, 13, 13), (bhi, 13, 24), (bhm, 13, 37)], fares("1216", 2450, 6100, 5400)),
        ]
    }()

    /// Hourly from ten to ten.
    lazy var inbound: [Journey] = [2950, 2450, 2650, 1950, 3100, 2250].enumerated().map { i, advance in
        let h = 9 + i, slot = String(format: "R%02d50", h)
        let s = svc(slot, Self.avanti, [(Demo.bhm, h, 50), (Demo.bhi, h + 1, 0), (Demo.cov, h + 1, 11), (Demo.eus, h + 2, 14)], platform: "4")
        return Demo.direct(id("J", slot), s, Demo.bhm, Demo.eus, fares(slot, advance, 6100, advance + 3150))
    }

    /// Advance prices move a little from day to day.
    private func fares(_ slot: String, _ advance: Int?, _ anytime: Int?, _ first: Int?, split: Int? = nil) -> [Fare] {
        let change = [250, 0, -300, 400, 150, -450, 600][Demo.calendar.ordinality(of: .day, in: .year, for: start)! % 7]
        return Demo.fares(id("", slot), advance: advance.map { $0 + change }, anytime: anytime, first: first.map { $0 + change }, split: split.map { $0 + change })
    }

    // MARK: Station boards

    private lazy var others: [Service] = {
        let eus = Demo.eus, bhm = Demo.bhm, cov = Demo.cov, man = Demo.man, mkc = Demo.mkc, rug = Demo.rug, cre = Demo.cre, ltv = Demo.ltv
        return [
            svc("0946", Self.lnr, [(eus, 9, 46), (mkc, 10, 20), (rug, 10, 44), (ltv, 11, 14), (cre, 11, 52)], platform: "10"),
            svc("1046", Self.lnr, [(eus, 10, 46), (mkc, 11, 20), (rug, 11, 44), (ltv, 12, 14), (cre, 12, 52)], platform: "10"),
            svc("0920", Self.avanti, [(eus, 9, 20), (mkc, 9, 50), (man, 11, 28)], platform: "6"),
            svc("0930", Self.avanti, [(eus, 9, 30), (cre, 11, 5), (Demo.glc, 14, 1)], platform: "1"),
            svc("0907", Self.avanti, [(eus, 9, 7), (cre, 10, 40), (Demo.liv, 11, 19)], platform: "3"),
            svc("0705", Self.avanti, [(man, 6, 55), (cre, 7, 28), (eus, 9, 5)], platform: "12"),
            svc("0750", Self.avanti, [(bhm, 7, 50), (cov, 8, 11), (eus, 9, 12)], platform: "7"),
            svc("0935", Self.avanti, [(man, 9, 35), (cre, 10, 8), (eus, 11, 43)], platform: "5"),
            svc("0955", Self.avanti, [(man, 9, 55), (mkc, 11, 31), (eus, 12, 3)], platform: "6"),
        ]
    }()

    /// Departures and arrivals for the other London stations.
    private lazy var london: [Service] = {
        let boards: [(from: String, op: String, to: [(code: String, minutes: Int)])] = [
            ("KGX", "LNER", [("YRK", 118), ("LDS", 135), ("NCL", 171), ("EDB", 262)]),
            ("STP", "East Midlands Railway", [("NOT", 101), ("SHF", 122)]),
            ("PAD", "Great Western Railway", [("RDG", 25), ("BRI", 98), ("OXF", 57), ("CDF", 114)]),
            ("VIC", "Southern", [("BTN", 60)]),
            ("WAT", "South Western Railway", [("SOU", 80), ("EXD", 205)]),
            ("MYB", "Chiltern Railways", [("BMO", 104), ("BSW", 112)]),
            ("LST", "Greater Anglia", [("CBG", 72), ("NRW", 110)]),
            ("CHX", "Southeastern", [("ASF", 78)]),
            ("LBG", "Thameslink", [("BTN", 65), ("CBG", 74)]),
        ]
        return boards.enumerated().flatMap { b, board in
            (0..<20).map { k in
                let home = Demo.station(board.from)!, to = board.to[k / 2 % board.to.count], away = Demo.station(to.code)!
                let m = 50 + b + k / 2 * 21, slot = "\(board.from)\(k)", platform = String(1 + (k * 3 + b) % 9)
                return k % 2 == 0 ? svc(slot, board.op, [(home, 8, m), (away, 8, m + to.minutes)], platform: platform)
                    : svc(slot, board.op, [(away, 8, m + 7 - to.minutes), (home, 8, m + 7)], platform: platform)
            }
        }
    }()

    lazy var services: [Service] = (outbound + inbound).flatMap(\.legs).map(\.service) + others + london

    /// Starting live overlay. A service not listed here has no estimate yet.
    lazy var live: [String: LiveStatus] = {
        var l: [String: LiveStatus] = [:]
        for s in services { l[s.id] = LiveStatus(platform: s.stops[0].platform, platformConfirmed: s.stops[0].platform != nil) }
        for (i, s) in london.enumerated() where i % 7 == 3 { l[s.id]?.delayMinutes = 4 + i % 5 }
        l[id("OG", "0936")]?.delayMinutes = 6
        l[id("OG", "1036")]?.delayMinutes = nil
        l[id("OG", "0930")]?.delayMinutes = 12
        l[id("OG", "0705")]?.delayMinutes = 4
        l[id("OG", "0907")] = LiveStatus(cancelled: true, platform: nil)
        return l
    }()
}
