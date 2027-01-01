import XCTest
@testable import OpenGBR

final class AppStoreTests: XCTestCase {
    private static let morning = Demo.calendar.date(from: DateComponents(year: 2026, month: 12, day: 31, hour: 8, minute: 46))!
    override func setUp() { Demo.table = Timetable(start: Self.morning) }
    private func booked() -> AppStore { let s = AppStore(defaults: nil); s.jumpToBookedTrip(); return s }

    func testPassExpiryMatchesFile() {
        XCTAssertEqual(ISO8601DateFormatter().string(from: Demo.passExpiry), "2027-01-06T17:49:46Z")
    }
    func testDemoFixture() {
        let j = Demo.mainJourney
        XCTAssertEqual([Fmt.time(j.departure), Fmt.time(j.arrival), Fmt.duration(j.minutes), j.changesText], ["09:16", "10:38", "1 h 22 min", "Direct"])
        XCTAssertEqual(Fmt.money(Pricing.party(j.fares[0], [Demo.you])), "£16.33")
        XCTAssertEqual(Fmt.weekday(j.departure), "Thu 31 Dec")
    }
    func testRepeatedTapsMakeOneBooking() {
        let s = booked()
        s.simulateBooking(); s.simulateBooking()
        XCTAssertEqual(s.state.bookings.filter { $0.reference == Demo.bookingReference }.count, 1)
        XCTAssertEqual(s.state.bookings.count, 1 + Demo.pastBookings.count)
    }
    func testSearchEditsNeverChangeATicket() {
        let s = booked(); let before = s.currentBooking
        s.swapStations(); s.state.draft.party.append(Demo.companion)
        XCTAssertEqual(s.currentBooking, before)
    }
    func testDelayKeepsPlannedTime() {
        let s = booked(); s.simulateDelay()
        let leg = s.currentBooking!.outbound.legs[0]
        XCTAssertEqual(Fmt.time(leg.departure), "09:16")
        XCTAssertEqual(Fmt.time(s.expected(leg.departure, leg.service.id)!), "09:31")
    }
    func testTrackingCreatesNoTicket() {
        let s = AppStore(defaults: nil)
        s.track(Demo.mainJourney.legs[0])
        XCTAssertTrue(s.isTracking(Demo.serviceID)); XCTAssertTrue(s.upcomingBookings.isEmpty); XCTAssertNil(s.currentBooking)
    }
    func testWalletOnlyForMatchingItinerary() {
        let s = booked()
        XCTAssertTrue(s.matchesSpecimen(s.currentBooking!))
        s.addConnectionTrip()
        XCTAssertFalse(s.matchesSpecimen(s.currentBooking!))
        XCTAssertFalse(AppStore.isSpecimenItinerary(Demo.mainJourney, tripType: .single, party: [Demo.you, Demo.companion]))
        XCTAssertFalse(AppStore.isSpecimenItinerary(Demo.mainJourney, tripType: .openReturn, party: [Demo.you]))
        XCTAssertTrue(s.specimenExpired(at: Demo.passExpiry))
    }
    func testUnknownPriceIsNeverFree() {
        let s = AppStore(defaults: nil)
        let j = Demo.journey("1036")!
        s.beginCheckout(j, fare: j.fares[0])
        XCTAssertNil(s.state.checkout!.totalPence)
        XCTAssertEqual(Fmt.money(nil), "Price unavailable"); XCTAssertEqual(Fmt.money(146_405), "£1,464.05")
        XCTAssertEqual(s.simulateBooking(), .failure(.unknownPrice))
    }
    func testPlatformChangeAlertsOnce() {
        let s = booked(); s.simulatePlatformChange(); s.simulatePlatformChange()
        XCTAssertEqual(s.state.alerts.map(\.title), ["Platform changed from 8 to 11."])
    }
    func testBoardingIsNeverInferred() {
        let s = booked(); let j = s.currentBooking!.outbound
        s.setNow(Demo.at(9, 40)); XCTAssertEqual(s.phase(j), .planned)
        s.confirmBoarded(Demo.serviceID); XCTAssertEqual(s.phase(j), .onBoard)
        s.setNow(Demo.at(10, 38)); XCTAssertEqual(s.phase(j), .finished)
    }
    func testConnectionRisk() {
        let s = AppStore(defaults: nil); let j = Demo.connection
        XCTAssertEqual(s.transferMinutes(j, after: 0), 10)
        s.simulateConnectionRisk(); XCTAssertEqual(s.transferMinutes(j, after: 0), 3)
    }
    func testSearch() {
        var d = Demo.draft; d.from = Demo.ltv
        if case .unsupportedRoute = AppStore.search(d, now: Demo.entry) {} else { XCTFail() }
        if case .journeys(let j) = AppStore.search(Demo.draft, now: Demo.entry) { XCTAssertEqual(j.count, 10) } else { XCTFail() }
        d = Demo.draft; d.timeMode = .departAfter; d.date = Demo.at(9, 0, day: 1)
        if case .journeys(let j) = AppStore.search(d, now: Demo.entry) {
            XCTAssertTrue(j.allSatisfy { Demo.calendar.isDate($0.departure, inSameDayAs: d.date) && $0.departure >= d.date })
            XCTAssertFalse(j.contains { t in Demo.journeys.contains { $0.id == t.id } })
        } else { XCTFail() }
    }
    func testDraftValidation() {
        let s = AppStore(defaults: nil); XCTAssertNil(s.draftProblem)
        s.state.draft.to = Demo.eus; XCTAssertNotNil(s.draftProblem)
        s.state.draft = Demo.draft; s.state.draft.tripType = .returnTrip; s.state.draft.returnDate = Demo.at(8, 0); XCTAssertNotNil(s.draftProblem)
    }
    func testPersistenceAndReset() {
        let d = UserDefaults(suiteName: "opengbr-test")!; d.removePersistentDomain(forName: "opengbr-test")
        AppStore(defaults: d).jumpToBookedTrip()
        let s = AppStore(defaults: d); XCTAssertEqual(s.currentBooking?.reference, Demo.bookingReference)
        let route = s.state.savedRoutes[0].id
        s.state.orderPending = true; s.state.savedRoutes[0].pinned = false; s.state.lastTab = .trips
        let saved = AppStore(defaults: d)
        XCTAssertTrue(saved.state.orderPending); XCTAssertEqual(saved.state.savedRoutes[0].id, route); XCTAssertFalse(saved.state.savedRoutes[0].pinned)
        XCTAssertEqual(saved.state.lastTab, .trips)
        s.reset()
        let fresh = AppStore(defaults: d)
        XCTAssertNil(fresh.currentBooking); XCTAssertFalse(fresh.state.orderPending); XCTAssertTrue(fresh.state.savedRoutes[0].pinned)
        d.removePersistentDomain(forName: "opengbr-test")
    }
    func testOfflineFreezesRefresh() {
        let s = booked(); s.setOffline(true); s.advance(minutes: 10); s.simulatePlatformChange()
        XCTAssertEqual(s.state.lastRefreshed, Demo.entry); XCTAssertEqual(s.live(Demo.serviceID).platform, "8")
    }
    func testLateTrainStaysCurrentUntilItArrives() {
        let s = booked(); s.simulateDelay(minutes: 15)
        s.setNow(Demo.at(10, 45)) // planned 10:38, expected 10:53
        XCTAssertEqual(s.currentBooking?.reference, Demo.bookingReference)
        s.setNow(Demo.at(10, 53))
        XCTAssertNil(s.currentBooking)
    }
    func testCancelledTripStaysUntilTheDayEnds() {
        let s = booked(); s.simulateCancellation()
        s.setNow(Demo.at(23, 59))
        XCTAssertEqual(s.currentBooking?.reference, Demo.bookingReference)
        s.setNow(Demo.at(23, 59).addingTimeInterval(120))
        XCTAssertNil(s.currentBooking)
    }
    func testReturnStartsAfterALateOutbound() {
        let s = booked()
        s.updateBooking(Demo.bookingReference) { $0.inbound = Demo.journey("R1150") }
        XCTAssertNotNil(s.currentBooking?.inbound)
        s.simulateDelay(minutes: 15)
        s.setNow(Demo.at(10, 45)); XCTAssertEqual(s.currentDirection(s.currentBooking!), .outbound)
        s.setNow(Demo.at(10, 53)); XCTAssertEqual(s.currentDirection(s.currentBooking!), .inbound)
    }

