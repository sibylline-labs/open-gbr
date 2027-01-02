import { addPence, pence } from "@open-gbr/rail-core";
import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  ZERO_PENCE,
  applyPermilleDiscount,
  buildRailDataset,
  computeGroupPricing,
  evaluatePermittedRoute,
  evaluateRailcardDiscount,
  evaluateRestriction,
  findCheapestCondition14Split,
  findFares,
  optimizeJourneySplit,
  parseEasements,
  parseMapLinks,
  parsePermittedRoutes,
  parseRestrictions,
  parseRouteingStations,
  planJourneys,
  priceTicketOptions,
  seedFeeds,
  toIsoDate,
  type DistanceLink,
  type PassengerSelection,
  type RestrictionTable,
  type RouteingGuideData,
} from "../src/index.ts";

const day = (iso: string) => toIsoDate(iso)!;

const TUE_JAN = day("2027-01-12"); // Tuesday (winter weekday)
const FRI_JAN = day("2027-01-15"); // Friday
const SAT_JAN = day("2027-01-16"); // Saturday
const BANK_HOL_MAY = day("2027-05-03"); // Early May Bank Holiday (Monday)
const TUE_JUL = day("2027-07-13"); // Tuesday in July
const TUE_AUG = day("2027-08-10"); // Tuesday in August

function row(width: number, cells: Readonly<Record<number, string>>): string {
  let line = "";
  for (const [column, text] of Object.entries(cells)) line = line.padEnd(Number(column) - 1) + text;
  return line.padEnd(width);
}

const feed = (...lines: readonly string[]) => lines.map((line) => `${line}\r\n`).join("");

