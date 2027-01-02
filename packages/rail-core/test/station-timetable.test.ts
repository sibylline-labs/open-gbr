import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import {
  STATION_TIMETABLE_MANIFEST_KEY,
  STATION_TIMETABLE_SCHEMA_VERSION,
  createStationTimetablePlanner,
  loadDayTrips,
  encodeBitmaskBase36,
  evaluatePublishedJourneyWithModelFares,
  getGbStation,
  memoryStationTimetableStore,
  mergeStationPairs,
  stationsOf,
  toIsoDate,
  type Journey,
  type StationShardTripWire,
  type StationTimetableManifest,
} from "../src/index.ts";

function makeManifest(overrides: Partial<StationTimetableManifest> = {}): StationTimetableManifest {
  return {
    schemaVersion: STATION_TIMETABLE_SCHEMA_VERSION,
    feedVersion: "RJTTF066.ZIP",
    builtAt: "2026-12-30T13:00:00.000Z",
    validFrom: "2026-12-30",
    validTo: "2027-01-05",
    horizonDays: 7,
    stationCount: 4,
    tripCount: 3,
    shardedStations: ["WAT"],
    ...overrides,
  };
}

describe("station-indexed published timetable planner", () => {
  // admits: algorithmic: verifies direct, 1-change cross-London Tube transfer, active-date bitmask filtering, gzip decompression, and Pareto pruning of marginal 1-change trips over direct trains.
  test("plans direct and cross-London connecting journeys from gzipped station shards", async () => {
    const day0Bit = encodeBitmaskBase36(1n << 0n); // 2026-12-30 (Wed, dow=2)
    const day1Bit = encodeBitmaskBase36(1n << 1n); // 2026-12-31

    const ahtToWatDirect: StationShardTripWire = [
      "Q44386",
      "SW",
      0,
      day0Bit,
      [
        ["AHT", 1204, 1204, "1", 1, 0],
        ["WOK", 1222, 1224, "2", 1, 1],
        ["CLJ", 1249, 1250, "9", 1, 1],
        ["WAT", 1258, 1258, "12", 0, 1],
      ],
    ];
    // Faster by only 6 minutes if changing at Woking -> must be pruned in favour of staying on direct train
    const wokFastToWat: StationShardTripWire = [
      "Q99999",
      "SW",
      0,
      day0Bit,
      [
        ["WOK", 1230, 1230, "1", 1, 0],
        ["WAT", 1252, 1252, "5", 0, 1],
      ],
    ];
    // LNER train from KGX -> EDB connecting via WAT -> Tube -> KGX
    const kgxToEdb: StationShardTripWire = [
      "C12345",
      "GR",
      0,
      day0Bit,
      [
        ["KGX", 1320, 1320, "4", 1, 0],
        ["YRK", 1435, 1437, "3", 1, 1],
        ["EDB", 1590, 1590, "2", 0, 1],
      ],
    ];
    // Inactive on 2026-12-30 (runs only on 2026-12-31)
    const tomorrowOnly: StationShardTripWire = [
      "Q00001",
      "SW",
      0,
      day1Bit,
      [
        ["AHT", 1210, 1210, "1", 1, 0],
        ["WAT", 1255, 1255, "10", 0, 1],
      ],
    ];

    const entries = new Map<string, string | Uint8Array>([
      [STATION_TIMETABLE_MANIFEST_KEY, JSON.stringify(makeManifest())],
      [
        "timetable/s/AHT.json.gz",
        Bun.gzipSync(Buffer.from(JSON.stringify([ahtToWatDirect, tomorrowOnly]), "utf8")),
      ],
      [
        "timetable/s/WAT-d2.json.gz",
        Bun.gzipSync(Buffer.from(JSON.stringify([ahtToWatDirect, wokFastToWat, tomorrowOnly]), "utf8")),
      ],
      [
        "timetable/s/EDB.json.gz",
        Bun.gzipSync(Buffer.from(JSON.stringify([kgxToEdb]), "utf8")),
      ],
    ]);

    const planner = createStationTimetablePlanner(memoryStationTimetableStore(entries));
    const date = toIsoDate("2026-12-30")!;

    // 1. Direct AHT -> WAT: returns SWR direct train, prunes marginal Woking change, ignores tomorrow-only train
    const direct = await Effect.runPromise(
      planner.planJourneys({ from: "AHT", to: "WAT", date, departAfter: 1200, limit: 5 }),
    );
    expect(direct).not.toBeNull();
    expect(direct!.journeys).toHaveLength(1);
    expect(direct!.journeys[0]!.changes).toBe(0);
    expect(direct!.journeys[0]!.legs[0]!.toc).toBe("SW");
    expect(direct!.journeys[0]!.legs[0]!.uid).toBe("Q44386");
    expect(direct!.journeys[0]!.legs[0]!.calls.map((c) => c.crs)).toEqual(["AHT", "WOK", "CLJ", "WAT"]);

    // 2. Cross-London AHT -> EDB: SWR to WAT + Tube WAT->KGX + LNER to EDB
    const crossLondon = await Effect.runPromise(
      planner.planJourneys({ from: "AHT", to: "EDB", date, departAfter: 1200, limit: 5 }),
    );
    expect(crossLondon).not.toBeNull();
    expect(crossLondon!.journeys).toHaveLength(1);
    const j = crossLondon!.journeys[0]!;
    expect(j.changes).toBe(1);
    expect(j.legs.map((l) => `${l.from}->${l.to}:${l.mode ?? l.toc}`)).toEqual([
      "AHT->WAT:SW",
      "WAT->KGX:TUBE",
      "KGX->EDB:GR",
    ]);

    // 3. Date outside horizon returns null so caller can fall back cleanly
    const outOfWindow = await Effect.runPromise(
      planner.planJourneys({
        from: "AHT",
        to: "WAT",
        date: toIsoDate("2027-06-01")!,
        departAfter: 600,
        limit: 5,
      }),
    );
    expect(outOfWindow).toBeNull();
  });

  // admits: security: empty store returns null for local dev fallback while a corrupt manifest fails closed with 503 StationTimetableError.
  test("returns null on empty store and fails closed 503 on corrupt manifest", async () => {
    const empty = createStationTimetablePlanner(memoryStationTimetableStore(new Map()));
    const emptyResult = await Effect.runPromise(
      empty.planJourneys({
        from: "AHT",
        to: "WAT",
        date: toIsoDate("2026-12-30")!,
        departAfter: 600,
        limit: 5,
      }),
    );
    expect(emptyResult).toBeNull();

    const corrupt = createStationTimetablePlanner(
      memoryStationTimetableStore(new Map([[STATION_TIMETABLE_MANIFEST_KEY, "{not-valid-json"]])),
    );
    const failed = await Effect.runPromise(
      Effect.result(
        corrupt.planJourneys({
          from: "AHT",
          to: "WAT",
          date: toIsoDate("2026-12-30")!,
          departAfter: 600,
          limit: 5,
        }),
      ),
    );
    expect(Result.isFailure(failed)).toBe(true);
    if (Result.isFailure(failed)) {
      expect(failed.failure.httpStatus).toBe(503);
    }
  });
});