    // MARK: Faults found in the logic check
    private func journey(_ slot: String) -> Journey { Demo.journey(slot)! }
    @discardableResult private func buy(_ s: AppStore, _ id: String, fare: Int = 0) -> Booking? {
        let j = journey(id); s.beginCheckout(j, fare: j.fares[fare]); return try? s.simulateBooking().get()
    }

    func testEditingTravellersKeepsTheOrder() {
        let s = AppStore(defaults: nil); let j = journey("0936"); s.beginCheckout(j, fare: j.fares[0])
        s.setParty([Demo.you, Demo.child])
        XCTAssertEqual(s.state.checkout?.party.count, 2); XCTAssertEqual(s.state.checkout?.totalPence, 3616)
    }
    func testReturnKeepsItsOwnFare() {
        let s = AppStore(defaults: nil); s.state.draft.tripType = .returnTrip
        s.beginCheckout(journey("0936"), fare: journey("0936").fares[0])
        s.state.checkout?.inbound = journey("R1050"); s.state.checkout?.inboundFare = journey("R1050").fares[1]
        let b = try! s.simulateBooking().get()
        XCTAssertEqual([b.fare(.outbound)?.name, b.fare(.inbound)?.name], ["Advance Single", "Anytime Single"])
    }
    func testOpenReturnStaysUpcomingAfterTheOutwardTrain() {
        let s = AppStore(defaults: nil); s.state.draft.tripType = .openReturn; let b = buy(s, "0936")!
        s.setNow(Demo.at(20, 0)); XCTAssertEqual(s.upcomingBookings.map(\.id), [b.id]); XCTAssertNil(s.currentBooking)
        s.setNow(Demo.at(0, 1, day: 31)); XCTAssertTrue(s.upcomingBookings.isEmpty)
    }
    func testRailcardExpiry() {
        let s = AppStore(defaults: nil); var t = Demo.companion
        t.railcardExpiry = Demo.at(0, 0); XCTAssertFalse(s.hasExpiredRailcard(t))
        t.railcardExpiry = Demo.at(23, 0, day: -1); XCTAssertTrue(s.hasExpiredRailcard(t))
        t.isChild = true; XCTAssertFalse(s.hasExpiredRailcard(t))
    }
    func testNewOrderClearsAPendingOne() {
        let s = AppStore(defaults: nil); s.state.orderPending = true
        s.beginCheckout(journey("0936"), fare: journey("0936").fares[0]); XCTAssertFalse(s.state.orderPending)
        s.state.orderPending = true; s.simulateBooking(); XCTAssertFalse(s.state.orderPending)
    }
    func testSecondBookingOfTheSameTrainKeepsTheFirst() {
        let s = booked(); let b = buy(s, "0916", fare: 1)
        XCTAssertNotEqual(b?.reference, Demo.bookingReference)
        XCTAssertEqual(s.booking(Demo.bookingReference)?.fareName, "Advance Single")
    }
    func testCancelledAndDepartedTrainsCannotBeBooked() {
        let s = AppStore(defaults: nil); s.state.live[journey("0936").legs[0].service.id] = LiveStatus(cancelled: true)
        XCTAssertNil(buy(s, "0936")); XCTAssertEqual(s.bookingBlock(journey("0936")), .cancelled)
        s.setNow(Demo.at(9, 17)); XCTAssertNil(buy(s, "0916")); XCTAssertEqual(s.bookingBlock(Demo.mainJourney), .departed)
        XCTAssertEqual(s.bookingBlock(journey("1016")), .soldOut)
        s.jumpToBookedTrip(); XCTAssertEqual(s.currentBooking?.reference, Demo.bookingReference)
    }
    func testRewindClearsBoarding() {
        let s = booked(); s.setNow(Demo.at(9, 40)); s.confirmBoarded(Demo.serviceID)
        s.advance(minutes: 5); XCTAssertNotNil(s.state.boardedServiceID)
        s.setNow(Demo.at(9, 0)); XCTAssertNil(s.state.boardedServiceID)
    }
    func testEveryTravellerGetsASeat() {
        let s = AppStore(defaults: nil); s.setParty([Demo.you, Demo.companion, Demo.child]); let a = buy(s, "0936")!, b = buy(s, "1116")!
        XCTAssertEqual(Set(a.seat.components(separatedBy: ", ")).count, 3); XCTAssertNotEqual(a.coach + a.seat, b.coach + b.seat)
    }
    func testNothingChangesAfterCancellationOrOffline() {
        let s = booked(); s.simulateCancellation(); let n = s.state.alerts.count
        s.simulateDelay(); s.simulatePlatformChange(); XCTAssertEqual(s.state.alerts.count, n)
        s.setOffline(true); s.clearDisruption(); XCTAssertTrue(s.live(Demo.serviceID).cancelled)
    }
    func testTrackedTrainsEnd() {
        let s = AppStore(defaults: nil); s.track(Demo.mainJourney.legs[0]); XCTAssertEqual(s.activeTracked.count, 1)
        s.setNow(Demo.at(11, 0)); XCTAssertTrue(s.activeTracked.isEmpty)
    }
    func testSavedRoutesHaveTrains() {
        let s = AppStore(defaults: nil)
        for r in Demo.savedRoutes {
            let next = s.nextTrains(from: r.from, to: r.to)
            XCTAssertEqual(next.count, 2, r.to.name); XCTAssertTrue(next.allSatisfy { $0.departure >= Demo.entry && $0.arrival > $0.departure })
        }
    }

