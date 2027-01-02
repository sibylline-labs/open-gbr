import { expect, test } from "bun:test";
import type { TicketOption } from "@open-gbr/rail-core";
import { pence } from "@open-gbr/rail-core";
import { claimRoute, issueRequest, toPassengerTrips, toTrip } from "../src/lib/booking.ts";
import { parseJourneySearch, toPlannable } from "../src/lib/journey-search.ts";
import { advanceNeedsQuota, selectFare, SPLIT_FARE, splitIsBestDeal, trainKey, type FareChoice, type Selection, type Train } from "../src/lib/journeys.ts";

const train = (...options: readonly Pick<TicketOption, "band" | "travelClass" | "kind">[]) =>
  ({ ticketOptions: options }) as unknown as Train;

// admits: algorithmic: the same empty cell means "ask RARS2" or "never sold here" depending on trip, class and what else was returned.
test("an absent Advance needs quota access only where the train sells singles in that class", () => {
  const walkUp = train({ band: "anytime", travelClass: "standard", kind: "single" }, { band: "anytime", travelClass: "first", kind: "return" });
  expect(advanceNeedsQuota(walkUp, "single", "standard")).toBe(true);
  expect(advanceNeedsQuota(walkUp, "return", "standard")).toBe(true);
  expect(advanceNeedsQuota(walkUp, "open_return", "standard")).toBe(false);
  expect(advanceNeedsQuota(walkUp, "single", "first")).toBe(false);
  // Returned but barred on this train, so quota is not what is missing.
  const barred = train({ band: "anytime", travelClass: "standard", kind: "single" }, { band: "advance", travelClass: "standard", kind: "single" });
  expect(advanceNeedsQuota(barred, "single", "standard")).toBe(false);
});

const at = (time: string) => ({ time, dayOffset: 0 });

// admits: algorithmic: which legs reach the ticket and which stations it is sold between are worked out from the journey, and a wrong one is printed on what the passenger buys.
test("a ticket is sold between the journey's own ends and lists its trains and buses, not the Tube", () => {
  const leg = (from: string, to: string, departs: string, arrives: string, toc: string | null, mode?: string) => ({
    trainUid: from, toc, ...(mode ? { mode } : {}), from: { crs: from, name: from }, to: { crs: to, name: to }, departure: at(departs), arrival: at(arrives), calls: [],
  });
  const legs = [leg("PAD", "EUS", "10:03", "10:21", null, "TUBE"), leg("EUS", "SWI", "10:36", "12:20", "GW"), leg("SWI", "BGN", "12:30", "14:00", "GW", "BUS")];
  const chosen = { train: { departure: at("10:03"), arrival: at("14:00"), legs }, fare: { totalPence: pence(6605) } } as unknown as Selection;
  const trip = toTrip(
    {
      search: { from: "LON", to: "BGN", date: "2027-01-01", time: "08:00", type: "single", adults: 1, children: 0 },
      passengerName: "A Passenger",
      seats: { quiet: false, table: false, window: false, power: false },
      signer: "device",
    } as unknown as Parameters<typeof toTrip>[0],
    chosen,
    "outward",
  );
  expect(trip).toMatchObject({ from: "PAD", to: "BGN", departure: "10:03" });
  expect(trip.legs).toMatchObject([
    { fromCrs: "EUS", departureTime: "10:36", tocName: "Great Western Railway" },
    { fromCrs: "SWI", toCrs: "BGN", tocName: "Great Western Railway (rail replacement bus)" },
  ]);
});

const nineOClock = (crs: string, to: string) => {
  const leg = { trainUid: crs, toc: "VT", from: { crs, name: crs }, to: { crs: to, name: to }, departure: at("09:00"), arrival: at("10:00"), calls: [] };
  const option = { id: "SVR", band: "offPeak", travelClass: "standard", kind: "single", validForDeparture: true, partyTotalPence: pence(1000), undiscountedPartyTotalPence: pence(1000) };
  return { departure: at("09:00"), arrival: at("10:00"), legs: [leg], ticketOptions: [option], splitTicket: { isSplit: false, legs: [] } } as unknown as Train;
};

// admits: algorithmic: two terminals can have a train at the same minute, and the address must bring back the one that was chosen or the wrong one is sold.
test("the address names a train by its stations too after a search for a city", () => {
  const trains = [nineOClock("GLQ", "EDB"), nineOClock("GLC", "EDB")];
  const city = toPlannable(parseJourneySearch({ from: "grp:glasgow", to: "GRP:EDINBURGH", date: "2027-01-12", out: trainKey(trains[1]!, { from: "GRP:GLASGOW", to: "EDB" }) }))!;
  expect(city.out).toBe("09:00@GLC-EDB");
  expect(selectFare(trains, city, city.out, undefined)?.train).toBe(trains[1]!);
  expect(trainKey(trains[1]!, { from: "GLC", to: "EDB" })).toBe("09:00");
  expect(toPlannable({ from: "GRP:LONDON", to: "EUS", date: "2027-01-12" })).toBeNull();
  expect(parseJourneySearch({ from: "GRP:NOWHERE" }).from).toBeUndefined();
});

const choice = (id: string, totalPence: number, savingPence = 0): FareChoice => ({
  id,
  band: id === SPLIT_FARE ? "split" : "advance",
  travelClass: "standard",
  totalPence: pence(totalPence),
  undiscountedPence: pence(totalPence),
  railcardExclusion: null,
  savingPence: pence(savingPence),
  ticketCode: "SOS",
  description: id,
});