const mask = (days: readonly number[]) => encodeBitmaskBase36(days.reduce((bits, day) => bits | (1n << BigInt(day)), 0n));
const service = (uid: string, toc: string, bits: string, calls: readonly (readonly [crs: string, minute: number])[], isBus: 0 | 1 = 0): StationShardTripWire => [
  uid,
  toc,
  isBus,
  bits,
  calls.map(([crs, minute], i) => [crs, minute, minute, null, i === calls.length - 1 ? 0 : 1, i === 0 ? 0 : 1]),
];
const priceFromPad = (legs: Journey["legs"], changes: number) =>
  Effect.runPromise(
    evaluatePublishedJourneyWithModelFares({
      journey: { departure: legs[0]!.departure, arrival: legs.at(-1)!.arrival, changes, legs },
      from: getGbStation("PAD")!,
      to: getGbStation("BGN")!,
      date: toIsoDate("2027-01-01")!,
      passengers: { adults: 1, children: 0, railcards: [] },
    }),
  );

/**
 * Paddington shut for a day: its long-distance trains leave from Euston, South Western still runs to Reading,
 * and only the Elizabeth line serves Paddington itself. Every other Friday the same trains use Paddington.
 */
describe("a terminal whose trains leave from another one", () => {
  const SHUT = 2;
  const FRIDAYS = [2, 9, 16, 23, 30, 37, 44];
  const shut = mask([SHUT]);
  const open = mask(FRIDAYS.filter((day) => day !== SHUT));
  const trips = [
    service("EAST1", "XR", shut, [["PAD", 577], ["LST", 587]]),
    service("EAST2", "XR", shut, [["PAD", 1230], ["LST", 1240]]),
    service("WEST1", "XR", shut, [["LST", 792], ["PAD", 803]]),
    service("DOWN1", "GW", shut, [["EUS", 636], ["SWI", 740], ["CDF", 810], ["BGN", 837]]),
    ...[696, 756, 816, 876, 936].map((minute, i) => service(`HOUR${i}`, "GW", shut, [["EUS", minute], ["BGN", minute + 201]])),
    service("DOWN2", "GW", shut, [["EUS", 1252], ["SWI", 1390]]),
    service("LOCAL", "GW", shut, [["RDG", 1399], ["SWI", 1441], ["BGN", 1518]]),
    service("SOUTH", "SW", shut, [["WAT", 1299], ["RDG", 1383]]),
    service("UP001", "GW", shut, [["BGN", 535], ["SWI", 630], ["EUS", 744]]),
    service("USUAL", "GW", open, [["PAD", 648], ["SWI", 700], ["BGN", 778]]),
    service("USUP1", "GW", open, [["BGN", 540], ["SWI", 620], ["PAD", 672]]),
    service("STRAY", "GW", mask([9]), [["EUS", 900], ["BGN", 1090]]),
    service("NORTH", "GR", mask(FRIDAYS), [["KGX", 600], ["YRK", 710], ["EDB", 860]]),
    service("NORT2", "GR", mask(FRIDAYS), [["KGX", 660], ["EDB", 920]]),
    service("WCOAS", "VT", mask(FRIDAYS), [["EUS", 645], ["EDB", 910]]),
    service("COACH", "GW", shut, [["DID", 600], ["SWI", 650]], 1),
  ];
  const stations = new Set(trips.flatMap(([, , , , calls]) => calls.map(([crs]) => crs)));
  const files = new Map<string, string | Uint8Array>([
    [STATION_TIMETABLE_MANIFEST_KEY, JSON.stringify(makeManifest({ shardedStations: [], validTo: "2027-02-16", horizonDays: 49 }))],
    ...[...stations].map((crs): [string, Uint8Array] => [
      `timetable/s/${crs}.json.gz`,
      Bun.gzipSync(JSON.stringify(trips.filter(([, , , , calls]) => calls.some(([at]) => at === crs)))),
    ]),
  ]);
  const plan = async (from: string, to: string, departAfter: number, limit = 5, date = "2027-01-01") => {
    const read: string[] = [];
    const store = memoryStationTimetableStore(files);
    const planner = createStationTimetablePlanner({ ...store, getBytes: (key) => (read.push(key), store.getBytes(key)) });
    const result = await Effect.runPromise(planner.planJourneys({ from, to, date: toIsoDate(date)!, departAfter, limit }));
    return { ...result!, read: read.map((key) => key.slice("timetable/s/".length, -".json.gz".length)) };
  };
  const shape = ({ journeys }: Awaited<ReturnType<typeof plan>>) =>
    journeys.map(({ departure, arrival, changes, legs }) => [
      departure,
      arrival,
      changes,
      legs.map((leg) => `${leg.from}-${leg.to}:${leg.mode ?? leg.toc}`).join(" "),
    ]);

  // admits: algorithmic: whether the link beats riding away to Liverpool Street and back depends on the times and on how changes are counted.
  test("starts with the link to the other terminal, not with a loop through a third one", async () => {
    const found = await plan("PAD", "BGN", 480);
    // 18 minutes by Tube and 15 to change at Euston, for the 10:36.
    expect(shape(found).slice(0, 1)).toEqual([[603, 837, 1, "PAD-EUS:TUBE EUS-BGN:GW"]]);
    expect(shape(found).filter(([, , , legs]) => String(legs).includes("LST"))).toEqual([]);
    expect(found.diversions).toEqual([{ end: "origin", asked: "PAD", used: expect.arrayContaining(["EUS"]), usuallyDirect: true }]);
  });

  // admits: algorithmic: the sale prices the journey again with a limit of one, and must find the train the passenger chose.
  test("finds a link and a change when no direct train is left, and finds the same one when asked for only one", async () => {
    const found = await plan("PAD", "BGN", 1218);
    // The Waterloo train leaves later than the Euston one and arrives with it.
    expect(shape(found)).toEqual([[1264, 1518, 2, "PAD-WAT:TUBE WAT-RDG:SW RDG-BGN:GW"]]);
    expect(shape(await plan("PAD", "BGN", 1264, 1))).toEqual(shape(found));
    const direct = await plan("PAD", "BGN", 480);
    for (const [i, journey] of direct.journeys.entries()) {
      expect(shape(await plan("PAD", "BGN", journey.departure, 1))).toEqual([shape(direct)[i]!]);
    }
  });

  // admits: algorithmic: the far end has its own arithmetic: the change comes before the link and the arrival after it.
  test("ends with the link when trains arrive at another terminal", async () => {
    const found = await plan("BGN", "PAD", 480);
    expect(shape(found)).toEqual([[535, 777, 1, "BGN-EUS:GW EUS-PAD:TUBE"]]);
    expect(found.diversions).toEqual([{ end: "destination", asked: "PAD", used: ["EUS"], usuallyDirect: true }]);
  });

  // admits: boundary-io: reading every terminal's file for an ordinary search would cost the Worker its memory.
  test("reads two files for a route with its own trains, and leaves its results alone", async () => {
    const found = await plan("KGX", "EDB", 480, 2);
    expect(shape(found).map(([, , , legs]) => legs)).toEqual(["KGX-EDB:GR", "KGX-EDB:GR"]);
    expect(found.diversions).toEqual([]);
    expect(found.read.toSorted()).toEqual(["EDB", "KGX"]);
  });

  // admits: algorithmic: one stray train on another date is not proof that trains usually run, so the page must not call it a diversion.
  test("calls it a diversion only when the asked terminal has direct trains on most such days", async () => {
    const found = await plan("EUS", "BGN", 480, 5, "2027-01-08");
    expect(shape(found)).toEqual([[615, 778, 1, "EUS-PAD:TUBE PAD-BGN:GW"], [900, 1090, 0, "EUS-BGN:GW"]]);
    expect((await plan("EUS", "BGN", 480, 5, "2027-01-15")).diversions).toEqual([{ end: "origin", asked: "EUS", used: ["PAD"], usuallyDirect: false }]);
  });

  // admits: algorithmic: the page offers this train by name, so it must be the last of the day and say where it leaves from.
  test("names the last journey of the day once none is left", async () => {
    const found = await plan("PAD", "BGN", 1300);
    expect(found.journeys).toEqual([]);
    expect(found.latest?.legs.find(({ toc }) => toc !== null)).toMatchObject({ from: "WAT", departure: 1299 });
  });

  // admits: algorithmic: a ticket to or from London is good at any of its terminals, so the Tube at the start must not be priced as a crossing.
  test("prices a diverted journey as the same ticket on the train it replaces", async () => {
    const [diverted] = (await plan("PAD", "BGN", 480)).journeys;
    const train = diverted!.legs[1]!;
    const through = { ...train, from: "PAD", calls: train.calls.map((call, i) => (i === 0 ? { ...call, crs: "PAD" } : call)) };
    const [linked, direct] = await Promise.all([priceFromPad(diverted!.legs, 1), priceFromPad([through], 0)]);
    expect(linked.splitTicket).toEqual(direct.splitTicket);
    expect(linked.journey).toEqual(diverted!);
  });

  const cities = async (from: string, to: string, departAfter: number) => {
    const read: string[] = [];
    const store = memoryStationTimetableStore(files);
    const planner = createStationTimetablePlanner({ ...store, getBytes: (key) => (read.push(key), store.getBytes(key)) });
    const date = toIsoDate("2027-01-01")!;
    const pairs = await Effect.runPromise(planner.stationPairs({ from: stationsOf(from), to: stationsOf(to), date, departAfter }));
    const found = [];
    for (const pair of pairs!) found.push(...(await Effect.runPromise(planner.planJourneys({ ...pair, date, departAfter, limit: 5 })))!.journeys);
    return { pairs: pairs!.map((pair) => `${pair.from}-${pair.to}`), legs: shape({ journeys: found } as never).map(([, , , legs]) => legs), reads: read.length };
  };

  // admits: algorithmic: the open terminal is worked out from which trains run that day, so the passenger need not know that Paddington is shut.
  test("searches a city from the terminal that is open", async () => {
    const day = await cities("GRP:LONDON", "BGN", 480);
    expect(day.pairs[0]).toBe("EUS-BGN");
    expect(day.legs).toContain("EUS-BGN:GW");
    expect(day.legs.filter((legs) => String(legs).includes("TUBE"))).toEqual([]);
    // No direct train is left, so both ways through an interchange are found.
    const night = await cities("GRP:LONDON", "BGN", 1218);
    expect(night.legs).toEqual(expect.arrayContaining(["WAT-RDG:SW RDG-BGN:GW", "EUS-SWI:GW SWI-BGN:GW"]));
    expect((await cities("BGN", "GRP:LONDON", 480)).legs).toContain("BGN-EUS:GW");
  });

  // admits: algorithmic: a coach standing in for a train has to stay in the plan and be told apart from one.
  test("keeps a rail replacement bus and marks it", async () => {
    expect(shape(await plan("DID", "BGN", 480))).toEqual([[600, 837, 1, "DID-SWI:BUS SWI-BGN:GW"]]);
  });
});

