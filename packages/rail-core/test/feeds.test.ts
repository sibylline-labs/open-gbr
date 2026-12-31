import { pence } from "@open-gbr/rail-core";
import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  parseEasements,
  parseFixedLinks,
  parseFlows,
  parseNonDerivableFareOverrides,
  parsePermittedRoutes,
  parseRailcardMinimumFares,
  parseRestrictions,
  parseRouteingStations,
  parseTimetable,
  toIsoDate,
} from "../src/index.ts";

const day = (iso: string) => toIsoDate(iso)!;

/** Places each text at its 1-based column, as the RSPS specs number them. */
function row(width: number, cells: Readonly<Record<number, string>>): string {
  let line = "";
  for (const [column, text] of Object.entries(cells)) line = line.padEnd(Number(column) - 1) + text;
  return line.padEnd(width);
}

const file = (...lines: readonly string[]) => lines.map((line) => `${line}\r\n`).join("");

describe("RSPS5046 timetable", () => {
  const SLEEPER = [
    row(80, { 1: "BSNC045612605182612071000000", 30: "PXZ1M11", 80: "P" }),
    row(80, { 1: "BX", 12: "CSY" }),
    row(80, { 1: "LOGLGC    2340 23401", 30: "TB" }),
    row(80, { 1: "LICARLILE 0143 0145      00000145", 34: "4", 43: "U" }),
    row(80, { 1: "LIPRST              0220H00000000" }),
    row(80, { 1: "LIWATFDJ  0640 0641      06400000", 34: "7", 43: "D" }),
    row(80, { 1: "LTEUSTON  0715 07151", 26: "TF" }),
  ];

  // admits: boundary-io: overnight times and pick-up/set-down codes are positional text no type can check.
  test("carries an overnight train past midnight and honours pick-up and set-down calls", async () => {
    const { schedules } = await Effect.runPromise(parseTimetable(file(...SLEEPER)));
    expect(schedules).toHaveLength(1);
    expect(schedules[0]).toMatchObject({ uid: "C04561", stp: "P", toc: "CS", headcode: "1M11" });
    const calls = schedules[0]!.calls.map(({ tiploc, arrival, departure, canBoard, canAlight }) => [
      tiploc,
      arrival,
      departure,
      canBoard,
      canAlight,
    ]);
    expect(calls).toEqual([
      ["GLGC", null, 1420, true, false],
      ["CARLILE", null, 1545, true, false],
      ["PRST", null, null, false, false],
      ["WATFDJ", 1840, null, false, true],
      ["EUSTON", 1875, null, false, true],
    ]);
  });

  // admits: boundary-io: a feed cut off mid-train must fail with its line, not lose the train.
  test("refuses a schedule with no terminating location", async () => {
    const error = await Effect.runPromise(Effect.flip(parseTimetable(file(...SLEEPER.slice(0, -1)))));
    expect(error).toMatchObject({ _tag: "FeedParseError", line: 6, field: "terminating location" });
  });

  // admits: boundary-io: RSPS5046 AA association columns, date indicators, and blank STP C/O overrides are positional CIF text.
  test("parses AA join, divide, operating, and blank-override STP cancellation records", async () => {
    const aaJoin = row(80, {
      1: "AAN",
      4: "P10001",
      10: "P10002",
      16: "261213",
      22: "270515",
      28: "1111100",
      35: "JJS",
      38: "DIDCOTP",
      47: "TP",
      80: "P",
    });
    const aaDivideNextDay = row(80, {
      1: "AAN",
      4: "C04561",
      10: "C04562",
      16: "260518",
      22: "261207",
      28: "1000000",
      35: "VVN",
      38: "CARLILE",
      45: " 2",
      47: "TP",
      80: "P",
    });
    const aaOperatingNext = row(80, {
      1: "AAN",
      4: "P20001",
      10: "P20002",
      16: "261213",
      22: "270515",
      28: "1111100",
      35: "NPS",
      38: "PADTON ",
      47: "TO",
      80: "P",
    });
    // RSPS5046 §5.5.8.2 allows blank category/dateIndicator/type on STP C cancellations & O overlays.
    const aaCancelBlank = row(80, {
      1: "AAN",
      4: "P10001",
      10: "P10002",
      16: "270112",
      22: "270112",
      28: "0100000",
      38: "DIDCOTP",
      47: "T ",
      80: "C",
    });

    const parsed = await Effect.runPromise(
      parseTimetable(file(aaJoin, aaDivideNextDay, aaOperatingNext, aaCancelBlank)),
    );
    expect(parsed.associations).toEqual([
      {
        baseUid: "P10001",
        assocUid: "P10002",
        runsFrom: day("2026-12-13"),
        runsTo: day("2027-05-15"),
        daysRun: "1111100",
        category: "join",
        dateIndicator: "same",
        location: "DIDCOTP",
        baseSuffix: null,
        assocSuffix: null,
        passenger: true,
        stp: "P",
      },
      {
        baseUid: "C04561",
        assocUid: "C04562",
        runsFrom: day("2026-05-18"),
        runsTo: day("2026-12-07"),
        daysRun: "1000000",
        category: "divide",
        dateIndicator: "next",
        location: "CARLILE",
        baseSuffix: null,
        assocSuffix: "2",
        passenger: true,
        stp: "P",
      },
      {
        baseUid: "P20001",
        assocUid: "P20002",
        runsFrom: day("2026-12-13"),
        runsTo: day("2027-05-15"),
        daysRun: "1111100",
        category: "next",
        dateIndicator: "same",
        location: "PADTON",
        baseSuffix: null,
        assocSuffix: null,
        passenger: false,
        stp: "P",
      },
      {
        baseUid: "P10001",
        assocUid: "P10002",
        runsFrom: day("2027-01-12"),
        runsTo: day("2027-01-12"),
        daysRun: "0100000",
        category: null,
        dateIndicator: null,
        location: "DIDCOTP",
        baseSuffix: null,
        assocSuffix: null,
        passenger: false,
        stp: "C",
      },
    ]);

    const badTx = await Effect.runPromise(
      Effect.flip(parseTimetable(file(aaJoin.replace("AAN", "AAD")))),
    );
    expect(badTx).toMatchObject({ _tag: "FeedParseError", line: 1, field: "transaction type" });
  });

  // admits: boundary-io: RSPS5046 .ALF comma-separated key=value fields, out-of-order optionals, and dd/mm/yyyy dates require runtime parsing.
  test("parses .ALF additional fixed links and refuses malformed records", async () => {
    const alfText = file(
      "/!! Start of file",
      "/!! Records: 0000003",
      "M=TUBE,O=EUS,D=LST,T=13,S=0530,E=2359,P=4,R=1111110",
      "M=METRO,O=MAN,D=MCV,T=8,S=0001,E=2400,P=5,F=07/01/2027,U=28/02/2027",
      "M=TRANSFER,O=PAD,D=KGX,T=30,S=0000,E=0529,P=2,R=1111111,F=01/01/2027",
      "/!! End of file (3 records) (09/01/2027)",
    );
    const links = await Effect.runPromise(parseFixedLinks(alfText));
    expect(links).toEqual([
      {
        mode: "TUBE",
        from: "EUS",
        to: "LST",
        minutes: 13,
        startMinutes: 330,
        endMinutes: 1439,
        priority: 4,
        fromDate: null,
        toDate: null,
        daysRun: "1111110",
      },
      {
        mode: "METRO",
        from: "MAN",
        to: "MCV",
        minutes: 8,
        startMinutes: 1,
        endMinutes: 1440,
        priority: 5,
        fromDate: day("2027-01-07"),
        toDate: day("2027-02-28"),
        daysRun: "1111111",
      },
      {
        mode: "TRANSFER",
        from: "PAD",
        to: "KGX",
        minutes: 30,
        startMinutes: 0,
        endMinutes: 329,
        priority: 2,
        fromDate: day("2027-01-01"),
        toDate: null,
        daysRun: "1111111",
      },
    ]);

    const badMode = await Effect.runPromise(
      Effect.flip(parseFixedLinks("M=HELI,O=PAD,D=KGX,T=5,S=0000,E=2359,P=5\r\n")),
    );
    expect(badMode).toMatchObject({ _tag: "FeedParseError", field: "mode" });

    const badPriority = await Effect.runPromise(
      Effect.flip(parseFixedLinks("M=TUBE,O=PAD,D=KGX,T=20,S=0530,E=2359,P=9\r\n")),
    );
    expect(badPriority).toMatchObject({ _tag: "FeedParseError", field: "priority" });

    const badDate = await Effect.runPromise(
      Effect.flip(parseFixedLinks("M=WALK,O=KGX,D=EUS,T=12,S=0000,E=2359,P=5,F=31/02/2027\r\n")),
    );
    expect(badDate).toMatchObject({ _tag: "FeedParseError", field: "start date" });
  });
});

