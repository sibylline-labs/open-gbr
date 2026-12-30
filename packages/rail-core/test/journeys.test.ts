import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  buildRailDataset,
  findFares,
  optimizeJourneySplit,
  planJourneys,
  resolveFixedLink,
  seedFeeds,
  toIsoDate,
  tripsOn,
  type RailDataset,
  type RailFeeds,
} from "../src/index.ts";

const build = (changes: Partial<RailFeeds> = {}) =>
  Effect.runPromise(buildRailDataset({ ...seedFeeds(), ...changes }));

const day = (text: string) => toIsoDate(text)!;
const TUESDAY = day("2027-01-12");

function fixedRow(width: number, cells: Readonly<Record<number, string>>): string {
  let line = "";
  for (const [col, val] of Object.entries(cells)) line = line.padEnd(Number(col) - 1) + val;
  return `${line.padEnd(width)}\r\n`;
}

function makeKgxEdbSchedule(uid: string, depHhmm: string, arrHhmm: string): string {
  return (
    fixedRow(80, { 1: `BSN${uid}2612132705151111100`, 30: "PXX", 80: "P" }) +
    fixedRow(80, { 1: "BX", 12: "GRY" }) +
    fixedRow(80, { 1: "LO", 3: "KNGX", 11: depHhmm, 16: depHhmm, 30: "TB" }) +
    fixedRow(80, { 1: "LI", 3: "YORK", 11: "1630", 16: "1633", 26: "16301633", 43: "T" }) +
    fixedRow(80, { 1: "LT", 3: "EDINBUR", 11: arrHhmm, 16: arrHhmm, 26: "TF" })
  );
}

function summary(dataset: RailDataset, from: string, to: string, departAfter = 0) {
  return planJourneys(dataset, { from, to, date: TUESDAY, departAfter, limit: 5 }).map((journey) =>
    journey.legs.map((leg) => [leg.from, leg.departure, leg.to, leg.arrival].join(" ")),
  );
}

const cardiff = (dataset: RailDataset) =>
  findFares(dataset, "PAD", "CDF", TUESDAY).find(({ ticket }) => ticket.code === "SDS")?.pence;

describe("journey planner", () => {
  // admits: algorithmic: keeping only the latest departure for an arrival is planner logic.
  test("finds the published change at York and drops the slower way to make it", async () => {
    const dataset = await build();
    expect(summary(dataset, "KGX", "DHM")).toEqual([["KGX 510 YRK 616", "YRK 626 DHM 671"]]);
  });

  // admits: algorithmic: a connection one minute under the station's change time must not be offered.
  test("respects the minimum change time to the minute", async () => {
    const { msn } = seedFeeds();
    const withYork = (minutes: string) =>
      build({ msn: msn.replace(/(YRK14596 64517) 8/, `$1${minutes}`) });
    const viaYork = "KGX 510 YRK 616";
    expect(summary(await withYork("10"), "KGX", "DHM").flat()).toContain(viaYork);
    expect(summary(await withYork("11"), "KGX", "DHM").flat()).not.toContain(viaYork);
  });

  // admits: algorithmic: STP precedence decides whether a train runs at all.
  test("applies overlays and cancellations over the permanent schedule", async () => {
    const dataset = await build();
    expect(tripsOn(dataset, day("2027-01-01"))).toHaveLength(0);
    expect(tripsOn(dataset, day("2027-01-16"))).toHaveLength(0);

    const { mca } = seedFeeds();
    const rows = mca.split("\r\n").slice(0, 8);
    const overlay = rows.map((line) =>
      line.startsWith("BS")
        ? `${line.replace("261213270515", "270112270112").slice(0, 79)}O`
        : line.replaceAll("0818", "0828"),
    );
    const overlaid = await build({ mca: `${mca}${overlay.join("\r\n")}\r\n` });
    expect(summary(overlaid, "PAD", "RDG")[0]).toEqual(["PAD 508 RDG 523"]);
    expect(tripsOn(overlaid, TUESDAY)).toHaveLength(tripsOn(dataset, TUESDAY).length);
  });
});