const journeyShapes = (journeys: readonly Journey[]) =>
  journeys.map(({ departure, arrival, legs }) => [departure, arrival, legs.map((l) => `${l.from}-${l.to}:${l.mode ?? l.toc}`).join(" ")]);

describe("Tube operating hours across planner transfer paths", () => {
  // 2027-01-01 is Friday (day 0), 2027-01-03 is Sunday (day 2).
  const fri = mask([0]);
  const sun = mask([2]);
  const trips = [
    // Daytime BGN -> RDG -> WAT -> PAD (Tube at 20:15 Fri) — valid.
    service("DAY1", "GW", fri, [["BGN", 1000], ["RDG", 1120]]),
    service("DAY2", "SW", fri, [["RDG", 1140], ["WAT", 1200]]),
    // Live Jan-01 shape: BGN 19:53 -> RDG 21:55 -> WAT 00:19+1 -> PAD 00:54+1 (Tube dep 00:34 Sat) — shut.
    service("LATE1", "GW", fri, [["BGN", 1193], ["RDG", 1315]]),
    service("LATE2", "SW", fri, [["RDG", 1374], ["WAT", 1459]]),
    // Mid-journey late transfer at WAT: AHT -> WAT arrives 23:50 (Tube dep 00:05 Sat) — shut.
    service("MID_IN", "SW", fri, [["AHT", 1390], ["WAT", 1430]]),
    service("MID_OUT_KGX", "GR", fri, [["KGX", 1490], ["EDB", 1740]]),
    // Mid-journey overnight WALK: STP -> EUS (9m) stays available 24h.
    service("WALK_IN", "EM", fri, [["LEI", 1390], ["STP", 1430]]),
    service("WALK_OUT", "VT", fri, [["EUS", 1480], ["MAN", 1605]]),
    // Sunday early origin transfer: PAD -> EUS (18m) + EUS MCT (15m) = 33m before train.
    service("SUN_EARLY", "GW", sun, [["EUS", 440], ["BGN", 640]]), // Tube would depart 06:47 Sun (shut)
    service("SUN_OPEN", "GW", sun, [["EUS", 455], ["BGN", 655]]), // Tube departs 07:02 Sun (open)
  ];
  const stations = new Set(trips.flatMap(([, , , , calls]) => calls.map(([crs]) => crs)));
  const files = new Map<string, string | Uint8Array>([
    [STATION_TIMETABLE_MANIFEST_KEY, JSON.stringify(makeManifest({ validFrom: "2027-01-01", validTo: "2027-01-07", horizonDays: 7, shardedStations: [] }))],
    ...[...stations].map((crs): [string, Uint8Array] => [
      `timetable/s/${crs}.json.gz`,
      Bun.gzipSync(JSON.stringify(trips.filter(([, , , , calls]) => calls.some(([at]) => at === crs)))),
    ]),
  ]);
  const planner = createStationTimetablePlanner(memoryStationTimetableStore(files));

  // admits: integration: reproduces Jan-01 late BGN->PAD arriving 00:54+1 via WAT->PAD Tube, ensuring reversed end-link hours block the shut Tube and latest falls back to an open journey.
  test("excludes shut post-midnight WAT->PAD Tube on Jan-01 late BGN->PAD and falls back latest to open Tube", async () => {
    const result = (await Effect.runPromise(
      planner.planJourneys({ from: "BGN", to: "PAD", date: toIsoDate("2027-01-01")!, departAfter: 1140, limit: 5 }),
    ))!;
    expect(result.journeys).toEqual([]);
    expect(result.latest).toBeDefined();
    expect(journeyShapes([result.latest!])).toEqual([[1000, 1235, "BGN-RDG:GW RDG-WAT:SW WAT-PAD:TUBE"]]);
  });

  // admits: algorithmic: verifies mid-journey shut Tube transfers are dropped while 24h walking links remain active overnight, and early Sunday origin Tube links wait until 07:00.
  test("drops shut mid-journey and early-Sunday origin Tube links while keeping 24h WALK links open", async () => {
    const midTube = (await Effect.runPromise(
      planner.planJourneys({ from: "AHT", to: "EDB", date: toIsoDate("2027-01-01")!, departAfter: 1380, limit: 5 }),
    ))!;
    expect(midTube.journeys).toEqual([]);

    const midWalk = (await Effect.runPromise(
      planner.planJourneys({ from: "LEI", to: "MAN", date: toIsoDate("2027-01-01")!, departAfter: 1380, limit: 5 }),
    ))!;
    expect(journeyShapes(midWalk.journeys)).toEqual([[1390, 1605, "LEI-STP:EM STP-EUS:WALK EUS-MAN:VT"]]);

    const sunOrigin = (await Effect.runPromise(
      planner.planJourneys({ from: "PAD", to: "BGN", date: toIsoDate("2027-01-03")!, departAfter: 360, limit: 5 }),
    ))!;
    expect(journeyShapes(sunOrigin.journeys)).toEqual([[422, 655, "PAD-EUS:TUBE EUS-BGN:GW"]]);
  });
});

