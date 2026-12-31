import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import { encodeBitmaskBase36, memoryStationTimetableStore, STATION_TIMETABLE_MANIFEST_KEY } from "@open-gbr/rail-core";
import { httpTimetableStore, loadTimetable } from "../engine/feeds/timetable.ts";

// Loaded after the preload has registered its stub: a static import would resolve first.
const { readTimetableFile } = await import("../src/timetable-gateway.ts");

const NOW = Date.UTC(2027, 0, 12, 12, 0);
const call = (crs: string, minute: number) => [crs, minute, minute, null, 1, 1];
const trip = (uid: string, bits: bigint, ...calls: unknown[]) => [uid, "GW", 0, encodeBitmaskBase36(bits), calls];

// 2027-01-11 is bit 0, so the 12th is bit 1 and the 13th bit 2.
const manifest = {
  schemaVersion: 1, feedVersion: "x", builtAt: "2027-01-10T00:00:00Z", validFrom: "2027-01-11", validTo: "2027-01-20",
  horizonDays: 10, stationCount: 2, tripCount: 4, shardedStations: [], bucketCount: 1,
};
const bucket = Bun.gzipSync(JSON.stringify({
  AAA: [
    trip("DAY", 1n << 1n, call("AAA", 600), call("BBB", 660)),
    trip("NIGHT", 1n << 0n, call("AAA", 1400), call("BBB", 1500)),
    trip("LATE", 1n << 0n, call("AAA", 1380), call("BBB", 1400)),
    trip("EARLY", 1n << 2n, call("AAA", 30), call("BBB", 90)),
    trip("NOON", 1n << 2n, call("AAA", 720), call("BBB", 780)),
  ],
}));
const store = memoryStationTimetableStore(new Map<string, string | Uint8Array>([
  [STATION_TIMETABLE_MANIFEST_KEY, JSON.stringify(manifest)],
  ["timetable/b-000.json.gz", bucket],
]));

describe("the day the engine runs on", () => {
  // admits: algorithmic: each neighbouring day keeps only the slice that can still matter, or memory doubles for nothing.
  test("holds today whole, yesterday's overnight trains and tomorrow's earliest", async () => {
    const days = await loadTimetable(store, NOW);
    expect(Object.fromEntries(days.map(({ date, trips }) => [date, [...trips.keys()].toSorted()]))).toEqual({
      "2027-01-12": ["DAY"],
      "2027-01-11": ["NIGHT"],
      "2027-01-13": ["EARLY"],
    });
  });

  // admits: boundary-io: a timetable that stops before today must read as none, not as a day with no trains.
  test("is empty when today is past the published window", async () => {
    expect(await loadTimetable(store, Date.UTC(2027, 5, 1))).toEqual([]);
  });
});

const reply = (status: number) => (async () => new Response("x", { status })) as unknown as typeof fetch;

describe("reading files from the host", () => {
  // admits: boundary-io: a 404 is a file that is not there, while any other failure must not look like an empty timetable.
  test("treats 404 as absent and any other failure as an error", async () => {
    expect(await httpTimetableStore("http://timetable.internal", reply(404)).getText("timetable/manifest.json")).toBeNull();
    expect(await httpTimetableStore("http://timetable.internal", reply(200)).getText("timetable/manifest.json")).toBe("x");
    await expect(httpTimetableStore("http://timetable.internal", reply(503)).getText("timetable/manifest.json")).rejects.toThrow("503");
  });
});

describe("the gateway", () => {
  const files = { get: async (key: string) => (key === "timetable/manifest.json" ? { body: new Response("ok").body! } : null) };
  const ask = (path: string, method = "GET") => readTimetableFile(files, new Request(`http://timetable.internal${path}`, { method }));

  // admits: boundary-io: the container is untrusted, so the host serves one prefix, read only, and nothing else in the bucket.
  test("serves files under timetable/ for GET and refuses everything else", async () => {
    expect(await (await ask("/timetable/manifest.json")).text()).toBe("ok");
    expect((await ask("/timetable/missing.json")).status).toBe(404);
    expect((await ask("/snapshots/other.json")).status).toBe(404);
    expect((await ask("/timetable/../snapshots/other.json")).status).toBe(404);
    expect((await ask("/timetable/manifest.json", "PUT")).status).toBe(405);
  });
});
