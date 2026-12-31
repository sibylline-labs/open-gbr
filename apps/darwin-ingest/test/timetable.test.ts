import "@sibylline-labs/hera/testing/bun-preload";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { setSystemTime } from "bun:test";
import { encodeBitmaskBase36, STATION_TIMETABLE_MANIFEST_KEY, type R2BinaryBucketLike } from "@open-gbr/rail-core";
import type { LiveSnapshot, LiveTrain } from "@open-gbr/live-rail";

const { Hera } = await import("@sibylline-labs/hera");
const { makeBoardSource } = await import("../src/source.ts");
const { toDelayEvents } = await import("../src/board.ts");

// 10:00 in London, inside the manifest window below (a Thursday, day 1 of the horizon).
const NOW = new Date("2026-12-31T10:00:00Z");
beforeAll(() => setSystemTime(NOW));
afterAll(() => setSystemTime());

const MANIFEST = {
  schemaVersion: 1,
  feedVersion: "TEST.ZIP",
  builtAt: "2026-12-30T00:00:00.000Z",
  validFrom: "2026-12-30",
  validTo: "2027-01-05",
  horizonDays: 7,
  stationCount: 1,
  tripCount: 4,
  shardedStations: [],
};
const bits = encodeBitmaskBase36(1n << 1n);
const SHARD = [
  ["C00001", "GW", 0, bits, [["PAD", 610, 610, "2", 1, 0], ["RDG", 640, 641, null, 1, 1], ["BRI", 720, 720, null, 0, 1]]],
  ["C00002", "GW", 0, bits, [["PAD", 620, 620, "3", 1, 0], ["SWI", 700, 700, null, 0, 1]]],
  ["C00003", "GW", 0, bits, [["PAD", 630, 630, "4", 1, 0], ["OXF", 690, 690, null, 0, 1]]],
  ["C00004", "GW", 0, bits, [["PAD", 540, 540, "1", 1, 0], ["RDG", 570, 570, null, 0, 1]]],
];

function bucket(files: Record<string, string | Uint8Array>): R2BinaryBucketLike {
  return {
    get: async (key) => {
      const value = files[key];
      if (value === undefined) return null;
      const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
      return { text: async () => new TextDecoder().decode(bytes), arrayBuffer: async () => bytes.slice().buffer };
    },
  };
}
const published = () =>
  bucket({
    [STATION_TIMETABLE_MANIFEST_KEY]: JSON.stringify(MANIFEST),
    "timetable/s/PAD.json.gz": Bun.gzipSync(Buffer.from(JSON.stringify(SHARD), "utf8")),
  });

const train = (uid: string, over: Partial<LiveTrain>): LiveTrain => ({
  id: uid, headcode: "1A00", rid: null, uid, runDate: "2026-12-31", operator: "GW", isPassenger: true,
  origin: null, destination: null, status: "running", minutesLate: 0, isDelayUnknown: false, reason: null,
  berths: [], segment: null, ...over,
});
const snapshot = (mode: "live" | "simulated", trains: LiveTrain[]): LiveSnapshot => ({
  kind: "snapshot", v: 1, at: NOW.getTime(), seq: 1, scope: { kind: "gb" },
  feed: { mode, health: "fresh", lastFreshAt: NOW.getTime(), sequenceGapCount: 0, areasStale: [], feedsStale: [] },
  trains, berths: [], signals: [], routes: [],
});
const liveBinding = (reply: () => Response) => ({ fetch: async () => reply() });

const read = (env: Parameters<typeof makeBoardSource>[0]) =>
  Hera.rpcMethod({ name: "read", service: "test", handler: () => makeBoardSource(env)({ crs: "PAD" as never, rows: 5 }) })();

describe("published timetable board with live overlay", () => {
  // admits: integration: the board must show real scheduled trains with live delay and cancellation matched by uid, never invent one for an unmatched train.
  test("fuses live lateness and cancellation by train uid and leaves unreported trains without an estimate", async () => {
    const live = snapshot("live", [
      train("C00001", { minutesLate: 18, reason: "a signalling problem" }),
      train("C00002", { status: "cancelled", reason: "a fault" }),
    ]);
    const reply = await read({ TIMETABLE_R2: published(), LIVE_INGEST: liveBinding(() => Response.json(live)) });
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    const board = reply.value;
    expect(board).toMatchObject({ source: "live", crs: "PAD" });
    expect(board.attribution).toContain("Network Rail");
    // C00004 left at 09:00, before the look-back window, and is not on the board.
    expect(board.services.map((s) => s.serviceId)).toEqual(["C00001", "C00002", "C00003"]);
    const [late, cancelled, unreported] = board.services;
    expect(late).toMatchObject({ scheduledDeparture: "10:10", expectedDeparture: "10:28", platform: "2", operatorCode: "GW", origin: "London Paddington", destination: "Bristol Temple Meads", cancelled: false, reason: "a signalling problem", delay: { minutes: 18, basis: "arrival" } });
    expect(cancelled).toMatchObject({ cancelled: true, delay: null });
    expect(unreported).toMatchObject({ expectedDeparture: null, delay: null, cancelled: false });
    expect(toDelayEvents(board).map((e) => [e.serviceId, e.delay.minutes])).toEqual([["C00001", 18]]);
  });

  // admits: integration: a simulated or unreachable live feed must not be passed off as live delays.
  test("is the plain published timetable when the live feed is simulated, down or absent", async () => {
    const simulated = snapshot("simulated", [train("C00001", { minutesLate: 40 })]);
    const cases = [
      { LIVE_INGEST: liveBinding(() => Response.json(simulated)) },
      { LIVE_INGEST: liveBinding(() => new Response("no", { status: 503 })) },
      { LIVE_INGEST: liveBinding(() => new Response("not json")) },
      {},
    ];
    for (const extra of cases) {
      const reply = await read({ TIMETABLE_R2: published(), ...extra });
      expect(reply.ok).toBe(true);
      if (!reply.ok) continue;
      expect(reply.value.source).toBe("published-timetable");
      expect(reply.value.services.every((s) => s.delay === null && s.expectedDeparture === null)).toBe(true);
      expect(toDelayEvents(reply.value)).toEqual([]);
    }
  });

  // admits: integration: a published timetable that does not cover today must fail closed, not quietly serve invented trains.
  test("refuses to invent trains when the published timetable does not cover today", async () => {
    const stale = bucket({
      [STATION_TIMETABLE_MANIFEST_KEY]: JSON.stringify({ ...MANIFEST, validFrom: "2026-11-01", validTo: "2026-11-30", horizonDays: 30 }),
    });
    const reply = await read({ TIMETABLE_R2: stale });
    expect(reply.ok).toBe(false);
  });

  // admits: integration: a bucket with no timetable at all (empty local store) must keep local development working with marked fixtures.
  test("serves the marked fixture when the bound bucket holds no timetable", async () => {
    const reply = await read({ TIMETABLE_R2: bucket({}) });
    expect(reply.ok && reply.value.source).toBe("fixture");
  });

  // admits: integration: the offline fixture is only for the case where no timetable is bound.
  test("serves the offline fixture only when no timetable is bound", async () => {
    const reply = await read({});
    expect(reply.ok && reply.value.source).toBe("fixture");
  });
});