describe("fare lookup", () => {
  // admits: algorithmic: group flows apply to members, and a station's own flow replaces its group's.
  test("prefers a station's own flow over its London Terminals flow", async () => {
    const { ffl } = seedFeeds();
    expect(Number(cardiff(await build()))).toBe(14950);
    const own = "RF3087389900000000AS3112299901042025GWR00N0000099\r\nRT0000099SDS00012300\r\n";
    expect(Number(cardiff(await build({ ffl: own + ffl })))).toBe(12300);
  });

  // admits: algorithmic: only a reversible flow prices the opposite direction.
  test("uses a flow backwards only when it is marked reversible", async () => {
    const { ffl } = seedFeeds();
    expect(findFares(await build(), "BPW", "CDF", TUESDAY)).toEqual([]);
    const reversible = ffl.replace("RF3899323099903000AS", "RF3899323099903000AR");
    const fares = findFares(await build({ ffl: reversible }), "BPW", "CDF", TUESDAY);
    expect(fares.map(({ pence }) => Number(pence))).toEqual([1540, 2500, 2600]);
  });

  // admits: algorithmic: .NFO composite filtering, specificity precedence, suppression, and cross-London propagation govern fare selection.
  test("applies composite .NFO overrides, ignores non-composite rows, and honours suppression", async () => {
    const nfo =
      // Override PAD(1072)->CDF(3899) SDS from 14950p to 13500p with latest start date.
      fixedRow(67, {
        1: "R",
        2: "1072",
        6: "3899",
        10: "00000",
        18: "SDS",
        21: "O",
        22: "31122999",
        30: "01012026",
        38: "01012026",
        46: "N",
        47: "00013500",
        55: "00006750",
        65: "Y",
        66: "N",
        67: "N",
      }) +
      // Non-composite (N) row for FDS must be ignored (already in .FFL).
      fixedRow(67, {
        1: "R",
        2: "1072",
        6: "3899",
        10: "00000",
        18: "FDS",
        21: "O",
        22: "31122999",
        30: "01012026",
        38: "01012026",
        46: "N",
        47: "00001000",
        55: "99999999",
        65: "N",
        66: "N",
        67: "N",
      }) +
      // Suppress SOR on PAD->CDF.
      fixedRow(67, {
        1: "R",
        2: "1072",
        6: "3899",
        10: "00000",
        18: "SOR",
        21: "O",
        22: "31122999",
        30: "01012026",
        38: "01012026",
        46: "Y",
        47: "99999999",
        55: "99999999",
        65: "Y",
        66: "N",
        67: "N",
      }) +
      // Add new cross-London CDF(3899)->EDB(9328) SOS fare not present in .FFL.
      fixedRow(67, {
        1: "R",
        2: "3899",
        6: "9328",
        10: "00000",
        18: "SOS",
        21: "O",
        22: "31122999",
        30: "01012026",
        38: "01012026",
        46: "N",
        47: "00024900",
        55: "00012450",
        65: "Y",
        66: "Y",
        67: "N",
      });

    const dataset = await build({ nfo });
    const padCdf = findFares(dataset, "PAD", "CDF", TUESDAY);
    expect(padCdf.find((f) => f.ticket.code === "SDS")).toMatchObject({
      pence: 13500,
      nonDerivable: true,
      toc: "GWR",
    });
    expect(Number(padCdf.find((f) => f.ticket.code === "FDS")?.pence)).toBe(20930);
    expect(padCdf.find((f) => f.ticket.code === "SOR")).toBeUndefined();

    const cdfEdb = findFares(dataset, "CDF", "EDB", TUESDAY);
    expect(cdfEdb).toHaveLength(1);
    expect(cdfEdb[0]).toMatchObject({
      pence: 24900,
      crossLondon: true,
      nonDerivable: true,
      ticket: { code: "SOS" },
    });
  });
});