describe("RSPS5045 fares", () => {
  const FLOW = "RF1072389900000000AS3112299901042025GWR00N0000001";

  // admits: boundary-io: the pence field is digits at fixed columns, and must never pass through a float.
  test("reads fares as integer pence with their restriction code", async () => {
    const { flows, fares } = await Effect.runPromise(
      parseFlows(file("/!! Start of file", FLOW, "RT0000001SVS00008150WW", "RT0000001SDS00014950  ")),
    );
    expect(flows[0]).toMatchObject({ origin: "1072", destination: "3899", reversible: false });
    expect(fares).toEqual([
      { flowId: "0000001", ticketCode: "SVS", pence: pence(8150), restrictionCode: "WW" },
      { flowId: "0000001", ticketCode: "SDS", pence: pence(14950), restrictionCode: null },
    ]);
  });

  // admits: boundary-io: a changes-only or truncated file would otherwise load as a complete one.
  test("refuses changes-only records and files shorter than they declare", async () => {
    const changes = await Effect.runPromise(Effect.flip(parseFlows(file(FLOW.replace("R", "I")))));
    expect(changes).toMatchObject({ line: 1, field: "update marker" });
    const cut = await Effect.runPromise(Effect.flip(parseFlows(file("/!! Records: 0000002", FLOW))));
    expect(cut).toMatchObject({ field: "record count" });
  });

  // admits: boundary-io: restriction rows share one file and are told apart by column only.
  test("reads restriction headers, time bands and railcard minimum fares", async () => {
    const rules = await Effect.runPromise(
      parseRestrictions(
        file(
          "RRDC0203202531122999",
          row(139, { 1: "RRHC9I", 7: "OFF-PEAK", 37: "NO DEP FROM EUS PRE 0926", 137: "NNY" }),
          "RTRC9I0001O00000925DEUST N",
          "RTDC9I0001O01011231YYYYNNN",
          "RSRC9IC12345ONN",
        ),
      ),
    );
    expect(rules.restrictions[0]).toMatchObject({ code: "9I", changesAllowed: true });
    expect(rules.times[0]).toMatchObject({
      direction: "outward",
      fromMinutes: 0,
      toMinutes: 565,
      appliesTo: "departure",
      crs: "EUS",
      minimumFareOnly: false,
    });
    expect(rules.timeDateBands[0]!.days).toBe("YYYYNNN");
    expect(rules.ignored).toEqual({ SR: 1 });
    const minimums = await Effect.runPromise(
      parseRailcardMinimumFares("YNGSVS311229990103202500001200\n"),
    );
    expect(minimums[0]).toMatchObject({ railcardCode: "YNG", pence: pence(1200) });
  });

  // admits: boundary-io: RSPS5045 .NFO 67-char positional columns, 99999999 unavailable sentinel, and composite Y/N flags are fixed-width text.
  test("parses .NFO non-derivable fare overrides with 99999999 sentinel and refuses non-refresh rows", async () => {
    const nfoAdultCrossLondon = row(67, {
      1: "R",
      2: "3899",
      6: "9328",
      10: "00000",
      15: "   ",
      18: "SOS",
      21: "O",
      22: "31122999",
      30: "01042025",
      38: "01042025",
      46: "N",
      47: "00024900",
      55: "00012450",
      63: "WW",
      65: "Y",
      66: "Y",
      67: "N",
    });
    const nfoChildOnlyRailcard = row(67, {
      1: "R",
      2: "1072",
      6: "3149",
      10: "00000",
      15: "YNG",
      18: "SDS",
      21: "N",
      22: "31122999",
      30: "01042025",
      46: "N",
      47: "99999999",
      55: "00001600",
      63: "  ",
      65: "N",
      66: "N",
      67: "Y",
    });
    const parsed = await Effect.runPromise(
      parseNonDerivableFareOverrides(
        file("/!! Start of file", "/!! Records: 0000002", nfoAdultCrossLondon, nfoChildOnlyRailcard),
      ),
    );
    expect(parsed).toEqual([
      {
        origin: "3899",
        destination: "9328",
        routeCode: "00000",
        railcardCode: null,
        ticketCode: "SOS",
        recordType: "O",
        to: day("2999-12-31"),
        from: day("2025-04-01"),
        quoteDate: day("2025-04-01"),
        suppressed: false,
        adultPence: pence(24900),
        childPence: pence(12450),
        restrictionCode: "WW",
        composite: true,
        crossLondon: true,
        privateSettlement: false,
      },
      {
        origin: "1072",
        destination: "3149",
        routeCode: "00000",
        railcardCode: "YNG",
        ticketCode: "SDS",
        recordType: "N",
        to: day("2999-12-31"),
        from: day("2025-04-01"),
        quoteDate: null,
        suppressed: false,
        adultPence: null,
        childPence: pence(1600),
        restrictionCode: null,
        composite: false,
        crossLondon: false,
        privateSettlement: true,
      },
    ]);

    const badMarker = await Effect.runPromise(
      Effect.flip(parseNonDerivableFareOverrides(file(nfoAdultCrossLondon.replace(/^R/, "A")))),
    );
    expect(badMarker).toMatchObject({ _tag: "FeedParseError", line: 1, field: "update marker" });
  });
});