describe("2-char restriction codes", () => {
  // admits: algorithmic: outward/return time windows and station-specific D/A/V targeting & exceptions require runtime evaluation.
  test("evaluates time-of-day windows and departure, arrival, and via station targeting and exceptions", async () => {
    const parsed = await Effect.runPromise(
      parseRestrictions(
        feed(
          "RRDC0101202531122999",
          row(139, { 1: "RRHC9I", 7: "OFF-PEAK WCML", 37: "NO DEP EUS PRE 0926", 137: "NNY" }),
          "RTRC9I0001O00000925DEUST N",
          "RTDC9I0001O01011231YYYYNNN",
          "RTRC9I0002O15011844DEUST N",
          "RTDC9I0002O01011231YYYYNNN",
          "RTRC9I0003R00001129AEUST N",
          "RTDC9I0003R01011231YYYYNNN",
          row(139, { 1: "RRHC2V", 7: "VIA RDG PEAK", 37: "NO VIA RDG 0700-0930", 137: "NNY" }),
          "RTRC2V0001O07000930VRDGT N",
          "RTDC2V0001O01011231YYYYYNN",
          row(139, { 1: "RRHCX1", 7: "ANY ORIGIN PEAK", 37: "NO DEP PRE 0930", 137: "NNY" }),
          "RTRCX10001O00000929D   T N",
          "RTDCX10001O01011231YYYYYNN",
        ),
      ),
    );

    const table: RestrictionTable = {
      ...parsed,
      stationExceptions: [
        { code: "X1", direction: "outward", appliesTo: "departure", exemptCrs: ["SWI"] },
        { code: "9I", direction: "return", appliesTo: "arrival", exemptCrs: ["MKC"] },
        { code: "2V", direction: "outward", appliesTo: "via", exemptCrs: ["DID"] },
      ],
    };

    // Departing EUS at 09:25 (565) is barred; 09:26 (566) is permitted.
    const barredEus = await Effect.runPromise(
      evaluateRestriction({
        restrictionCode: "9I",
        date: TUE_JAN,
        direction: "outward",
        calls: [
          { crs: "EUS", arrival: null, departure: 565 },
          { crs: "MAN", arrival: 690, departure: null },
        ],
        table,
      }),
    );
    expect(barredEus).toMatchObject({ valid: false, reason: "time_restriction", violatedCrs: "EUS" });

    const allowedEus = await Effect.runPromise(
      evaluateRestriction({
        restrictionCode: "9I",
        date: TUE_JAN,
        direction: "outward",
        calls: [
          { crs: "EUS", arrival: null, departure: 566 },
          { crs: "MAN", arrival: 691, departure: null },
        ],
        table,
      }),
    );
    expect(allowedEus).toMatchObject({ valid: true, reason: "permitted" });

    // Departing MKC at 09:13 does not trigger a EUS-targeted departure rule.
    const mkcStart = await Effect.runPromise(
      evaluateRestriction({
        restrictionCode: "9I",
        date: TUE_JAN,
        direction: "outward",
        calls: [
          { crs: "MKC", arrival: null, departure: 553 },
          { crs: "MAN", arrival: 660, departure: null },
        ],
        table,
      }),
    );
    expect(mkcStart.valid).toBe(true);

    // Return arrival into EUS at 11:29 is barred; 11:30 is permitted.
    const returnBarred = await Effect.runPromise(
      evaluateRestriction({
        restrictionCode: "9I",
        date: TUE_JAN,
        direction: "return",
        calls: [
          { crs: "MAN", arrival: null, departure: 560 },
          { crs: "EUS", arrival: 689, departure: null },
        ],
        table,
      }),
    );
    expect(returnBarred).toMatchObject({ valid: false, reason: "time_restriction", violatedCrs: "EUS" });

    const returnAllowed = await Effect.runPromise(
      evaluateRestriction({
        restrictionCode: "9I",
        date: TUE_JAN,
        direction: "return",
        calls: [
          { crs: "MAN", arrival: null, departure: 560 },
          { crs: "EUS", arrival: 690, departure: null },
        ],
        table,
      }),
    );
    expect(returnAllowed.valid).toBe(true);

    // Passing through RDG at 08:43 triggers via restriction 2V; bypassing RDG does not.
    const viaRdgBarred = await Effect.runPromise(
      evaluateRestriction({
        restrictionCode: "2V",
        date: TUE_JAN,
        calls: [
          { crs: "PAD", arrival: null, departure: 498 },
          { crs: "RDG", arrival: 523, departure: 525 },
          { crs: "SWI", arrival: 550, departure: null },
        ],
        table,
      }),
    );
    expect(viaRdgBarred).toMatchObject({ valid: false, reason: "time_restriction", violatedCrs: "RDG" });

    const viaBypassed = await Effect.runPromise(
      evaluateRestriction({
        restrictionCode: "2V",
        date: TUE_JAN,
        calls: [
          { crs: "PAD", arrival: null, departure: 498 },
          { crs: "SWI", arrival: 550, departure: null },
        ],
        table,
      }),
    );
    expect(viaBypassed.valid).toBe(true);

    // Station exception exempts SWI from general departure rule X1 while PAD remains barred.
    const exemptSwi = await Effect.runPromise(
      evaluateRestriction({
        restrictionCode: "X1",
        date: TUE_JAN,
        calls: [
          { crs: "SWI", arrival: null, departure: 510 },
          { crs: "CDF", arrival: 580, departure: null },
        ],
        table,
      }),
    );
    expect(exemptSwi).toMatchObject({ valid: true, reason: "station_exception" });

    const barredPad = await Effect.runPromise(
      evaluateRestriction({
        restrictionCode: "X1",
        date: TUE_JAN,
        calls: [
          { crs: "PAD", arrival: null, departure: 510 },
          { crs: "CDF", arrival: 612, departure: null },
        ],
        table,
      }),
    );
    expect(barredPad.valid).toBe(false);
  });

  // admits: algorithmic: weekend/bank-holiday lifting, year-wrapping date bands, minimumFareOnly, and fail-closed unknown codes are branching calendar rules.
  test("lifts restrictions on weekends and UK bank holidays, handles minimumFareOnly, and fails closed on unknown codes", async () => {
    const parsed = await Effect.runPromise(
      parseRestrictions(
        feed(
          "RRDC0101202531122999",
          row(139, { 1: "RRHC9I", 7: "MON-THU PEAK", 37: "NO DEP EUS PRE 0926", 137: "NNY" }),
          "RTRC9I0001O00000925DEUST N",
          "RTDC9I0001O01011231YYYYNNN",
          row(139, { 1: "RRHCWW", 7: "MON-FRI PEAK", 37: "NO DEP PAD PRE 0930", 137: "NNY" }),
          "RTRCWW0001O00000929DPADT N",
          "RTDCWW0001O01011231YYYYYNN",
          row(139, { 1: "RRHCM1", 7: "MIN FARE ONLY", 37: "RAILCARD MIN FARE", 137: "NNY" }),
          "RTRCM10001O00000959D   T Y",
          "RTDCM10001O11010228YYYYYNN",
          row(139, { 1: "RRHCUN", 7: "TEXT ONLY HEADER", 37: "UNPUBLISHED", 137: "NNY" }),
        ),
      ),
    );

    const morningPad = [
      { crs: "PAD", arrival: null, departure: 498 },
      { crs: "CDF", arrival: 612, departure: null },
    ];
    const morningEus = [
      { crs: "EUS", arrival: null, departure: 513 },
      { crs: "MAN", arrival: 644, departure: null },
    ];

    // Mon–Thu restriction 9I lifts on Friday.
    const fri = await Effect.runPromise(
      evaluateRestriction({ restrictionCode: "9I", date: FRI_JAN, calls: morningEus, table: parsed }),
    );
    expect(fri).toMatchObject({ valid: true, reason: "date_band_lifted" });

    // Mon–Fri restriction WW lifts on Saturday and on Early May Bank Holiday Monday.
    const sat = await Effect.runPromise(
      evaluateRestriction({ restrictionCode: "WW", date: SAT_JAN, calls: morningPad, table: parsed }),
    );
    expect(sat).toMatchObject({ valid: true, reason: "weekend_lifted" });

    const bankHol = await Effect.runPromise(
      evaluateRestriction({
        restrictionCode: "WW",
        date: BANK_HOL_MAY,
        calls: morningPad,
        table: parsed,
      }),
    );
    expect(bankHol).toMatchObject({ valid: true, reason: "bank_holiday_lifted" });

    // Year-wrapping winter band 1101..0228 with minimumFareOnly keeps ticket valid and sets flag in Jan, lifts in Jul.
    const winterMin = await Effect.runPromise(
      evaluateRestriction({ restrictionCode: "M1", date: TUE_JAN, calls: morningPad, table: parsed }),
    );
    expect(winterMin).toMatchObject({
      valid: true,
      reason: "minimum_fare_only",
      minimumFareApplies: true,
    });

    const summerMin = await Effect.runPromise(
      evaluateRestriction({ restrictionCode: "M1", date: TUE_JUL, calls: morningPad, table: parsed }),
    );
    expect(summerMin).toMatchObject({ valid: true, minimumFareApplies: false });

    // Fail closed on unknown restriction code and text-only header with no TR records.
    const unknown = await Effect.runPromise(
      evaluateRestriction({ restrictionCode: "ZZ", date: TUE_JAN, calls: morningPad, table: parsed }),
    );
    expect(unknown).toMatchObject({ valid: false, reason: "unknown_restriction_code" });

    const unverified = await Effect.runPromise(
      evaluateRestriction({ restrictionCode: "UN", date: TUE_JAN, calls: morningPad, table: parsed }),
    );
    expect(unverified).toMatchObject({ valid: false, reason: "unverified_restriction" });

    const malformed = await Effect.runPromise(
      Effect.flip(
        evaluateRestriction({ restrictionCode: "BAD", date: TUE_JAN, calls: morningPad, table: parsed }),
      ),
    );
    expect(malformed).toMatchObject({ _tag: "InvalidRestrictionCodeError" });
  });
});