const trip = (uid: string, bits: string, calls: StationShardTripWire[4]): StationShardTripWire => [uid, "GW", 0, bits, calls];

describe("two cities", () => {
  const daily = mask([0, 1, 2, 3, 4, 5, 6]);
  const trips = [
    service("EUS1", "VT", daily, [["EUS", 550], ["COV", 610], ["BHM", 627]]),
    service("EUS2", "VT", daily, [["EUS", 610], ["COV", 670], ["BHM", 687]]),
    service("EUS3", "VT", daily, [["EUS", 670], ["COV", 730], ["BHM", 747]]),
    service("MYB1", "CH", daily, [["MYB", 579], ["BAN", 640], ["BMO", 694], ["BSW", 697]]),
    service("MYB2", "CH", daily, [["MYB", 636], ["BAN", 700], ["BMO", 754], ["BSW", 758]]),
    ...[553, 572, 593, 613, 633].map((minute, i) => service(`MAN${i}`, "VT", daily, [["EUS", minute], ["SPT", minute + 118], ["MAN", minute + 126]])),
  ];
  const stations = new Set(trips.flatMap(([, , , , calls]) => calls.map(([crs]) => crs)));
  const files = new Map<string, string | Uint8Array>([
    [STATION_TIMETABLE_MANIFEST_KEY, JSON.stringify(makeManifest({ shardedStations: [] }))],
    ...[...stations].map((crs): [string, Uint8Array] => [
      `timetable/s/${crs}.json.gz`,
      Bun.gzipSync(JSON.stringify(trips.filter(([, , , , calls]) => calls.some(([at]) => at === crs)))),
    ]),
  ]);
  const date = toIsoDate("2027-01-04")!;
  const open = () => {
    let reads = 0;
    const store = memoryStationTimetableStore(files);
    return { planner: createStationTimetablePlanner({ ...store, getBytes: (key) => (reads++, store.getBytes(key)) }), reads: () => reads };
  };

  /** Files read to search every pair chosen between two cities. */
  const read = async (from: string, to: string, departAfter: number) => {
    const { planner, reads } = open();
    const pairs = (await Effect.runPromise(planner.stationPairs({ from: stationsOf(from), to: stationsOf(to), date, departAfter })))!;
    for (const pair of pairs) await Effect.runPromise(planner.planJourneys({ ...pair, date, departAfter, limit: 5 }));
    return reads();
  };

  // admits: algorithmic: which pairs are worth showing depends on the trains of the day and the price of each, and neither alone keeps both.
  test("shows the quick way and the cheap way between London and Birmingham together", async () => {
    const { planner } = open();
    const ends = { from: stationsOf("GRP:LONDON"), to: stationsOf("GRP:BIRMINGHAM") };
    const pairs = (await Effect.runPromise(planner.stationPairs({ ...ends, date, departAfter: 540 })))!;
    // The Moor Street trains go on to Snow Hill, which would only list them twice.
    expect(pairs.map(({ from, to }) => `${from}-${to}`)).toEqual(["EUS-BHM", "MYB-BMO"]);
    const lists = [];
    for (const pair of pairs) {
      const { journeys } = (await Effect.runPromise(planner.planJourneys({ ...pair, date, departAfter: 540, limit: 5 })))!;
      lists.push(
        await Promise.all(
          journeys.map(async (journey) => {
            const priced = await Effect.runPromise(
              evaluatePublishedJourneyWithModelFares({
                journey, from: getGbStation(pair.from)!, to: getGbStation(pair.to)!, date, passengers: { adults: 1, children: 0, railcards: [] },
              }),
            );
            return { ...journey, pence: priced.splitTicket.throughPence, trains: journey.legs.map(({ uid }) => uid).join(), pair: `${pair.from}-${pair.to}` };
          }),
        ),
      );
    }
    const shown = mergeStationPairs(lists, 5);
    const [euston, marylebone] = ["EUS-BHM", "MYB-BMO"].map((pair) => shown.find((journey) => journey.pair === pair)!);
    expect(euston!.arrival - euston!.departure).toBeLessThan(marylebone!.arrival - marylebone!.departure);
    expect(marylebone!.pence!).toBeLessThan(euston!.pence!);
  });

  // admits: boundary-io: fifteen London files at about 1 MB each would cost the Worker its memory, and a city with no train must not open them either.
  test("reads a few files however many stations the cities have", async () => {
    expect(await read("GRP:LONDON", "GRP:MANCHESTER", 540)).toBeLessThanOrEqual(8);
    expect(await read("GRP:MANCHESTER", "GRP:LONDON", 540)).toBeLessThanOrEqual(24);
    expect(await read("GRP:LONDON", "GRP:MANCHESTER", 1430)).toBeLessThanOrEqual(12);
    expect(await read("GRP:LONDON", "GRP:GLASGOW", 540)).toBeLessThanOrEqual(24);
  });
});

