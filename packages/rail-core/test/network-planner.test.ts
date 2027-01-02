import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  LONDON_TRANSFER_LINKS,
  TUBE_TRANSFER_HOURS,
  UK_TRUNK_CORRIDORS,
  ZERO_PENCE,
  areLinkedTerminals,
  buildNationalJourneys,
  findNationalRoute,
  getGbStation,
  linkedOriginLeadMinutes,
  planNationalJourneys,
  quoteNationalFares,
  toIsoDate,
  transferLinkActiveAt,
  transferLinksFrom,
} from "../src/index.ts";

const TUE_JAN = toIsoDate("2027-01-12")!;
const FRI_JAN = toIsoDate("2027-01-01")!;
const SAT_JAN = toIsoDate("2027-01-16")!;
const SUN_JAN = toIsoDate("2027-01-03")!;
const TUE_JUL = toIsoDate("2027-07-13")!;

describe("nationwide UK multi-hop route, fare, and Condition 14 split planner", () => {
  // admits: algorithmic: verifies multi-hop Dijkstra routing, corridor coalescing, cross-London Tube links, water-barrier avoidance, and authentic TOCs across 12+ diverse UK routes.
  test("plans realistic multi-leg itineraries across 12+ diverse UK routes with valid trunk hubs and zero water-barrier shortcuts", async () => {
    // Every trunk corridor stop must map to a real active GB station.
    for (const corridor of UK_TRUNK_CORRIDORS) {
      for (const crs of corridor.stops) {
        expect(getGbStation(crs), `Corridor ${corridor.id} references unknown CRS ${crs}`).toBeDefined();
      }
    }

    const routes = [
      { from: "SWA", to: "YRK", departAfter: 480, label: "Swansea -> York (cross-country Wales to Yorkshire)" },
      { from: "BTN", to: "VIC", departAfter: 480, label: "Brighton -> London Victoria (commuter mainline)" },
      { from: "EDB", to: "INV", departAfter: 540, label: "Edinburgh -> Inverness (Highland Main Line)" },
      { from: "BRI", to: "EXD", departAfter: 600, label: "Bristol -> Exeter (South West)" },
      { from: "CDF", to: "PAD", departAfter: 540, label: "Cardiff -> Paddington (GWML)" },
      { from: "PNZ", to: "ABD", departAfter: 480, label: "Penzance -> Aberdeen (full GB spine)" },
      { from: "MAN", to: "NRW", departAfter: 540, label: "Manchester -> Norwich (cross-country East Anglia)" },
      { from: "LIV", to: "BMH", departAfter: 480, label: "Liverpool -> Bournemouth (North West to South Coast)" },
      { from: "BTN", to: "MAN", departAfter: 480, label: "Brighton -> Manchester (cross-London Tube transfer)" },
      { from: "ASD", to: "BTH", departAfter: 600, label: "Ashley Down -> Bath Spa (local suburban hop)" },
      { from: "HHD", to: "LDS", departAfter: 500, label: "Holyhead -> Leeds (North Wales to Yorkshire)" },
      { from: "DVP", to: "CBG", departAfter: 480, label: "Dover Priory -> Cambridge (HS1 + Thameslink)" },
      { from: "INV", to: "WCK", departAfter: 540, label: "Inverness -> Wick (Far North Line)" },
      { from: "BRY", to: "TAU", departAfter: 540, label: "Barry -> Taunton (must route via Severn Tunnel, never across water)" },
    ] as const;

    for (const tc of routes) {
      const planned = await Effect.runPromise(
        planNationalJourneys({
          from: tc.from,
          to: tc.to,
          date: TUE_JAN,
          departAfter: tc.departAfter,
          limit: 3,
        }),
      );
      expect(planned, tc.label).not.toBeNull();
      expect(planned!.dataSource).toBe("national-network-model");
      expect(planned!.journeys.length).toBeGreaterThanOrEqual(1);

      const first = planned!.journeys[0]!;
      expect(first.journey.legs[0]!.from, tc.label).toBe(tc.from);
      expect(first.journey.legs.at(-1)!.to, tc.label).toBe(tc.to);
      expect(first.journey.arrival, tc.label).toBeGreaterThan(first.journey.departure);

      // Integer-pence invariant across all split, through, savings, fee, and matrix fares.
      const split = first.splitTicket;
      expect(Number.isSafeInteger(split.throughPence)).toBe(true);
      expect(Number.isSafeInteger(split.splitPence)).toBe(true);
      expect(Number.isSafeInteger(split.savingsPence)).toBe(true);
      expect(split.bookingFeePence).toBe(ZERO_PENCE);
      expect(Number(split.splitPence!)).toBeLessThanOrEqual(Number(split.throughPence!));
      expect(Number(split.throughPence!) - Number(split.splitPence!)).toBe(Number(split.savingsPence));
      expect(split.legs.every((l) => Number.isSafeInteger(l.farePence) && l.farePence > 0)).toBe(true);

      // Standard & First Class fare matrix monotonicity (Advance <= Off-Peak <= Anytime, Std < First).
      const fm = first.fareMatrix;
      expect(fm.standard.advance.amountPence).toBeLessThanOrEqual(fm.standard.offPeak.amountPence);
      expect(fm.standard.offPeak.amountPence).toBeLessThanOrEqual(fm.standard.anytime.amountPence);
      expect(fm.first.anytime.amountPence).toBeGreaterThan(fm.standard.anytime.amountPence);
    }

    // Specific geography & transfer invariants:
    const btnMan = findNationalRoute("BTN", "MAN")!;
    expect(btnMan.crossLondonTransfer).toBe(true);
    expect(btnMan.segments.some((s) => s.mode === "TUBE")).toBe(true);

    const bryTau = findNationalRoute("BRY", "TAU")!;
    const bryStops = bryTau.segments.flatMap((s) => s.stops);
    expect(bryStops).toContain("CDF");
    expect(bryStops).toContain("BPW");

    const btnVic = findNationalRoute("BTN", "VIC")!;
    expect(btnVic.segments).toHaveLength(1);
    expect(btnVic.segments[0]!.toc).toBe("SN");

    const edbInv = findNationalRoute("EDB", "INV")!;
    expect(edbInv.segments).toHaveLength(1);
    expect(edbInv.segments[0]!.toc).toBe("SR");
  });

  // admits: algorithmic: verifies Condition 14 stopping-point split savings, 16-25 Railcard £12 morning floor + July/August exemption, return journeys, and multi-passenger adult/child integer totals.
  test("applies Condition 14 splits, 16-25 £12 morning minimum + Jul/Aug exemption, return itineraries, and multi-passenger group totals", async () => {
    // Swansea -> York morning peak discovers Condition 14 split savings with £0 booking fee.
    const swaYrk = await Effect.runPromise(
      planNationalJourneys({
        from: "SWA",
        to: "YRK",
        date: TUE_JAN,
        departAfter: 480,
        limit: 2,
      }),
    );
    expect(swaYrk!.journeys[0]!.splitTicket.isSplit).toBe(true);
    expect(Number(swaYrk!.journeys[0]!.splitTicket.savingsPence)).toBeGreaterThan(0);
    expect(swaYrk!.journeys[0]!.splitTicket.bookingFeePence).toBe(ZERO_PENCE);

    // 16-25 Railcard on short January morning hop (~£15-£20) enforces £12.00 morning floor before 10:00,
    // and lifts it in July (July/August exemption) — exact integer 5p-floor arithmetic.
    const janShort = await Effect.runPromise(
      planNationalJourneys({
        from: "BTN",
        to: "GTW",
        date: TUE_JAN,
        departAfter: 480, // ~08:xx Mon-Fri
        limit: 1,
        railcards: ["16-25"],
      }),
    );
    const julShort = await Effect.runPromise(
      planNationalJourneys({
        from: "BTN",
        to: "GTW",
        date: TUE_JUL,
        departAfter: 480,
        limit: 1,
        railcards: ["YNG"],
      }),
    );
    const janTier = janShort!.journeys[0]!.fareMatrix.standard.anytime;
    const julTier = julShort!.journeys[0]!.fareMatrix.standard.anytime;
    expect(janTier.originalPence).toBe(julTier.originalPence);
    expect(janTier.originalPence).toBeGreaterThan(1200);
    expect(janTier.originalPence).toBeLessThan(1800);
    expect(Number(janTier.amountPence)).toBe(1200);
    expect(janTier.railcard?.minimumFareApplied).toBe(true);
    expect(Number(julTier.amountPence)).toBeLessThan(1200);
    expect(julTier.railcard?.julyAugustExempt).toBe(true);

    // Weekend lifts peak restrictions (Off-Peak valid before 09:30 on Saturday).
    const satBtnVic = await Effect.runPromise(
      planNationalJourneys({
        from: "BTN",
        to: "VIC",
        date: SAT_JAN,
        departAfter: 480,
        limit: 1,
      }),
    );
    expect(satBtnVic!.journeys[0]!.fareMatrix.standard.offPeak.validForDeparture).toBe(true);

    // Return ticketType + multi-passenger adults=2, children=1, railcards=["YNG"].
    const familyReturn = await Effect.runPromise(
      planNationalJourneys({
        from: "BRI",
        to: "EXD",
        date: TUE_JAN,
        departAfter: 600,
        returnDate: TUE_JAN,
        returnTime: 1020,
        ticketType: "return",
        adults: 2,
        children: 1,
        railcards: ["YNG"],
        limit: 2,
      }),
    );
    expect(familyReturn!.ticketType).toBe("return");
    expect(familyReturn!.passengers).toEqual({ adults: 2, children: 1, railcards: ["YNG"] });
    expect(familyReturn!.returnJourneys?.length).toBeGreaterThanOrEqual(1);
    expect(familyReturn!.returnJourneys![0]!.journey.legs[0]!.from).toBe("EXD");
    expect(familyReturn!.returnJourneys![0]!.journey.legs.at(-1)!.to).toBe("BRI");
    const gp = familyReturn!.journeys[0]!.groupPricing;
    expect(gp.adults).toBe(2);
    expect(gp.children).toBe(1);
    expect(Number.isSafeInteger(gp.totalPence)).toBe(true);
    // 1 YNG-discounted adult + 1 full-fare adult + 1 child (50% off) > 2 × discounted adult
    expect(gp.totalPence).toBeGreaterThan(gp.adultUnitPence * 2);
    expect(familyReturn!.fares.some((f) => f.ticket.kind === "return")).toBe(true);

    // Direct fare quote helper returns Standard + First + Return fares in integer pence.
    const quotes = await Effect.runPromise(
      quoteNationalFares({ from: "SWA", to: "YRK", date: TUE_JAN }),
    );
    expect(quotes.some((q) => q.ticket.code === "ADV")).toBe(true);
    expect(quotes.some((q) => q.ticket.code === "SVS")).toBe(true);
    expect(quotes.some((q) => q.ticket.code === "SOS")).toBe(true);
    expect(quotes.some((q) => q.ticket.code === "FOS")).toBe(true);
    expect(quotes.some((q) => q.ticket.code === "SOR")).toBe(true);
  });

  // admits: algorithmic: guards against adding a Tube link without hours or restricting 24h walking links, and pins day-of-week rollover/boundary arithmetic.
  test("enforces day-of-week operating hours on Tube links while keeping walking links 24h", () => {
    for (const link of LONDON_TRANSFER_LINKS) {
      if (link.mode === "TUBE") {
        expect(link.hours, `TUBE ${link.from}->${link.to} must declare hours`).toEqual(TUBE_TRANSFER_HOURS);
      } else if (link.mode === "WALK") {
        expect(link.hours, `WALK ${link.from}->${link.to} must stay 24h`).toBeUndefined();
      }
    }

    const tube = { hours: TUBE_TRANSFER_HOURS };
    // Mon–Sat 05:30–23:59 (Jan-01 is Friday; 1440+ rolls onto Saturday).
    expect(transferLinkActiveAt(tube, FRI_JAN, 329)).toBe(false);
    expect(transferLinkActiveAt(tube, FRI_JAN, 330)).toBe(true);
    expect(transferLinkActiveAt(tube, FRI_JAN, 1439)).toBe(true);
    expect(transferLinkActiveAt(tube, FRI_JAN, 1440)).toBe(false);
    expect(transferLinkActiveAt(tube, FRI_JAN, 1474)).toBe(false); // 00:34 Sat
    // Sunday 07:00–23:30.
    expect(transferLinkActiveAt(tube, SUN_JAN, 419)).toBe(false);
    expect(transferLinkActiveAt(tube, SUN_JAN, 420)).toBe(true);
    expect(transferLinkActiveAt(tube, SUN_JAN, 1410)).toBe(true);
    expect(transferLinkActiveAt(tube, SUN_JAN, 1411)).toBe(false);
    // Overnight wrap uses previous day's flag for the post-midnight half.
    const friNight = { hours: [{ daysRun: "0000100", startMinutes: 1380, endMinutes: 180 }] };
    expect(transferLinkActiveAt(friNight, FRI_JAN, 1379)).toBe(false);
    expect(transferLinkActiveAt(friNight, FRI_JAN, 1380)).toBe(true);
    expect(transferLinkActiveAt(friNight, FRI_JAN, 1500)).toBe(true); // 01:00 Sat (Fri night)
    expect(transferLinkActiveAt(friNight, SAT_JAN, 1500)).toBe(false); // 01:00 Sun (Sat night not in mask)
    // Empty hours array fails closed; undefined hours stays 24h.
    expect(transferLinkActiveAt({ hours: [] }, FRI_JAN, 720)).toBe(false);
    expect(transferLinkActiveAt({}, FRI_JAN, 1474)).toBe(true);
    expect(transferLinkActiveAt({}, SUN_JAN, 180)).toBe(true);
  });

  // admits: algorithmic: verifies buildNationalJourneys skips shut Tube slots late at night and advances past closed Sunday morning slots instead of stopping at limit.
  test("skips shut Tube transfer slots in buildNationalJourneys late at night and early Sunday", () => {
    const btnMan = findNationalRoute("BTN", "MAN")!;
    expect(btnMan.segments.some((s) => s.mode === "TUBE" && s.hours !== undefined)).toBe(true);

    // Late Friday departure reaches London after Tube closing -> no journey emitted.
    expect(buildNationalJourneys(btnMan, FRI_JAN, 1400, 3)).toEqual([]);

    // Early Sunday request starts at 05:30; closed Tube slots are skipped and open journeys are still returned.
    const sunday = buildNationalJourneys(btnMan, SUN_JAN, 330, 2);
    expect(sunday).toHaveLength(2);
    for (const journey of sunday) {
      const tubeLeg = journey.legs.find((l) => l.mode === "TUBE");
      expect(tubeLeg).toBeDefined();
      expect(tubeLeg!.departure).toBeGreaterThanOrEqual(420);
      expect(tubeLeg!.departure).toBeLessThanOrEqual(1410);
    }
  });

  // admits: algorithmic: exact integer-pence conservation across covered adults, uncovered adults, and FAM/NEW vs statutory children under 2TR/YNG/FAM/NEW/none cannot be enforced by types or lint.
  test("expandPassengerFares sums strictly to partyTotalPence across railcard combinations", async () => {
    const { addPence, computeGroupPricing, evaluateRailcardDiscount, expandPassengerFares, pence } = await import("../src/index.ts");
    const full = pence(6020);
    const date = toIsoDate("2027-01-12")!;
    for (const card of [null, "YNG", "2TR", "FAM", "NEW"] as const) {
      const discount = card
        ? await Effect.runPromise(
            evaluateRailcardDiscount({
              railcard: card,
              farePence: full,
              date,
              departureMinutes: 616,
              ticketCode: "SSS",
              travelClass: "standard",
              inNetworkArea: card === "NEW",
              whollyInLondonSouthEast: card === "NEW",
            }),
          )
        : null;
      const pricing = await Effect.runPromise(
        computeGroupPricing({
          passengers: { adults: 2, children: 1, railcards: card ? [card] : [] },
          railcardResults: [discount],
          splitUnitPence: discount?.discountedPence ?? full,
          throughUnitPence: discount?.discountedPence ?? full,
          splitUndiscountedUnitPence: full,
          throughUndiscountedUnitPence: full,
          date,
          departureMinutes: 616,
          ticketCode: "SSS",
          travelClass: "standard",
          inNetworkArea: card === "NEW",
          whollyInLondonSouthEast: card === "NEW",
          bankHolidays: new Set(),
        }),
      );
      const expanded = expandPassengerFares({
        adults: pricing.adults,
        children: pricing.children,
        railcard: card,
        adultUnitPence: pricing.adultUnitPence,
        fullAdultUnitPence: pricing.fullAdultUnitPence,
        childUnitPence: pricing.childUnitPence,
        coveredAdults: pricing.coveredAdults,
        childRailcardApplied: pricing.childRailcardApplied,
      });
      expect(expanded).toHaveLength(3);
      expect(expanded.filter((p) => p.passengerType === "adult")).toHaveLength(2);
      expect(expanded.filter((p) => p.passengerType === "child")).toHaveLength(1);
      const sum = expanded.reduce((acc, p) => addPence(acc, p.farePence), ZERO_PENCE);
      expect(sum).toBe(pricing.totalPence);
      if (card === "YNG") {
        expect(expanded.map((p) => p.railcard)).toEqual(["YNG", null, null]);
      } else if (card === "2TR") {
        expect(expanded.map((p) => p.railcard)).toEqual(["2TR", "2TR", null]);
      } else if (card === "FAM") {
        expect(expanded.map((p) => p.railcard)).toEqual(["FAM", "FAM", "FAM"]);
      } else if (card === "NEW") {
        expect(expanded.map((p) => p.railcard)).toEqual(["NEW", null, "NEW"]);
      } else {
        expect(expanded.map((p) => p.railcard)).toEqual([null, null, null]);
      }
    }
  });

  // admits: algorithmic: bidirectional lookup over LONDON_TRANSFER_LINKS must match linked terminals in both directions and return false for unlinked or identical stations.
  test("areLinkedTerminals matches linked London and regional terminals symmetrically and rejects unlinked or self pairs", () => {
    for (const link of LONDON_TRANSFER_LINKS) {
      expect(areLinkedTerminals(link.from, link.to)).toBe(true);
      expect(areLinkedTerminals(link.to, link.from)).toBe(true);
    }
    expect(areLinkedTerminals("PAD", "EUS")).toBe(true);
    expect(areLinkedTerminals("EUS", "PAD")).toBe(true);
    expect(areLinkedTerminals("GLC", "GLQ")).toBe(true);
    expect(areLinkedTerminals("BHM", "BMO")).toBe(true);
    expect(areLinkedTerminals("MAN", "MCV")).toBe(true);
    expect(areLinkedTerminals("PAD", "PAD")).toBe(false);
    expect(areLinkedTerminals("PAD", "MAN")).toBe(false);
    expect(areLinkedTerminals("BGN", "PLY")).toBe(false);
    expect(areLinkedTerminals("PAD", "BGN")).toBe(false);
  });

  // admits: algorithmic: computes directed link.minutes + stationChangeMinutes(boardAt) matching startWithLink and returns null for unlinked or identical stations.
  test("linkedOriginLeadMinutes returns directed transfer plus target change minutes and null when unlinked", () => {
    expect(linkedOriginLeadMinutes("PAD", "EUS")).toBe(18 + (getGbStation("EUS")?.changeMinutes ?? 5));
    expect(linkedOriginLeadMinutes("EUS", "PAD")).toBe(18 + (getGbStation("PAD")?.changeMinutes ?? 5));
    for (const link of LONDON_TRANSFER_LINKS) {
      expect(linkedOriginLeadMinutes(link.from, link.to)).toBe(link.minutes + (getGbStation(link.to)?.changeMinutes ?? 5));
      expect(linkedOriginLeadMinutes(link.to, link.from)).toBe(link.minutes + (getGbStation(link.from)?.changeMinutes ?? 5));
    }
    expect(transferLinksFrom("PAD").length).toBeGreaterThan(0);
    expect(linkedOriginLeadMinutes("PAD", "PAD")).toBeNull();
    expect(linkedOriginLeadMinutes("PAD", "MAN")).toBeNull();
    expect(linkedOriginLeadMinutes("BGN", "PLY")).toBeNull();
  });
});
