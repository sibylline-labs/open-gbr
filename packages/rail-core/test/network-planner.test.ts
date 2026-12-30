import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  UK_TRUNK_CORRIDORS,
  ZERO_PENCE,
  findNationalRoute,
  getGbStation,
  planNationalJourneys,
  quoteNationalFares,
  toIsoDate,
} from "../src/index.ts";

const TUE_JAN = toIsoDate("2027-01-12")!;
const SAT_JAN = toIsoDate("2027-01-16")!;
const TUE_JUL = toIsoDate("2027-07-13")!;

describe("nationwide UK multi-hop route, fare, and Condition 19 split planner", () => {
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

  // admits: algorithmic: verifies Condition 19 stopping-point split savings, 16-25 Railcard £12 morning floor + July/August exemption, return journeys, and multi-passenger adult/child integer totals.
  test("applies Condition 19 splits, 16-25 £12 morning minimum + Jul/Aug exemption, return itineraries, and multi-passenger group totals", async () => {
    // Swansea -> York morning peak discovers Condition 19 split savings with £0 booking fee.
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
});
