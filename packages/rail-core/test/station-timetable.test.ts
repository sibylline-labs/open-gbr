import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import {
  STATION_TIMETABLE_MANIFEST_KEY,
  STATION_TIMETABLE_SCHEMA_VERSION,
  createStationTimetablePlanner,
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