describe("station departures", () => {
  const day0 = encodeBitmaskBase36(1n << 0n);
  const day1 = encodeBitmaskBase36(1n << 1n);
  const bus: StationShardTripWire = ["B00001", "GW", 1, day0, [["PAD", 600, 600, null, 1, 0], ["RDG", 640, 640, null, 0, 1]]];
  const shard = [
    trip("C00002", day0, [["PAD", 610, 610, "4", 1, 0], ["RDG", 640, 641, null, 1, 1], ["BRI", 720, 720, null, 0, 1]]),
    trip("C00001", day0, [["PAD", 600, 600, "2", 1, 0], ["SWI", 660, 660, null, 0, 1]]),
    trip("C00003", day1, [["PAD", 620, 620, "1", 1, 0], ["RDG", 650, 650, null, 0, 1]]),
    trip("C00004", day0, [["RDG", 500, 500, null, 1, 0], ["PAD", 560, 560, "3", 0, 1]]),
    bus,
  ];
  const planner = createStationTimetablePlanner(
    memoryStationTimetableStore(
      new Map<string, string | Uint8Array>([
        [STATION_TIMETABLE_MANIFEST_KEY, JSON.stringify(makeManifest({ shardedStations: [] }))],
        ["timetable/s/PAD.json.gz", Bun.gzipSync(Buffer.from(JSON.stringify(shard), "utf8"))],
      ]),
    ),
  );
  const date = toIsoDate("2026-12-30")!;
  const uids = (r: Awaited<ReturnType<typeof run>>) => r?.departures.map((d) => d.uid);
  const run = (input: { fromMinute: number; to?: string; crs?: string; date?: typeof date; limit?: number }) =>
    Effect.runPromise(planner.departures({ crs: "PAD", date, limit: 10, ...input }));

  // admits: algorithmic: wrong active-day, boarding, bus or time-window filtering would show phantom or missing trains on a public board.
  test("lists today's boardable rail departures in time order, not terminating, bus or other-day trains", async () => {
    expect(uids(await run({ fromMinute: 0 }))).toEqual(["C00001", "C00002"]);
    expect(uids(await run({ fromMinute: 605 }))).toEqual(["C00002"]);
    expect(uids(await run({ fromMinute: 0, limit: 1 }))).toEqual(["C00001"]);
    expect((await run({ fromMinute: 0 }))!.departures[1]).toMatchObject({
      origin: "PAD",
      destination: "BRI",
      platform: "4",
      calls: [{ crs: "RDG", arrival: 640 }, { crs: "BRI", arrival: 720 }],
    });
  });

  // admits: algorithmic: a `to` filter that keeps trains not calling at the station gives the wrong board for a journey.
  test("keeps only trains that reach the requested station, and answers null outside the published window", async () => {
    expect(uids(await run({ fromMinute: 0, to: "BRI" }))).toEqual(["C00002"]);
    expect(await run({ fromMinute: 0, date: toIsoDate("2027-06-01")! })).toBeNull();
  });
});