// admits: algorithmic: a split fare is promoted as the deal only when it saves money and costs strictly less than every other valid fare on the train.
test("splitIsBestDeal requires a positive saving and strictly lower price than every other fare", () => {
  expect(splitIsBestDeal([choice(SPLIT_FARE, 8590, 1365), choice("SOS", 9955)])).toBe(true);
  expect(splitIsBestDeal([choice("ADV", 3895), choice(SPLIT_FARE, 7935, 1000), choice("SOS", 8935)])).toBe(false);
  expect(splitIsBestDeal([choice(SPLIT_FARE, 5000, 1000), choice("ADV", 5000)])).toBe(false);
  expect(splitIsBestDeal([choice(SPLIT_FARE, 5000, 0), choice("SOS", 6000)])).toBe(false);
  expect(splitIsBestDeal([choice("SOS", 6000)])).toBe(false);
});

// admits: algorithmic: verifies party expansion into per-passenger trips, railcard allocation per passenger, child adults=0/children=1 representation, and passengerIndex forwarding.
test("toPassengerTrips expands 2 adults and 1 child into three per-passenger trips with distinct passengerIndex", () => {
  const leg = {
    trainUid: "G1",
    toc: "GW",
    from: { crs: "PAD", name: "London Paddington" },
    to: { crs: "CDF", name: "Cardiff Central" },
    departure: at("10:16"),
    arrival: at("12:04"),
    calls: [],
  };
  const chosen = {
    train: { departure: at("10:16"), arrival: at("12:04"), legs: [leg] },
    fare: {
      id: "SVR",
      band: "offPeak",
      travelClass: "standard",
      totalPence: pence(17_935),
      undiscountedPence: pence(25_775),
      railcardExclusion: null,
      savingPence: pence(0),
      ticketCode: "SVR",
      description: "Off-Peak Return",
      routeDescription: "Any Permitted",
      adultUnitPence: pence(6_855),
      fullAdultUnitPence: pence(10_385),
      childUnitPence: pence(4_225),
      coveredAdults: 2,
      childRailcardApplied: false,
    },
  } as unknown as Selection;

  const trips = toPassengerTrips(
    {
      search: {
        from: "PAD",
        to: "CDF",
        date: "2027-01-12",
        time: "10:00",
        type: "open_return",
        adults: 2,
        children: 1,
        railcard: "2TR",
      },
      passengerName: "Ada Byron",
      seats: { quiet: false, table: false, window: false, power: false },
      signer: "device",
    } as unknown as Parameters<typeof toPassengerTrips>[0],
    chosen,
    "outward",
  );

  expect(trips).toHaveLength(3);
  expect(trips.map(({ adults, children, farePence, passengerIndex, railcard, couponType, routeDescription }) => ({
    adults,
    children,
    farePence,
    passengerIndex,
    railcard,
    couponType,
    routeDescription,
  }))).toEqual([
    { adults: 1, children: 0, farePence: pence(6_855), passengerIndex: 0, railcard: "2TR", couponType: "return", routeDescription: "Any Permitted" },
    { adults: 1, children: 0, farePence: pence(6_855), passengerIndex: 1, railcard: "2TR", couponType: "return", routeDescription: "Any Permitted" },
    { adults: 0, children: 1, farePence: pence(4_225), passengerIndex: 2, railcard: undefined, couponType: "return", routeDescription: "Any Permitted" },
  ]);
  expect(trips.reduce((sum, item) => sum + item.farePence, 0)).toBe(17_935);
  expect(issueRequest(trips[2]!, {} as never)).toMatchObject({
    adults: 0,
    children: 1,
    farePence: 4_225,
    passengerIndex: 2,
    couponType: "return",
  });
  expect(issueRequest(trips[2]!, {} as never)).not.toHaveProperty("railcard");
});

const itineraryLeg = (fromCrs: string, toCrs: string) => ({
  departureTime: "10:36",
  arrivalTime: "13:57",
  tocName: "Great Western Railway",
  fromName: fromCrs,
  toName: toCrs,
  fromCrs,
  toCrs,
});

// admits: algorithmic: distinguishes diverted outward origin/destination, multi-leg diverted journeys, open-return return legs, and ordinary tickets from StoredTrip.legs.
test("claimRoute extracts diverted boardAt and alightAt from outward trip.legs while keeping ordinary and return legs unchanged", () => {
  // Diverted origin (single leg and multi-leg).
  expect(claimRoute({ from: "PAD", to: "BGN", legs: [itineraryLeg("EUS", "BGN")] }, "outward")).toEqual({
    from: "PAD",
    to: "BGN",
    boardAt: "EUS",
  });
  expect(claimRoute({ from: "PAD", to: "BGN", legs: [itineraryLeg("EUS", "SWI"), itineraryLeg("SWI", "BGN")] }, "outward")).toEqual({
    from: "PAD",
    to: "BGN",
    boardAt: "EUS",
  });
  // Diverted destination.
  expect(claimRoute({ from: "BGN", to: "PAD", legs: [itineraryLeg("BGN", "EUS")] }, "outward")).toEqual({
    from: "BGN",
    to: "PAD",
    alightAt: "EUS",
  });
  // Open-return return leg uses sold stations reversed without reversing outward diverted legs.
  expect(claimRoute({ from: "PAD", to: "BGN", legs: [itineraryLeg("EUS", "BGN")] }, "return")).toEqual({
    from: "BGN",
    to: "PAD",
  });
  // Ordinary tickets (with or without legs) omit boardAt and alightAt.
  expect(claimRoute({ from: "PAD", to: "CDF", legs: [itineraryLeg("PAD", "CDF")] }, "outward")).toEqual({
    from: "PAD",
    to: "CDF",
  });
  expect(claimRoute({ from: "PAD", to: "CDF" }, "outward")).toEqual({
    from: "PAD",
    to: "CDF",
  });
});