describe("train associations (.MCA AA) and fixed London links (.ALF)", () => {
  // admits: algorithmic: divide/join AA associations permit 0-min portion transfers with 0 changes while STP C cancellations and operating records do not.
  test("routes divide (VV) and join (JJ) portions with 0 changes and honours STP cancellation", async () => {
    const baseMca = seedFeeds().mca;
    // Base train P90001: PAD 08:00 -> DID 08:40 -> BRI 09:30.
    // Dividing portion P90002: DID 08:42 -> SWI 09:05 (2 min after arrival; DID MCT is 5 min!).
    // Joining portion P90003: BTH 10:00 -> SWI 10:25, joining base P90004: SWI 10:27 -> PAD 11:20 (2 min; SWI MCT is 5 min!).
    const extraTrains =
      fixedRow(80, { 1: "BSNP900012612132705151111100", 30: "PXX", 80: "P" }) +
      fixedRow(80, { 1: "BX", 12: "GWY" }) +
      fixedRow(80, { 1: "LO", 3: "PADTON", 11: "0800", 16: "0800", 30: "TB" }) +
      fixedRow(80, { 1: "LI", 3: "DIDCOTP", 11: "0840", 16: "0843", 26: "08400843", 43: "T" }) +
      fixedRow(80, { 1: "LT", 3: "BRSTLTM", 11: "0930", 16: "0930", 26: "TF" }) +
      fixedRow(80, { 1: "BSNP900022612132705151111100", 30: "PXX", 80: "P" }) +
      fixedRow(80, { 1: "BX", 12: "GWY" }) +
      fixedRow(80, { 1: "LO", 3: "DIDCOTP", 11: "0842", 16: "0842", 30: "TB" }) +
      fixedRow(80, { 1: "LT", 3: "SDON", 11: "0905", 16: "0905", 26: "TF" }) +
      fixedRow(80, { 1: "BSNP900032612132705151111100", 30: "PXX", 80: "P" }) +
      fixedRow(80, { 1: "BX", 12: "GWY" }) +
      fixedRow(80, { 1: "LO", 3: "BATHSPA", 11: "1000", 16: "1000", 30: "TB" }) +
      fixedRow(80, { 1: "LT", 3: "SDON", 11: "1025", 16: "1025", 26: "TF" }) +
      fixedRow(80, { 1: "BSNP900042612132705151111100", 30: "PXX", 80: "P" }) +
      fixedRow(80, { 1: "BX", 12: "GWY" }) +
      fixedRow(80, { 1: "LO", 3: "SDON", 11: "1027", 16: "1027", 30: "TB" }) +
      fixedRow(80, { 1: "LT", 3: "PADTON", 11: "1120", 16: "1120", 26: "TF" });

    const aaDivide = fixedRow(80, {
      1: "AANP90001P900022612132705151111100VVSDIDCOTP",
      47: "TP",
      80: "P",
    });
    const aaJoin = fixedRow(80, {
      1: "AANP90004P900032612132705151111100JJSSDON",
      47: "TP",
      80: "P",
    });
    const aaDivideCancel = fixedRow(80, {
      1: "AANP90001P900022701122701120100000   DIDCOTP",
      47: "T ",
      80: "C",
    });
    const aaOperatingOnly = fixedRow(80, {
      1: "AANP90001P900022612132705151111100VVSDIDCOTP",
      47: "TO",
      80: "P",
    });

    // Without association: 2-min gap at DID fails 5-min MCT, so PAD 08:00 cannot connect to P90002.
    const plain = await build({ mca: baseMca + extraTrains });
    const plainPadSwi = planJourneys(plain, {
      from: "PAD",
      to: "SWI",
      date: TUESDAY,
      departAfter: 480,
      limit: 1,
    });
    expect(plainPadSwi[0]?.legs[0]?.uid).not.toBe("P90001");

    // With passenger VV divide: PAD 08:00 -> DID -> SWI 09:05 succeeds with 0 changes!
    const withAssoc = await build({ mca: aaDivide + aaJoin + baseMca + extraTrains });
    const divided = planJourneys(withAssoc, {
      from: "PAD",
      to: "SWI",
      date: TUESDAY,
      departAfter: 480,
      limit: 1,
    });
    expect(divided[0]).toMatchObject({
      departure: 480,
      arrival: 545,
      changes: 0,
      legs: [
        { uid: "P90001", from: "PAD", to: "DID" },
        { uid: "P90002", from: "DID", to: "SWI", association: { category: "divide", atCrs: "DID" } },
      ],
    });

    // With passenger JJ join: BTH 10:00 -> SWI -> PAD 11:20 succeeds with 0 changes!
    const joined = planJourneys(withAssoc, {
      from: "BTH",
      to: "PAD",
      date: TUESDAY,
      departAfter: 600,
      limit: 1,
    });
    expect(joined[0]).toMatchObject({
      departure: 600,
      arrival: 680,
      changes: 0,
      legs: [
        { uid: "P90003", from: "BTH", to: "SWI" },
        { uid: "P90004", from: "SWI", to: "PAD", association: { category: "join", atCrs: "SWI" } },
      ],
    });

    // STP C cancellation removes the divide on 2027-01-12.
    const cancelled = await build({ mca: aaDivide + aaDivideCancel + baseMca + extraTrains });
    const afterCancel = planJourneys(cancelled, {
      from: "PAD",
      to: "SWI",
      date: TUESDAY,
      departAfter: 480,
      limit: 1,
    });
    expect(afterCancel[0]?.legs[0]?.uid).not.toBe("P90001");

    // Operating-only ('O') association does not permit passenger stay-on-board transfer.
    const operating = await build({ mca: aaOperatingOnly + baseMca + extraTrains });
    const afterOp = planJourneys(operating, {
      from: "PAD",
      to: "SWI",
      date: TUESDAY,
      departAfter: 480,
      limit: 1,
    });
    expect(afterOp[0]?.legs[0]?.uid).not.toBe("P90001");
  });

  // admits: algorithmic: RSPS5046 §5.11.1.3 both-end MCT summation, ALF priority/time-window selection, and cross-London Maltese Cross routeing interact end-to-end.
  test("plans cross-London multi-terminal journeys via .ALF Tube link with exact both-end MCT and + routeing", async () => {
    const base = seedFeeds();
    // Seed GWR train arrives PAD at 13:46 (826 min). PAD MCT=15, TUBE PAD->KGX=20, KGX MCT=15 => 50 min total (earliest KGX dep = 14:36 = 876 min).
    // Cross-London + .NFO through fare CDF(3899) -> EDB(9328).
    const nfoRow = fixedRow(67, {
      1: "R",
      2: "3899",
      6: "9328",
      10: "00000",
      18: "SOS",
      21: "O",
      22: "31122999",
      30: "01012026",
      38: "01012026",
      46: "N",
      47: "00024900",
      55: "00012450",
      65: "Y",
      66: "Y",
      67: "N",
    });

    // 14:35 (49 min gap) must be rejected; 14:36 (50 min exact) must be accepted!
    const tooTight = await build({
      mca: base.mca + makeKgxEdbSchedule("X14350", "1435", "1850"),
      nfo: nfoRow,
    });
    expect(
      planJourneys(tooTight, { from: "CDF", to: "EDB", date: TUESDAY, departAfter: 700, limit: 3 }),
    ).toEqual([]);

    const exact = await build({
      mca: base.mca + makeKgxEdbSchedule("X14360", "1436", "1855"),
      nfo: nfoRow,
    });
    const journeys = planJourneys(exact, {
      from: "CDF",
      to: "EDB",
      date: TUESDAY,
      departAfter: 700,
      limit: 3,
    });
    expect(journeys).toHaveLength(1);
    expect(journeys[0]).toMatchObject({
      departure: 710, // CDF 11:50
      arrival: 1135, // EDB 18:55
      changes: 1,
      legs: [
        { toc: "GW", from: "CDF", to: "PAD", arrival: 826 },
        { mode: "TUBE", from: "PAD", to: "KGX", departure: 841, arrival: 861 },
        { uid: "X14360", toc: "GR", from: "KGX", to: "EDB", departure: 876, arrival: 1135 },
      ],
    });

    // Optimize split on the cross-London journey: + NFO fare passes Maltese Cross check and prices the journey.
    const split = await Effect.runPromise(
      optimizeJourneySplit({ dataset: exact, journey: journeys[0]!, date: TUESDAY }),
    );
    expect(split).toMatchObject({
      throughPence: 24900,
      splitPence: 24900,
      bookingFeePence: 0,
      routeing: {
        permitted: true,
        crossLondonTransfer: true,
        malteseCrossRequired: true,
      },
    });

    // Without the cross-London (+) marker on the NFO fare, Maltese Cross check refuses the fare.
    const noCrossNfo = nfoRow.replace("YYN", "YNN");
    const noCrossDs = await build({
      mca: base.mca + makeKgxEdbSchedule("X14360", "1436", "1855"),
      nfo: noCrossNfo,
    });
    const noCrossSplit = await Effect.runPromise(
      optimizeJourneySplit({ dataset: noCrossDs, journey: journeys[0]!, date: TUESDAY }),
    );
    expect(noCrossSplit).toMatchObject({
      throughPence: null,
      splitPence: null,
      routeing: {
        permitted: false,
        reason: "missing_maltese_cross",
        crossLondonTransfer: true,
        malteseCrossRequired: true,
      },
    });

    // Priority & operating-hours selection: daytime picks TUBE (P=5, 20m); 02:00 falls back to TRANSFER (P=2, 30m).
    expect(resolveFixedLink(exact, "PAD", "KGX", TUESDAY, 600)).toMatchObject({
      mode: "TUBE",
      minutes: 20,
      priority: 5,
    });
    expect(resolveFixedLink(exact, "PAD", "KGX", TUESDAY, 120)).toMatchObject({
      mode: "TRANSFER",
      minutes: 30,
      priority: 2,
    });
  });
});
