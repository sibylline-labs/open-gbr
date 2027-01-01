import XCTest
@testable import OpenGBR

final class RailAPITests: XCTestCase {
    private static func time(_ t: String, _ day: Int = 0) -> String { #"{"time":"\#(t)","dayOffset":\#(day)}"# }
    private static func call(_ crs: String, _ name: String, _ arrival: String?, _ departure: String?, day: Int = 0) -> String {
        #"{"crs":"\#(crs)","name":"\#(name)","arrival":\#(arrival.map { time($0, day) } ?? "null"),"departure":\#(departure.map { time($0, day) } ?? "null"),"platform":"4"}"#
    }
    private static func leg(_ uid: String, _ calls: [String], from: String = "PAD", to: String = "CDF") -> String {
        #"{"trainUid":"\#(uid)","toc":"GW","from":{"crs":"\#(from)","name":"x"},"to":{"crs":"\#(to)","name":"x"},"calls":[\#(calls.joined(separator: ","))]}"#
    }
    private static func option(_ code: String, _ description: String, _ band: String, _ pence: Int, class c: String = "standard", valid: Bool = true) -> String {
        #"{"id":"\#(code)-00000","description":"\#(description)","band":"\#(band)","travelClass":"\#(c)","kind":"single","validForDeparture":\#(valid),"amountPence":\#(pence)}"#
    }
    private static func part(_ from: String, _ to: String, _ pence: Int) -> String {
        #"{"from":{"crs":"\#(from)","name":"\#(from)"},"to":{"crs":"\#(to)","name":"\#(to)"},"amountPence":\#(pence),"ticket":{"code":"SDS","description":"ANYTIME DAY S","travelClass":"standard"},"route":{"code":"00000","description":"ANY PERMITTED"},"restriction":{"valid":true}}"#
    }
    private static func reply(_ source: String, _ journeys: [String]) -> Data {
        Data(#"{"dataSource":"\#(source)","journeys":[\#(journeys.joined(separator: ","))],"fares":[{"ticket":{"code":"SDS","description":"ANYTIME DAY S","travelClass":"standard"},"route":{"code":"00000","description":"ANY PERMITTED"}}],"data":{}}"#.utf8)
    }
    private static var padCalls: [String] {
        [call("PAD", "LONDON PADDINGTON", nil, "08:18"), call("SWI", "SWINDON", "09:07", "09:10"), call("CDF", "CARDIFF CENTRAL", "10:12", nil)]
    }
    private static var padJourney: String {
        let options = [option("SSS", "SUPER OFFPEAK S", "offPeak", 6020, valid: false), option("SDS", "ANYTIME DAY S", "anytime", 14950),
                       option("XXX", "ANYTIME DAY S", "anytime", 15000), option("FDS", "ANYTIME DAY S", "anytime", 20930, class: "first"),
                       option("NEG", "ADVANCE SINGLE", "advance", -1)]
        return #"{"legs":[\#(leg("S00001", padCalls))],"ticketOptions":[\#(options.joined(separator: ","))],"splitTicket":{"isSplit":true,"splitPence":12910,"legs":[\#(part("PAD", "SWI", 8790)),\#(part("SWI", "CDF", 4120))]}}"#
    }
    private let day = Demo.calendar.date(from: DateComponents(year: 2027, month: 1, day: 12, hour: 8))!
    private func decode(_ source: String, _ journeys: [String]) throws -> [Journey] {
        try RailAPI.journeys(from: Self.reply(source, journeys), on: day, fetchedAt: day).journeys
    }

    func testDecodesAJourney() throws {
        let j = try XCTUnwrap(decode("exact-corridor-timetable", [Self.padJourney]).first)
        XCTAssertEqual([Fmt.time(j.departure), Fmt.time(j.arrival), j.from.name, j.to.name], ["08:18", "10:12", "London Paddington", "Cardiff Central"])
        XCTAssertEqual(j.legs[0].service.id, "S00001-20270112"); XCTAssertEqual(j.legs[0].service.operatorName, "Great Western Railway")
        XCTAssertEqual(j.legs[0].callingPoints.map(\.station.name), ["London Paddington", "Swindon", "Cardiff Central"])
        XCTAssertEqual(j.fares.map(\.name), ["Split tickets", "Anytime Day Single", "Anytime Day Single First Class"])
        XCTAssertEqual(j.fares.map(\.adultPence), [12910, 14950, 20930])
        XCTAssertEqual(j.fares[1].route, "Any permitted route"); XCTAssertEqual(j.fares[1].permitted, "Any train on the day")
        XCTAssertEqual(j.fares[0].split.map(\.pence), [8790, 4120]); XCTAssertEqual(j.fares[0].split.map(\.boundary), [.stayOnTrain, nil])
        XCTAssertTrue(j.legs[0].service.stops.allSatisfy { $0.platform == nil })
        XCTAssertEqual(j.feed?.label(at: day), "Simulated · Published timetable, no live running")
        XCTAssertFalse(AppStore.isSpecimenItinerary(j, tripType: .single, party: [Demo.you]))
        XCTAssertEqual(try JSONDecoder().decode(Journey.self, from: JSONEncoder().encode(j)), j)
    }
    func testStationSearchLeavesCitiesOut() throws {
        let data = Data(#"{"stations":[{"kind":"group","crs":"GRP:LONDON","name":"London (Any)"},{"crs":"PAD","name":"London Paddington"}]}"#.utf8)
        XCTAssertEqual(try RailAPI.stations(from: data).map(\.code), ["PAD"])
    }
    func testSplitNeedsEveryChangeAtATicketBoundary() throws {
        func changing(at crs: String) throws -> Journey {
            let first = Self.leg("A", [Self.call("PAD", "P", nil, "08:00"), Self.call(crs, crs, "09:00", nil)], to: crs)
            let second = Self.leg("B", [Self.call(crs, crs, nil, "09:10"), Self.call("CDF", "C", "10:00", nil)], from: crs)
            let json = Self.padJourney.replacingOccurrences(of: Self.leg("S00001", Self.padCalls), with: first + "," + second)
            return try XCTUnwrap(decode("national-network-model", [json]).first)
        }
        XCTAssertEqual(try changing(at: "SWI").fares[0].split.map(\.boundary), [.changeTrain, nil])
        XCTAssertTrue(try changing(at: "RDG").fares.allSatisfy { $0.split.isEmpty })
    }
    func testArrivalNextDay() throws {
        let calls = [Self.call("PAD", "Paddington", nil, "23:38"), Self.call("CDF", "Cardiff", "02:05", nil, day: 1)]
        let j = try XCTUnwrap(decode("national-network-model", [#"{"legs":[\#(Self.leg("M1", calls))]}"#]).first)
        XCTAssertEqual(j.minutes, 147); XCTAssertFalse(Demo.calendar.isDate(j.departure, inSameDayAs: j.arrival))
    }
    func testBadJourneysAreDropped() throws {
        let pad = Self.call("PAD", "P", nil, "08:00"), cdf = Self.call("CDF", "C", "10:00", nil)
        let bad = [[pad], [pad, pad, cdf], [Self.call("PAD", "P", nil, nil), cdf], [pad, Self.call("CDF", "C", nil, nil)],
                   [pad, Self.call("CDF", "C", "25:00", nil)], [pad, Self.call("CDF", "C", "07:00", nil)]]
            .map { #"{"legs":[\#(Self.leg("M1", $0))]}"# } + [#"{"legs":[]}"#, #"{"legs":7}"#, "null"]
        XCTAssertEqual(try decode("national-network-model", bad + [Self.padJourney]).count, 1)
    }
    func testOnlyALiveSourceIsLive() throws {
        for source in ["national-network-model", "something-new"] {
            let j = try XCTUnwrap(decode(source, [Self.padJourney]).first)
            XCTAssertEqual(j.feed?.label(at: day), "Simulated · Estimated times and fares")
            XCTAssertTrue(j.legs[0].service.stops.allSatisfy { $0.platform == nil })
        }
        let live = try XCTUnwrap(decode("rdm-live-snapshot", [Self.padJourney]).first)
        XCTAssertEqual(live.feed?.label(at: day), "Live"); XCTAssertEqual(live.legs[0].service.stops[0].platform, "4")
        XCTAssertEqual(live.feed?.label(at: day.addingTimeInterval(16 * 60)), "Stale · Last update 08:00")
        XCTAssertEqual(FeedStatus.sample.label(at: day), "Simulated · Sample trains and fares")
        XCTAssertEqual(FeedStatus(source: FeedStatus.source("published-timetable-modelled-fares")).label(at: day), "Simulated · Published timetable, estimated fares")
        XCTAssertEqual(FeedStatus(source: .model, fetchedAt: day).label(at: day.addingTimeInterval(16 * 60)), "Stale · Simulated · Estimated times and fares")
    }

    // MARK: Store
    private func draft(_ from: Station, _ to: Station) -> SearchDraft {
        SearchDraft(from: from, to: to, timeMode: .departAfter, date: day, returnDate: day, party: [Demo.you])
    }
    private func store(_ fetch: @escaping (URL) async throws -> Data) -> AppStore {
        let s = AppStore(defaults: nil, api: RailAPI(base: URL(string: "http://test")!, fetch: fetch))
        s.state.now = day
        return s
    }
    @MainActor func testStoreLoads() async {
        var urls: [URL] = []
        let s = store { urls.append($0); return Self.reply("exact-corridor-timetable", [Self.padJourney]) }
        let d = draft(Demo.station("PAD")!, Demo.station("CDF")!)
        if case .loading = s.search(d) {} else { XCTFail() }
        await s.load(d); await s.load(d)
        if case .journeys(let found) = s.search(d) { XCTAssertEqual(found.count, 1) } else { XCTFail() }
        XCTAssertEqual(urls.map(\.absoluteString), ["http://test/v1/journeys/search?from=PAD&to=CDF&date=2027-01-12&departAfter=08:00&limit=20"])
        let key = s.query(d); s.state.now = day.addingTimeInterval(-3600); XCTAssertEqual(s.query(d), key)
    }
    @MainActor func testFailureFallsBackAndRetries() async {
        var up = false
        let s = store { _ in if !up { throw URLError(.cannotConnectToHost) }; return Self.reply("national-network-model", []) }
        Demo.table = Timetable(start: Timetable.start(for: day))
        let d = draft(Demo.eus, Demo.bhm)
        await s.load(d)
        if case .journeys(let found) = s.search(d) { XCTAssertNil(found[0].feed) } else { XCTFail() }
        let other = draft(Demo.station("PAD")!, Demo.station("CDF")!)
        await s.load(other); XCTAssertTrue(s.unreachable(other))
        up = true; await s.load(other)
        XCTAssertFalse(s.unreachable(other))
        if case .noTrains = s.search(other) {} else { XCTFail() }
    }
    @MainActor func testCancellingIsNotAFailure() async {
        let s = store { _ in throw URLError(.cancelled) }
        let d = draft(Demo.eus, Demo.bhm)
        await s.load(d)
        if case .loading = s.search(d) {} else { XCTFail() }
    }
    @MainActor func testNoAPIIsTheSampleSearch() async {
        let s = AppStore(defaults: nil); let d = draft(Demo.station("PAD")!, Demo.station("CDF")!)
        await s.load(d)
        XCTAssertNil(s.query(d)); XCTAssertNil(s.apiUnsupported)
        if case .unsupportedRoute = s.search(d) {} else { XCTFail() }
    }
}
