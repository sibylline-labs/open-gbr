import "@sibylline-labs/hera/testing/bun-preload";
import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { pence, type CrsCode, type TicketOption } from "@open-gbr/rail-core";
import { lookUpCorridor, type PricedTrain } from "../src/split.ts";
import type { RailReadPorts } from "../src/ports.ts";

const PAD = "PAD" as CrsCode;
const EDB = "EDB" as CrsCode;

const option = (over: Partial<TicketOption> & Pick<TicketOption, "ticketCode" | "amountPence">): TicketOption => ({
  id: `${over.ticketCode}-99901`,
  description: "ANYTIME S",
  band: "anytime",
  travelClass: "standard",
  kind: "single",
  restrictionCode: null,
  validForDeparture: true,
  originalPence: over.amountPence,
  childUnitPence: pence(Math.trunc(Number(over.amountPence) / 2)),
  coveredAdults: 0,
  childRailcardApplied: false,
  routeDescription: "ANY PERMITTED",
  partyTotalPence: over.amountPence,
  partyTotalDisplay: `£${(Number(over.amountPence) / 100).toFixed(2)}`,
  undiscountedPartyTotalPence: over.amountPence,
  railcardApplied: false,
  railcardExclusion: null,
  ...over,
});

const makeTrain = (
  dep: string,
  arr: string,
  over: Partial<Pick<PricedTrain, "splitTicket" | "ticketOptions">> = {},
): PricedTrain => ({
  departure: { time: dep, dayOffset: 0 },
  arrival: { time: arr, dayOffset: 0 },
  legs: [
    { toc: null, from: { crs: "PAD", name: "London Paddington" }, to: { crs: "KGX", name: "London Kings Cross" } },
    { toc: "GR", from: { crs: "KGX", name: "London Kings Cross" }, to: { crs: "EDB", name: "Edinburgh" } },
  ],
  ticketOptions: over.ticketOptions ?? [],
  splitTicket: over.splitTicket ?? {
    throughPence: null,
    splitPence: null,
    savingsPence: 0,
    bookingFeePence: 0,
    isSplit: false,
    splitStations: [],
    routeing: { permitted: false, reason: "missing_maltese_cross", matchedMaps: [] },
    legs: [],
  },
});