describe("Railcard discounts & £12 morning minimum", () => {
  // admits: algorithmic: exact 5p-floor integer discount arithmetic and 16-25 vs 26-30 £12 morning minimum / Jul-Aug calendar exemptions.
  test("enforces £12 morning minimum before 10:00 Mon-Fri with Jul/Aug exemption for 16-25 and non-exemption for 26-30", async () => {
    // Exact RSPS7001 anti-2dp-drift integer vectors (zero float).
    expect(applyPermilleDiscount(pence(17310), 340, true)).toBe(pence(11420));
    expect(applyPermilleDiscount(pence(630), 334, true)).toBe(pence(415));

    // 16-25 (YNG) before 10:00 on a January Tuesday: £15.00 discounted = £9.95 -> clamped to £12.00 (1200p).
    const janMorning = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "16-25",
        farePence: pence(1500),
        date: TUE_JAN,
        departureMinutes: 599, // 09:59
      }),
    );
    expect(janMorning).toMatchObject({
      railcard: "YNG",
      eligible: true,
      reason: "minimum_fare_applied",
      discountedPence: 1200,
      discountPence: 300,
      minimumFarePence: 1200,
      minimumFareApplied: true,
      julyAugustExempt: false,
    });

    // At 10:00 (600 min), morning minimum no longer applies -> full 33.4% discount (£9.95 = 995p).
    const janTenAm = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "YNG",
        farePence: pence(1500),
        date: TUE_JAN,
        departureMinutes: 600,
      }),
    );
    expect(janTenAm).toMatchObject({
      discountedPence: 995,
      discountPence: 505,
      minimumFareApplied: false,
    });

    // Never charges more than the undiscounted adult fare (£9.00 stays £9.00 before 10:00 Mon-Fri).
    const subTwelve = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "YNG",
        farePence: pence(900),
        date: TUE_JAN,
        departureMinutes: 510,
      }),
    );
    expect(subTwelve).toMatchObject({
      discountedPence: 900,
      discountPence: 0,
      minimumFareApplied: true,
    });

    // July and August exemption lifts £12 minimum for 16-25 (YNG) before 10:00 Mon-Fri.
    const julYng = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "YNG",
        farePence: pence(630),
        date: TUE_JUL,
        departureMinutes: 333, // 05:33
      }),
    );
    expect(julYng).toMatchObject({
      eligible: true,
      reason: "july_august_minimum_exempt",
      discountedPence: 415,
      discountPence: 215,
      minimumFareApplied: false,
      julyAugustExempt: true,
    });

    const augYng = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "YNG",
        farePence: pence(1500),
        date: TUE_AUG,
        departureMinutes: 510,
      }),
    );
    expect(augYng).toMatchObject({
      discountedPence: 995,
      minimumFareApplied: false,
      julyAugustExempt: true,
    });

    // 26-30 (TSU) does NOT have the July/August exemption: £12 minimum still applies in July!
    const julTsu = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "26-30",
        farePence: pence(1500),
        date: TUE_JUL,
        departureMinutes: 510,
      }),
    );
    expect(julTsu).toMatchObject({
      railcard: "TSU",
      reason: "minimum_fare_applied",
      discountedPence: 1200,
      minimumFareApplied: true,
      julyAugustExempt: false,
    });

    // Weekend, UK Bank Holiday, and Advance fares exempt from £12 morning minimum.
    const satYng = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "YNG",
        farePence: pence(1500),
        date: SAT_JAN,
        departureMinutes: 510,
      }),
    );
    expect(satYng).toMatchObject({ discountedPence: 995, reason: "weekend_minimum_exempt" });

    const bankHolYng = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "YNG",
        farePence: pence(1500),
        date: BANK_HOL_MAY,
        departureMinutes: 510,
      }),
    );
    expect(bankHolYng).toMatchObject({ discountedPence: 995, reason: "bank_holiday_minimum_exempt" });

    const advanceYng = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "YNG",
        farePence: pence(1500),
        date: TUE_JAN,
        departureMinutes: 510,
        ticketCode: "ADV",
      }),
    );
    expect(advanceYng).toMatchObject({ discountedPence: 995, reason: "advance_minimum_exempt" });
  });

  // admits: algorithmic: distinct eligibility windows, minimum fares, and child/first-class rules across all 6 UK Railcards.
  test("applies rules for Two Together, Network, Senior, and Family & Friends and rejects unknown codes", async () => {
    // Two Together: barred before 09:30 Mon-Fri; eligible at 09:30 and on First Class.
    const twoEarly = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "2TR",
        farePence: pence(5000),
        date: TUE_JAN,
        departureMinutes: 569,
      }),
    );
    expect(twoEarly).toMatchObject({
      eligible: false,
      reason: "before_railcard_start_time",
      discountedPence: 5000,
    });

    const twoFirst = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "2TR",
        farePence: pence(10000),
        date: TUE_JAN,
        departureMinutes: 570,
        travelClass: "first",
      }),
    );
    expect(twoFirst).toMatchObject({ eligible: true, discountedPence: 6660 });

    // Network: barred before 10:00 Mon-Fri; £13 minimum Mon-Fri >= 10:00; no minimum on Saturday.
    const netEarly = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "NEW",
        farePence: pence(2000),
        date: TUE_JAN,
        departureMinutes: 599,
      }),
    );
    expect(netEarly).toMatchObject({ eligible: false, reason: "before_railcard_start_time" });

    const netMin = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "NEW",
        farePence: pence(1500),
        date: TUE_JAN,
        departureMinutes: 600,
      }),
    );
    expect(netMin).toMatchObject({
      eligible: true,
      discountedPence: 1300,
      minimumFareApplied: true,
    });

    const netSat = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "NEW",
        farePence: pence(1500),
        date: SAT_JAN,
        departureMinutes: 510,
      }),
    );
    expect(netSat).toMatchObject({ eligible: true, discountedPence: 995, minimumFareApplied: false });

    // Senior: First Class eligible, no £12 minimum before 10:00 outside LSE.
    const seniorFirst = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "SRN",
        farePence: pence(1500),
        date: TUE_JAN,
        departureMinutes: 510,
        travelClass: "first",
      }),
    );
    expect(seniorFirst).toMatchObject({ eligible: true, discountedPence: 995 });

    // Family & Friends: 60% off child fares; First Class walk-up ineligible.
    const famChild = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "FAM",
        farePence: pence(2500),
        date: TUE_JAN,
        departureMinutes: 630,
        passengerType: "child",
      }),
    );
    expect(famChild).toMatchObject({ eligible: true, discountedPence: 1000, discountPence: 1500 });

    const famFirst = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "FAM",
        farePence: pence(5000),
        date: TUE_JAN,
        departureMinutes: 630,
        travelClass: "first",
      }),
    );
    expect(famFirst).toMatchObject({ eligible: false, reason: "class_not_eligible" });

    // Unknown railcard fails closed with InvalidRailcardError.
    const invalid = await Effect.runPromise(
      Effect.flip(
        evaluateRailcardDiscount({
          railcard: "BOGUS",
          farePence: pence(1500),
          date: TUE_JAN,
          departureMinutes: 600,
        }),
      ),
    );
    expect(invalid).toMatchObject({ _tag: "InvalidRailcardError" });

    // RSPS5045 feed overrides: .RCM custom minimum and .RST RR totalBan.
    const rcmOverride = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "YNG",
        farePence: pence(2000),
        date: TUE_JAN,
        departureMinutes: 510,
        ticketCode: "SVS",
        feedData: {
          minimumFares: [
            {
              railcardCode: "YNG",
              ticketCode: "SVS",
              from: day("2025-01-01"),
              to: day("2999-12-31"),
              pence: pence(1500),
            },
          ],
        },
      }),
    );
    expect(rcmOverride).toMatchObject({
      discountedPence: 1500,
      minimumFarePence: 1500,
      minimumFareApplied: true,
    });

    const rrBanned = await Effect.runPromise(
      evaluateRailcardDiscount({
        railcard: "YNG",
        farePence: pence(2000),
        date: TUE_JAN,
        departureMinutes: 630,
        ticketCode: "SVS",
        originCrs: "PAD",
        feedData: {
          railcardRestrictions: [
            {
              period: "C",
              railcardCode: "YNG",
              ticketCode: "SVS",
              routeCode: null,
              originCrs: "PAD",
              restrictionCode: null,
              totalBan: true,
            },
          ],
        },
      }),
    );
    expect(rrBanned).toMatchObject({
      eligible: false,
      reason: "railcard_banned_by_restriction",
      discountedPence: 2000,
    });
  });
});

