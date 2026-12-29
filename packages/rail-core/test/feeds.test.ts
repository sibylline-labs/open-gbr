import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  parseEasements,
  parseFlows,
  parsePermittedRoutes,
  parseRailcardMinimumFares,
  parseRestrictions,
  parseRouteingStations,
  parseTimetable,
  type Pence,
} from "../src/index.ts";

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
      { flowId: "0000001", ticketCode: "SVS", pence: 8150 as Pence, restrictionCode: "WW" },
      { flowId: "0000001", ticketCode: "SDS", pence: 14950 as Pence, restrictionCode: null },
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
    expect(minimums[0]).toMatchObject({ railcardCode: "YNG", pence: 1200 as Pence });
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
