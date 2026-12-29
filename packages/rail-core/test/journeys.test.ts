import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  buildRailDataset,
  findFares,
  planJourneys,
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
});
