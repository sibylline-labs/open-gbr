import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import {
  STATION_TIMETABLE_MANIFEST_KEY,
  STATION_TIMETABLE_SCHEMA_VERSION,
  createStationTimetablePlanner,
  loadDayTrips,
  encodeBitmaskBase36,
  memoryStationTimetableStore,
  toIsoDate,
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

const trip = (uid: string, bits: string, calls: StationShardTripWire[4]): StationShardTripWire => [uid, "GW", 0, bits, calls];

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