describe("what a Railcard did to a party's price", () => {
  const dataset = Effect.runSync(buildRailDataset(seedFeeds()));
  const journey = planJourneys(dataset, { from: "PAD", to: "CDF", date: TUE_JAN, departAfter: 480, limit: 1 })[0]!;
  const alone: PassengerSelection = { adults: 1, children: 0, railcards: ["TSU"] };
  const options = async (passengers: PassengerSelection) =>
    new Map(
      (
        await Effect.runPromise(
          priceTicketOptions({
            fares: findFares(dataset, "PAD", "CDF", TUE_JAN),
            date: TUE_JAN,
            departureMinutes: journey.departure,
            passengers,
            originCrs: "PAD",
            inNetworkArea: false,
            allows: () => Effect.succeed(true),
          }),
        )
      ).map((option) => [option.ticketCode, option]),
    );

  // admits: algorithmic: a child's half fare or an adult the card does not cover must not count as a Railcard saving, and the total alone cannot show it.
  test("reports the total without the Railcard, whether it applied, and why not", async () => {
    const one = await options(alone);
    expect(one.get("SDS")).toMatchObject({
      partyTotalPence: 9955, undiscountedPartyTotalPence: 14950, railcardApplied: true, railcardExclusion: null,
    });
    expect(one.get("FDS")).toMatchObject({
      partyTotalPence: 20930, undiscountedPartyTotalPence: 20930, railcardApplied: false, railcardExclusion: "class_not_eligible",
    });

    const family = await options({ ...alone, adults: 2, children: 1 });
    expect(family.get("SDS")).toMatchObject({
      partyTotalPence: 9955 + 14950 + 7475, undiscountedPartyTotalPence: 14950 * 2 + 7475, railcardApplied: true,
    });
    expect(family.get("FDS")).toMatchObject({ railcardApplied: false, railcardExclusion: "class_not_eligible" });

    const noCard = await options({ adults: 1, children: 1, railcards: [] });
    expect(noCard.get("SDS")).toMatchObject({
      partyTotalPence: 14950 + 7475, undiscountedPartyTotalPence: 14950 + 7475, railcardApplied: false, railcardExclusion: null,
    });
  });

  // admits: algorithmic: a split is discounted ticket by ticket, so its total without the Railcard is the sum of its own tickets and not the through fare.
  test("reports a split's own total without the Railcard", async () => {
    const split = await Effect.runPromise(optimizeJourneySplit({ dataset, journey, date: TUE_JAN, railcard: "TSU" }));
    const pricing = await Effect.runPromise(
      computeGroupPricing({
        passengers: alone,
        railcardResults: split.legs.map((leg) => leg.railcard),
        splitUnitPence: split.splitPence!,
        throughUnitPence: split.throughPence!,
        splitUndiscountedUnitPence: split.legs.reduce((sum, leg) => addPence(sum, leg.originalPence), ZERO_PENCE),
        throughUndiscountedUnitPence: split.throughFare!.originalPence,
        date: TUE_JAN,
        departureMinutes: journey.departure,
        ticketCode: "SDS",
        travelClass: "standard",
        inNetworkArea: false,
        whollyInLondonSouthEast: false,
        bankHolidays: new Set(),
      }),
    );
    expect(pricing).toMatchObject({
      totalPence: 8590, throughTotalPence: 9955, undiscountedPartyTotalPence: 12910, railcardApplied: true, railcardExclusion: null,
    });
  });
});