const iso = (value: string) => toIsoDate(value)!;
const callAt = (crs: string, minute: number): StationShardTripWire[4][number] => [crs, minute, minute, null, 1, 1];
const tripOf = (uid: string, bits: bigint, ...calls: StationShardTripWire[4]): StationShardTripWire => [uid, "GW", 0, encodeBitmaskBase36(bits), calls];
const gz = (value: unknown) => Bun.gzipSync(JSON.stringify(value));

describe("a whole published day", () => {
  const day0 = 1n << 0n;
  const day1 = 1n << 1n;

  const entries = new Map<string, string | Uint8Array>([
    [STATION_TIMETABLE_MANIFEST_KEY, JSON.stringify(makeManifest({ bucketCount: 2, shardedStations: ["WAT"] }))],
    // The same trip is listed under each station it calls at, as the builder writes it.
    ["timetable/b-000.json.gz", gz({
      AHT: [tripOf("A00001", day0, callAt("AHT", 600), callAt("WAT", 660))],
      BKJ: [tripOf("A00001", day0, callAt("AHT", 600), callAt("WAT", 660)), tripOf("B00002", day1, callAt("BKJ", 1500), callAt("AHT", 1530))],
    })],
    ["timetable/b-001.json.gz", gz({ CTR: [tripOf("C00003", day0 | day1, callAt("CTR", 100), callAt("WAT", 130))] })],
    // A hub is sharded by day of the week: 2026-12-30 is a Wednesday.
    ["timetable/s/WAT-d2.json.gz", gz([tripOf("A00001", day0, callAt("AHT", 600), callAt("WAT", 660)), tripOf("C00003", day0 | day1, callAt("CTR", 100), callAt("WAT", 130))])],
  ]);

  // admits: algorithmic: a trip is listed under every station it calls at, and each date reads its own bit of the active mask.
  test("keeps one trip per uid for each date it is active on, whichever file it was found in", async () => {
    const store = memoryStationTimetableStore(entries);
    const days = await loadDayTrips(store, [
      { date: iso("2026-12-30"), keep: () => true },
      { date: iso("2026-12-31"), keep: (found) => found.calls[0]!.departs >= 1440 },
    ]);
    expect([...days!.get("2026-12-30")!.keys()].toSorted()).toEqual(["A00001", "C00003"]);
    // The second date asked only for trains that started after midnight of the first, as an overnight service would.
    expect([...days!.get("2026-12-31")!.keys()]).toEqual(["B00002"]);
    expect(days!.get("2026-12-30")!.get("A00001")!.calls.map(({ crs }) => crs)).toEqual(["AHT", "WAT"]);
  });

  // admits: boundary-io: the engine must tell "nothing published" from "published but unreadable", and not run on half a day.
  test("is null with no manifest, leaves out a date outside its window, and fails on a shard it cannot read", async () => {
    expect(await loadDayTrips(memoryStationTimetableStore(new Map()), [{ date: iso("2026-12-30"), keep: () => true }])).toBeNull();
    const outside = await loadDayTrips(memoryStationTimetableStore(entries), [{ date: iso("2027-06-01"), keep: () => true }]);
    expect([...outside!.keys()]).toEqual([]);
    const broken = new Map(entries).set("timetable/b-001.json.gz", Bun.gzipSync("not json"));
    await expect(loadDayTrips(memoryStationTimetableStore(broken), [{ date: iso("2026-12-30"), keep: () => true }])).rejects.toMatchObject({ reason: "corrupt_shard" });
  });
});