const journeyPort = (journeys: readonly PricedTrain[]): Pick<RailReadPorts, "journey"> => ({
  journey: {
    fetch: () =>
      Effect.succeed(
        new Response(
          JSON.stringify({
            from: { crs: "PAD", name: "London Paddington" },
            to: { crs: "EDB", name: "Edinburgh" },
            date: "2027-01-12",
            journeys,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
  },
});

// admits: algorithmic: fallback pricing, leg construction, and through/savings consistency when splitPence and throughPence are both null; no type or lint rung checks branch selection.
test("falls back to the cheapest valid standard single when splitTicket has no price", async () => {
  const train = makeTrain("07:28", "12:30", {
    ticketOptions: [
      option({ ticketCode: "FOS", travelClass: "first", amountPence: pence(10_000) }),
      option({ ticketCode: "SVR", kind: "return", amountPence: pence(12_000) }),
      option({ ticketCode: "SOS", amountPence: pence(20_480) }),
      option({ ticketCode: "CDS", amountPence: pence(18_500) }),
    ],
  });
  const { split } = await Effect.runPromise(
    lookUpCorridor(journeyPort([train]), { from: PAD, to: EDB, date: "2027-01-12" }),
  );
  expect(split).toMatchObject({
    from: "PAD",
    to: "EDB",
    departureTime: "07:28",
    arrivalTime: "12:30",
    operatorCode: "GR",
    boardAt: { crs: "KGX" },
    alightAt: { crs: "EDB" },
    isSplit: false,
    splitStations: [],
    totalPence: 18_500,
    totalDisplay: "£185.00",
    throughPence: 18_500,
    throughDisplay: "£185.00",
    savingsPence: 0,
    savingsDisplay: "£0.00",
    legs: [
      {
        from: "PAD",
        to: "EDB",
        farePence: 18_500,
        fareDisplay: "£185.00",
        ticketType: "CDS",
        tocCode: "GR",
      },
    ],
  });
});

// admits: algorithmic: barred (validForDeparture=false), first-class, and return fares must all be rejected so a passenger is never offered an unusable or mis-classed ticket.
test("never offers barred, first-class, or return fares as fallback", async () => {
  const onlyUnusable = makeTrain("07:28", "12:30", {
    ticketOptions: [
      option({ ticketCode: "SSS", validForDeparture: false, amountPence: pence(9_000) }),
      option({ ticketCode: "FOS", travelClass: "first", amountPence: pence(32_730) }),
      option({ ticketCode: "SVR", kind: "return", amountPence: pence(25_000) }),
    ],
  });
  const failure = await Effect.runPromise(
    Effect.flip(lookUpCorridor(journeyPort([onlyUnusable]), { from: PAD, to: EDB, date: "2027-01-12" })),
  );
  expect(failure).toMatchObject({ code: "not_found", httpStatus: 404 });

  const mixed = makeTrain("07:55", "12:37", {
    ticketOptions: [
      option({ ticketCode: "SSS", validForDeparture: false, amountPence: pence(9_000) }),
      option({ ticketCode: "SOS", validForDeparture: true, amountPence: pence(20_480) }),
    ],
  });
  const { split } = await Effect.runPromise(
    lookUpCorridor(journeyPort([onlyUnusable, mixed]), { from: PAD, to: EDB, date: "2027-01-12" }),
  );
  expect(split.departureTime).toBe("07:55");
  expect(split.totalPence).toBe(pence(20_480));
  expect(split.legs[0]?.ticketType).toBe("SOS");
});

// admits: algorithmic: verifies fallback activates strictly when splitPrice is null and also handles throughOnly when throughPence is null.
test("keeps existing splitTicket price when present and supports throughOnly fallback", async () => {
  const splitTrain = makeTrain("08:00", "13:00", {
    ticketOptions: [option({ ticketCode: "ADV", amountPence: pence(5_000) })],
    splitTicket: {
      throughPence: 15_000,
      splitPence: 12_000,
      savingsPence: 3_000,
      bookingFeePence: 0,
      isSplit: true,
      splitStations: ["KGX"],
      routeing: { permitted: true, reason: "ok", matchedMaps: [] },
      legs: [
        {
          from: { crs: "PAD", name: "London Paddington" },
          to: { crs: "KGX", name: "London Kings Cross" },
          amountPence: 2_000,
          ticket: { code: "SDS", description: "ANYTIME DAY S" },
          toc: "GW",
        },
        {
          from: { crs: "KGX", name: "London Kings Cross" },
          to: { crs: "EDB", name: "Edinburgh" },
          amountPence: 10_000,
          ticket: { code: "SSS", description: "SUPER OFFPEAK S" },
          toc: "GR",
        },
      ],
    },
  });
  const picked = await Effect.runPromise(
    lookUpCorridor(journeyPort([splitTrain]), { from: PAD, to: EDB, date: "2027-01-12" }),
  );
  expect(picked.split.totalPence).toBe(pence(12_000));
  expect(picked.split.isSplit).toBe(true);
  expect(picked.split.legs).toHaveLength(2);

  const noThrough = makeTrain("08:28", "13:32", {
    ticketOptions: [option({ ticketCode: "SOS", amountPence: pence(20_480) })],
  });
  const throughOnly = await Effect.runPromise(
    lookUpCorridor(journeyPort([noThrough]), { from: PAD, to: EDB, date: "2027-01-12", throughOnly: true }),
  );
  expect(throughOnly.split).toMatchObject({
    totalPence: 20_480,
    throughPence: 20_480,
    savingsPence: 0,
    isSplit: false,
    splitStations: [],
    legs: [{ from: "PAD", to: "EDB", farePence: 20_480, ticketType: "SOS", tocCode: "GR" }],
  });
});