describe("RSPS5047 routeing guide", () => {
  // admits: boundary-io: the rows are the examples printed in the specification.
  test("reads routeing points, permitted map sequences and a split-record easement", async () => {
    const stations = await Effect.runPromise(
      parseRouteingStations("ABW,DFD,G17,G01,,\nABD,,,,,\nSVG,CBG,FPK,PBO,,G28\n"),
    );
    expect(stations.map(({ routeingPoints }) => routeingPoints.length)).toEqual([3, 0, 3]);
    expect(stations[2]!.group).toBe("G28");

    const routes = await Effect.runPromise(
      parsePermittedRoutes("/ Bedford to Aberdeen\nBDM,ABD,LO\nBDM,ABD,MM,PS,LM\n"),
    );
    expect(routes.map(({ maps }) => maps)).toEqual([["LO"], ["MM", "PS", "LM"]]);

    const [easement] = await Effect.runPromise(
      parseEasements(
        "D,000509,2,VT\nE,000509,01012000,31122999,000001,3,1,1,YYYYYYY,,\nL,000509,NRW,1\nL,000509,LGD,2\nX,000509,2,SR\n",
      ),
    );
    expect(easement).toMatchObject({
      positive: true,
      category: "local",
      window: null,
      locations: [
        { crs: "NRW", role: "applicable" },
        { crs: "LGD", role: "origin" },
      ],
      appliesTo: [{ kind: "toc", code: "VT" }],
      except: [{ kind: "toc", code: "SR" }],
    });
  });
});