    // MARK: Rolling timetable, seats and history
    func testThereAreAlwaysTrainsToBook() {
        let day = Demo.calendar.startOfDay(for: Self.morning)
        for m in stride(from: 0, to: 24 * 60, by: 7) {
            let now = day.addingTimeInterval(Double(m) * 60), t = Timetable(start: Timetable.start(for: now))
            XCTAssertGreaterThanOrEqual(t.outbound.filter { $0.departure > now }.count, 5, "\(m)")
        }
    }
    func testRollingKeepsABookedTrain() {
        let s = booked(); s.simulateDelay()
        let id = Demo.serviceID
        s.state.clockOffset = 0
        s.tick(Demo.at(10, 0)); XCTAssertNotEqual(Demo.serviceID, id)
        XCTAssertEqual(s.live(id).delayMinutes, 15); XCTAssertEqual(s.service(id)?.id, id); XCTAssertEqual(s.currentBooking?.reference, Demo.bookingReference)
        XCTAssertEqual(s.live(Demo.serviceID).delayMinutes, 0)
    }
    func testChosenSeatsArePaidForAndPrinted() {
        let s = AppStore(defaults: nil); let j = journey("0936"); s.beginCheckout(j, fare: j.fares[0])
        let fare = s.state.checkout!.totalPence!
        let seat = SeatMap(serviceID: j.legs[0].service.id).coaches.first { $0.letter == "D" }!.rows.joined().first { !$0.isReserved }!
        s.state.checkout?.seatChoices = [seat.choice]
        let b = try! s.simulateBooking().get()
        XCTAssertEqual([b.coach, b.seat], ["D", String(seat.number)]); XCTAssertEqual(b.totalPence, fare + seat.pence)
    }
    func testSeatMapIsStableAndPartlyTaken() {
        let a = SeatMap(serviceID: "X").coaches.flatMap { $0.rows.joined() }, b = SeatMap(serviceID: "X").coaches.flatMap { $0.rows.joined() }
        XCTAssertEqual(a, b); XCTAssertEqual(Set(a.map(\.id)).count, a.count)
        let taken = Double(a.filter(\.isReserved).count) / Double(a.count)
        XCTAssertTrue((0.3...0.6).contains(taken), "\(taken)")
    }
    func testHistoryIsPastAndExpired() {
        let s = AppStore(defaults: nil)
        XCTAssertEqual(s.state.bookings.count, 8); XCTAssertTrue(s.upcomingBookings.isEmpty)
        XCTAssertTrue(s.state.bookings.allSatisfy { $0.ticketState == .expired && $0.outbound.arrival < s.state.now && !$0.reference.contains("DEMO") })
    }
    func testArrivalReminderFiresOnceAndRiskNamesRugby() {
        let s = booked(); s.setNow(Demo.at(9, 40)); s.confirmBoarded(Demo.serviceID)
        s.setNow(Demo.at(10, 30)); s.advance(minutes: 2)
        XCTAssertEqual(s.state.alerts.map(\.kind), [.arrivalReminder])
        s.simulateConnectionRisk(); XCTAssertEqual(s.state.alerts.first?.station, Demo.rug)
    }

    func testDemoLogin() {
        XCTAssertTrue(AppStore.loginMatches(name: "alex", password: "1"))
        XCTAssertTrue(AppStore.loginMatches(name: " Alex ", password: "1"))
        XCTAssertFalse(AppStore.loginMatches(name: "alex", password: ""))
        XCTAssertFalse(AppStore.loginMatches(name: "alex", password: "11"))
        XCTAssertFalse(AppStore.loginMatches(name: "", password: "1"))
    }
}