describe("National Routeing Guide permitted routes", () => {
  // admits: algorithmic: direct train, exact 3.00mi (300 vs 301 hundredths) boundary, map-chain DP, doubleback, London LO + Maltese Cross, and easements.
  test("validates direct trains, shortest+3mi boundary, ordered map chains, London LO + Maltese Cross, and easements", async () => {
    const [stations, mapLinks, permittedRoutes, easements] = await Effect.runPromise(
      Effect.all([
        parseRouteingStations("PAD,,,,,G01\nKGX,,,,,G01\nSWI,,,,,\nCDF,,,,,\nYRK,,,,,\nEDB,,,,,\nBHM,,,,,\n"),
        parseMapLinks(
          [
            "CDF,SWI,GW",
            "SWI,G01,GW",
            "G01,YRK,EC",
            "YRK,EDB,EC",
            "CDF,BHM,MM",
            "BHM,YRK,BY",
          ].join("\n"),
        ),
        parsePermittedRoutes(
          ["CDF,G01,GW", "G01,EDB,EC", "CDF,EDB,LO", "CDF,EDB,MM,BY,EC"].join("\n"),
        ),
        parseEasements(
          [
            "E,700001,01012025,31122999,000001,3,1,4,YYYYYYY,,",
            "L,700001,SWI,6",
            "L,700001,CDF,2",
            "E,700002,01012025,31122999,000002,3,2,7,YYYYYYY,,",
            "L,700002,BHM,4",
            "D,700002,4,ADV",
          ].join("\n"),
        ),
      ]),
    );

    const distanceLinks: readonly DistanceLink[] = [
      { from: "AAA", to: "BBB", hundredthsOfMile: 10000 }, // 100.00 mi shortest
      { from: "AAA", to: "MID", hundredthsOfMile: 5150 },
      { from: "MID", to: "BBB", hundredthsOfMile: 5150 }, // 103.00 mi (+3.00 mi -> permitted)
      { from: "AAA", to: "FAR", hundredthsOfMile: 5151 },
      { from: "FAR", to: "BBB", hundredthsOfMile: 5150 }, // 103.01 mi (+3.01 mi -> rejected)
    ];

    const guide: RouteingGuideData = {
      stations,
      mapLinks,
      permittedRoutes,
      easements,
      distanceLinks,
    };

    // 1. Direct train always permitted.
    const direct = await Effect.runPromise(
      evaluatePermittedRoute({
        origin: "AAA",
        destination: "BBB",
        stations: ["AAA", "FAR", "BBB"],
        isDirectTrain: true,
        guide,
      }),
    );
    expect(direct).toMatchObject({ permitted: true, reason: "direct_train" });

    // 2. Shortest + 3.00 miles exact boundary: 103.00 permitted, 103.01 rejected.
    const within3 = await Effect.runPromise(
      evaluatePermittedRoute({
        origin: "AAA",
        destination: "BBB",
        stations: ["AAA", "MID", "BBB"],
        isDirectTrain: false,
        guide,
      }),
    );
    expect(within3).toMatchObject({
      permitted: true,
      reason: "shortest_route_within_3mi",
      shortestDistanceHundredths: 10000,
      journeyDistanceHundredths: 10300,
    });

    const over3 = await Effect.runPromise(
      evaluatePermittedRoute({
        origin: "AAA",
        destination: "BBB",
        stations: ["AAA", "FAR", "BBB"],
        isDirectTrain: false,
        guide,
      }),
    );
    expect(over3).toMatchObject({
      permitted: false,
      reason: "no_permitted_route",
      shortestDistanceHundredths: 10000,
      journeyDistanceHundredths: 10301,
    });

    // 3. Multi-map ordered chain: CDF -> BHM (MM) -> YRK (BY) -> EDB (EC).
    const mapChain = await Effect.runPromise(
      evaluatePermittedRoute({
        origin: "CDF",
        destination: "EDB",
        stations: ["CDF", "BHM", "YRK", "EDB"],
        isDirectTrain: false,
        guide,
      }),
    );
    expect(mapChain).toMatchObject({
      permitted: true,
      reason: "map_chain",
      matchedMaps: ["MM", "BY", "EC"],
    });

    // Negative easement 700002 forbids ADV tickets via BHM even though map chain matches.
    const negEasement = await Effect.runPromise(
      evaluatePermittedRoute({
        origin: "CDF",
        destination: "EDB",
        stations: ["CDF", "BHM", "YRK", "EDB"],
        isDirectTrain: false,
        date: TUE_JAN,
        ticketCode: "ADV",
        guide,
      }),
    );
    expect(negEasement).toMatchObject({
      permitted: false,
      reason: "negative_easement",
      matchedEasementRef: "700002",
    });

    // 4. London LO + Maltese Cross (+): permitted with +, refused without +.
    const viaLondonOk = await Effect.runPromise(
      evaluatePermittedRoute({
        origin: "CDF",
        destination: "EDB",
        stations: ["CDF", "SWI", "PAD", "KGX", "YRK", "EDB"],
        isDirectTrain: false,
        routeDescription: "+ANY PERMITTED",
        guide,
      }),
    );
    expect(viaLondonOk).toMatchObject({
      permitted: true,
      reason: "via_london_permitted",
      matchedMaps: ["GW", "LO", "EC"],
      crossLondonTransfer: true,
      malteseCrossRequired: true,
    });

    const missingCross = await Effect.runPromise(
      evaluatePermittedRoute({
        origin: "CDF",
        destination: "EDB",
        stations: ["CDF", "SWI", "PAD", "KGX", "YRK", "EDB"],
        isDirectTrain: false,
        routeDescription: "ANY PERMITTED",
        crossLondonMarker: false,
        guide,
      }),
    );
    expect(missingCross).toMatchObject({
      permitted: false,
      reason: "missing_maltese_cross",
      crossLondonTransfer: true,
      malteseCrossRequired: true,
    });

    // NOT VIA LONDON permits non-London route and forbids London route.
    const notViaLondonOk = await Effect.runPromise(
      evaluatePermittedRoute({
        origin: "CDF",
        destination: "EDB",
        stations: ["CDF", "BHM", "YRK", "EDB"],
        isDirectTrain: false,
        routeDescription: "NOT VIA LONDON",
        guide,
      }),
    );
    expect(notViaLondonOk.permitted).toBe(true);

    const notViaLondonDenied = await Effect.runPromise(
      evaluatePermittedRoute({
        origin: "CDF",
        destination: "EDB",
        stations: ["CDF", "SWI", "PAD", "KGX", "YRK", "EDB"],
        isDirectTrain: false,
        routeDescription: "NOT VIA LONDON",
        guide,
      }),
    );
    expect(notViaLondonDenied).toMatchObject({ permitted: false, reason: "london_excluded" });

    // 5. Doubleback rejected without easement; permitted when positive doubleback easement 700001 applies.
    const doublebackDenied = await Effect.runPromise(
      evaluatePermittedRoute({
        origin: "EDB",
        destination: "YRK",
        stations: ["EDB", "YRK", "KGX", "YRK"],
        isDirectTrain: false,
        guide,
      }),
    );
    expect(doublebackDenied).toMatchObject({ permitted: false, reason: "doubleback_prohibited" });

    const doublebackEased = await Effect.runPromise(
      evaluatePermittedRoute({
        origin: "CDF",
        destination: "PAD",
        stations: ["CDF", "SWI", "PAD", "SWI", "PAD"],
        isDirectTrain: false,
        date: TUE_JAN,
        guide,
      }),
    );
    expect(doublebackEased).toMatchObject({
      permitted: true,
      reason: "positive_easement",
      matchedEasementRef: "700001",
    });

    // 6. London LO forbids repeating the same map on both sides of London.
    const repeatedMapGuide: RouteingGuideData = {
      stations,
      mapLinks: [
        { from: "CDF", to: "G01", map: "ZZ" },
        { from: "G01", to: "EDB", map: "ZZ" },
      ],
      permittedRoutes: [
        { from: "CDF", to: "G01", maps: ["ZZ"] },
        { from: "G01", to: "EDB", maps: ["ZZ"] },
        { from: "CDF", to: "EDB", maps: ["LO"] },
      ],
      easements: [],
    };
    const repeatedMap = await Effect.runPromise(
      evaluatePermittedRoute({
        origin: "CDF",
        destination: "EDB",
        stations: ["CDF", "PAD", "KGX", "EDB"],
        isDirectTrain: false,
        routeDescription: "+ANY PERMITTED",
        guide: repeatedMapGuide,
      }),
    );
    expect(repeatedMap).toMatchObject({ permitted: false, reason: "no_permitted_route" });
  });
});

describe("NRCoT Condition 14 split-ticketing optimizer", () => {
  // admits: algorithmic: NRCoT Condition 14 forbids splitting at non-stop pass-through or pick-up/set-down-only stations.
  test("excludes non-stop and pick-up/set-down-only stations and guarantees £0 booking fee", async () => {
    const quotes = [
      { from: "KGX", to: "EDB", farePence: pence(20480), ticketType: "SOS" },
      { from: "KGX", to: "PBO", farePence: pence(7700), ticketType: "SDS" },
      { from: "PBO", to: "EDB", farePence: pence(11500), ticketType: "SOS" },
      { from: "KGX", to: "YRK", farePence: pence(9000), ticketType: "SVS" },
      { from: "YRK", to: "EDB", farePence: pence(9500), ticketType: "SVS" },
    ];

    // Train passes PBO non-stop and only picks up at YRK -> neither can be split -> stays through at 20480p.
    const nonStopResult = await Effect.runPromise(
      findCheapestCondition14Split({
        stops: [
          { crs: "KGX", stops: true, canBoard: true, canAlight: false },
          { crs: "PBO", stops: false },
          { crs: "YRK", stops: true, canBoard: true, canAlight: false },
          { crs: "EDB", stops: true, canBoard: false, canAlight: true },
        ],
        quotes,
      }),
    );
    expect(nonStopResult).not.toBeNull();
    expect(nonStopResult!.splitPence).toBe(pence(20480));
    expect(nonStopResult!.throughPence).toBe(pence(20480));
    expect(nonStopResult!.savingsPence).toBe(ZERO_PENCE);
    expect(nonStopResult!.bookingFeePence).toBe(ZERO_PENCE);
    expect(nonStopResult!.splitStations).toEqual([]);
    expect(nonStopResult!.excludedNonStopStations).toEqual(["PBO", "YRK"]);

    // When train publicly calls at PBO, split at PBO saves 1280p with £0 booking fee.
    const stoppingResult = await Effect.runPromise(
      findCheapestCondition14Split({
        stops: [
          { crs: "KGX", stops: true },
          { crs: "PBO", stops: true },
          { crs: "EDB", stops: true },
        ],
        quotes,
      }),
    );
    expect(stoppingResult).not.toBeNull();
    expect(stoppingResult!.splitPence).toBe(pence(19200));
    expect(stoppingResult!.throughPence).toBe(pence(20480));
    expect(stoppingResult!.savingsPence).toBe(pence(1280));
    expect(stoppingResult!.bookingFeePence).toBe(ZERO_PENCE);
    expect(stoppingResult!.splitStations).toEqual(["PBO"]);
  });

  // admits: integration: combines seed dataset, timetable planner, 2-char restrictions, railcards, routeing, and Condition 14 DP across real corridors.
  test("optimizes splits on seed corridors with restriction evaluation, non-stop exclusion, and Railcard discounts", async () => {
    const dataset = await Effect.runPromise(buildRailDataset(seedFeeds()));

    // PAD -> CDF 09:18 calls at SWI at 10:11 (after 10:00 peak -> leg 2 uses Super Off-Peak YV 2410p!).
    const padCdf = planJourneys(dataset, {
      from: "PAD",
      to: "CDF",
      date: TUE_JAN,
      departAfter: 550, // 09:10
      limit: 1,
    });
    expect(padCdf).toHaveLength(1);
    const padSplit = await Effect.runPromise(
      optimizeJourneySplit({ dataset, journey: padCdf[0]!, date: TUE_JAN }),
    );
    expect(padSplit).toMatchObject({
      throughPence: 14950,
      splitPence: 11200,
      savingsPence: 3750,
      bookingFeePence: 0,
      isSplit: true,
      splitStations: ["SWI"],
    });

    // KGX -> EDB: 08:03 stops at PBO (saves £12.80), while 08:30 skips PBO non-stop (cannot split at PBO!).
    const kgxEdb = planJourneys(dataset, {
      from: "KGX",
      to: "EDB",
      date: TUE_JAN,
      departAfter: 480,
      limit: 2,
    });
    expect(kgxEdb).toHaveLength(2);
    const stopping0803 = await Effect.runPromise(
      optimizeJourneySplit({ dataset, journey: kgxEdb[0]!, date: TUE_JAN }),
    );
    const nonstop0830 = await Effect.runPromise(
      optimizeJourneySplit({ dataset, journey: kgxEdb[1]!, date: TUE_JAN }),
    );
    expect(stopping0803).toMatchObject({
      throughPence: 20480,
      splitPence: 19200,
      savingsPence: 1280,
      bookingFeePence: 0,
      isSplit: true,
      splitStations: ["PBO"],
    });
    expect(nonstop0830).toMatchObject({
      throughPence: 20480,
      splitPence: 20480,
      savingsPence: 0,
      bookingFeePence: 0,
      isSplit: false,
      splitStations: [],
    });

    // With 16-25 Railcard on PAD -> CDF 09:18: leg 1 PAD->SWI (8790 -> 5850), leg 2 SWI->CDF at 10:11 (2410 -> 1605).
    const padRailcard = await Effect.runPromise(
      optimizeJourneySplit({ dataset, journey: padCdf[0]!, date: TUE_JAN, railcard: "16-25" }),
    );
    expect(padRailcard).toMatchObject({
      railcard: "YNG",
      throughPence: 9955, // 14950 * 666 / 5000 * 5
      splitPence: 7455, // 5850 + 1605
      savingsPence: 2500,
      bookingFeePence: 0,
      isSplit: true,
    });
  });

  // admits: integration: combines seed dataset, planJourneys, getGbStation region lookup, optimizeJourneySplit, and evaluateRailcardDiscount across LSE-only and cross-boundary corridors; no type/lint rule checks runtime station region eligibility.
  test("enforces Network Railcard area and pre-09:30 LSE peak bars in optimizeJourneySplit", async () => {
    const dataset = await Effect.runPromise(buildRailDataset(seedFeeds()));

    const padCdf1016 = planJourneys(dataset, {
      from: "PAD",
      to: "CDF",
      date: TUE_JAN,
      departAfter: 600,
      limit: 1,
    })[0]!;
    const padCdfNew = await Effect.runPromise(
      optimizeJourneySplit({ dataset, journey: padCdf1016, date: TUE_JAN, railcard: "NEW" }),
    );
    expect(padCdfNew).toMatchObject({
      railcard: "NEW",
      throughPence: 6020,
      splitPence: 6020,
      isSplit: false,
    });
    expect(padCdfNew.legs[0]?.railcard).toMatchObject({
      eligible: false,
      reason: "outside_railcard_area",
      discountedPence: 6020,
    });

    const padSwi1000 = planJourneys(dataset, {
      from: "PAD",
      to: "SWI",
      date: TUE_JAN,
      departAfter: 600,
      limit: 1,
    })[0]!;
    const padSwiNew = await Effect.runPromise(
      optimizeJourneySplit({ dataset, journey: padSwi1000, date: TUE_JAN, railcard: "NEW" }),
    );
    expect(padSwiNew).toMatchObject({
      railcard: "NEW",
      throughPence: 3670,
      splitPence: 3670,
      isSplit: false,
    });
    expect(padSwiNew.legs[0]?.railcard).toMatchObject({
      eligible: false,
      reason: "outside_railcard_area",
      discountedPence: 3670,
    });

    const padRdg1000 = planJourneys(dataset, {
      from: "PAD",
      to: "RDG",
      date: TUE_JAN,
      departAfter: 600,
      limit: 1,
    })[0]!;
    const padRdgNew = await Effect.runPromise(
      optimizeJourneySplit({ dataset, journey: padRdg1000, date: TUE_JAN, railcard: "NEW" }),
    );
    expect(padRdgNew).toMatchObject({
      railcard: "NEW",
      throughPence: 1800,
      splitPence: 1800,
    });
    expect(padRdgNew.legs[0]?.railcard).toMatchObject({
      eligible: true,
      reason: "discounted",
      discountedPence: 1800,
    });

    const padRdg0818 = planJourneys(dataset, {
      from: "PAD",
      to: "RDG",
      date: TUE_JAN,
      departAfter: 480,
      limit: 1,
    })[0]!;
    const padCdf0918 = planJourneys(dataset, {
      from: "PAD",
      to: "CDF",
      date: TUE_JAN,
      departAfter: 550,
      limit: 1,
    })[0]!;
    for (const card of ["SRN", "FAM"] as const) {
      const lseSplit = await Effect.runPromise(
        optimizeJourneySplit({ dataset, journey: padRdg0818, date: TUE_JAN, railcard: card }),
      );
      const lseOpts = await Effect.runPromise(
        priceTicketOptions({
          fares: findFares(dataset, "PAD", "RDG", TUE_JAN),
          date: TUE_JAN,
          departureMinutes: padRdg0818.departure,
          passengers: { adults: 1, children: 0, railcards: [card] },
          originCrs: "PAD",
          inNetworkArea: true,
          feedData: dataset.railcardData,
          allows: () => Effect.succeed(true),
        }),
      );
      const matchingOpt = lseOpts.find(
        (opt) => opt.ticketCode === lseSplit.legs[0]?.ticket.code && opt.travelClass === "standard",
      );
      expect(lseSplit.legs[0]?.railcard).toMatchObject({
        eligible: false,
        reason: "before_railcard_start_time",
      });
      expect(matchingOpt?.railcardExclusion).toBe("before_railcard_start_time");

      const outsideSplit = await Effect.runPromise(
        optimizeJourneySplit({ dataset, journey: padCdf0918, date: TUE_JAN, railcard: card }),
      );
      expect(outsideSplit.legs[0]?.railcard?.eligible).toBe(true);
    }
  });
});
