import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import type { HeraRpcResult, HttpRpcReply } from "@sibylline-labs/hera";
import {
  buildPartitionedSnapshot,
  kvSnapshotStore,
  r2SnapshotStore,
  seedFeeds,
  writeSnapshotToStore,
  type KvNamespaceLike,
  type R2BucketLike,
} from "@open-gbr/rail-core";

// Loaded after the preload has registered its `cloudflare:workers` stub.
const { default: worker, JourneyEntrypoint } = await import("../src/index.ts");
import type { JourneyEnv } from "../src/dataset.ts";

/** Calls the Worker the way the gateway does: over its service-binding entrypoint. */
async function get(path: string, env: JourneyEnv = {}) {
  const entrypoint = Reflect.construct(JourneyEntrypoint, [{}, env]) as InstanceType<
    typeof JourneyEntrypoint
  >;
  const result: HeraRpcResult<HttpRpcReply> = await entrypoint.handle({
    url: `https://journey.test${path}`,
    method: "GET",
    headers: [],
    body: null,
  });
  if (!result.ok) throw new Error("the entrypoint refused the call");
  const { status, headers, body } = result.value;
  return new Response(body, { status, headers: headers.map(([name, value]) => [name, value]) });
}

function row(width: number, cells: Readonly<Record<number, string>>): string {
  let line = "";
  for (const [col, val] of Object.entries(cells)) line = line.padEnd(Number(col) - 1) + val;
  return `${line.padEnd(width)}\r\n`;
}

async function buildLiveSnapshotFeeds() {
  const base = seedFeeds();
  const extraMca =
    row(80, { 1: "AANP95001P950022612132705151111100VVSDIDCOTP", 47: "TP", 80: "P" }) +
    row(80, { 1: "BSNP950012612132705151111100", 30: "PXX", 80: "P" }) +
    row(80, { 1: "BX", 12: "GWY" }) +
    row(80, { 1: "LO", 3: "PADTON", 11: "0800", 16: "0800", 30: "TB" }) +
    row(80, { 1: "LI", 3: "DIDCOTP", 11: "0840", 16: "0843", 26: "08400843", 43: "T" }) +
    row(80, { 1: "LT", 3: "BRSTLTM", 11: "0930", 16: "0930", 26: "TF" }) +
    row(80, { 1: "BSNP950022612132705151111100", 30: "PXX", 80: "P" }) +
    row(80, { 1: "BX", 12: "GWY" }) +
    row(80, { 1: "LO", 3: "DIDCOTP", 11: "0842", 16: "0842", 30: "TB" }) +
    row(80, { 1: "LT", 3: "SDON", 11: "0905", 16: "0905", 26: "TF" }) +
    row(80, { 1: "BSNX143602612132705151111100", 30: "PXX", 80: "P" }) +
    row(80, { 1: "BX", 12: "GRY" }) +
    row(80, { 1: "LO", 3: "KNGX", 11: "1436", 16: "1436", 30: "TB" }) +
    row(80, { 1: "LI", 3: "YORK", 11: "1630", 16: "1633", 26: "16301633", 43: "T" }) +
    row(80, { 1: "LT", 3: "EDINBUR", 11: "1855", 16: "1855", 26: "TF" });
  const nfo = row(67, {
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
  return Effect.runPromise(
    buildPartitionedSnapshot({ ...base, mca: extraMca + base.mca, nfo }, { fareShardCount: 16 }),
  );
}

describe("journey worker", () => {
  // admits: integration: feed text to HTTP body crosses the parsers, dataset, planner, fares, split-ticket optimizer and routes.
  test("answers a search with a two-train itinerary, integer-pence fares and £0-fee split discovery", async () => {
    const response = await get("/v1/journeys/search?from=KGX&to=DHM&date=2027-01-12&departAfter=08:00");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      from: { crs: "KGX", name: "LONDON KINGS CROSS" },
      journeys: [
        {
          departure: { time: "08:30", dayOffset: 0 },
          arrival: { time: "11:11", dayOffset: 0 },
          durationMinutes: 161,
          changes: 1,
          legs: [
            { toc: "GR", to: { crs: "YRK" }, arrival: { time: "10:16" } },
            { toc: "XC", from: { crs: "YRK" }, departure: { time: "10:26" } },
          ],
          splitTicket: {
            throughPence: 19990,
            splitPence: 19390,
            savingsPence: 600,
            bookingFeePence: 0,
            isSplit: true,
            splitStations: ["YRK"],
          },
        },
      ],
      fares: [
        { amountPence: 9190, display: "£91.90", restriction: { code: "9D" } },
        { amountPence: 19990, display: "£199.90", restriction: null },
        { amountPence: 31680 },
      ],
    });
  });

  // admits: integration: verifies Condition 19 non-stop exclusion and £0-fee split savings across stopping vs express ECML trains.
  test("returns Condition 19 split savings only when the train calls at the split station", async () => {
    const response = await get("/v1/journeys/search?from=KGX&to=EDB&date=2027-01-12&departAfter=08:00&limit=2");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      journeys: Array<{
        departure: { time: string };
        splitTicket: {
          throughPence: number;
          splitPence: number;
          savingsPence: number;
          bookingFeePence: number;
          isSplit: boolean;
          splitStations: string[];
        };
      }>;
    };
    expect(body.journeys).toHaveLength(2);
    // 08:03 stops at PBO -> splits at PBO saving £12.80 with £0 booking fee.
    expect(body.journeys[0]).toMatchObject({
      departure: { time: "08:03" },
      splitTicket: {
        throughPence: 20480,
        splitPence: 19200,
        savingsPence: 1280,
        bookingFeePence: 0,
        isSplit: true,
        splitStations: ["PBO"],
      },
    });
    // 08:30 passes PBO non-stop -> Condition 19 forbids splitting at PBO.
    expect(body.journeys[1]).toMatchObject({
      departure: { time: "08:30" },
      splitTicket: {
        throughPence: 20480,
        splitPence: 20480,
        savingsPence: 0,
        bookingFeePence: 0,
        isSplit: false,
        splitStations: [],
      },
    });
  });

  // admits: integration: verifies 16-25 Railcard discount and £12 morning minimum + Jul/Aug exemption over /v1/fares and /v1/journeys/search.
  test("applies Railcard discounts with £12 morning minimum and July/August exemption on routes", async () => {
    // January 08:30 departure on £15.40 CDF->BPW SDS: 33.4% off = 1025p -> clamped to £12.00 (1200p).
    const janMorning = await get(
      "/v1/fares?from=CDF&to=BPW&date=2027-01-12&railcard=16-25&departAt=08:30",
    );
    expect(janMorning.status).toBe(200);
    const janBody = (await janMorning.json()) as {
      fares: Array<{
        ticket: { code: string };
        amountPence: number;
        railcard: { minimumFareApplied: boolean; julyAugustExempt: boolean };
      }>;
    };
    const janSds = janBody.fares.find((f) => f.ticket.code === "SDS");
    expect(janSds).toMatchObject({
      amountPence: 1200,
      railcard: { minimumFareApplied: true, julyAugustExempt: false },
    });

    // July 08:30 departure on the same £15.40 fare: July/August exemption lifts £12 minimum -> 1025p!
    const julMorning = await get(
      "/v1/fares?from=CDF&to=BPW&date=2027-07-13&railcard=YNG&departAt=08:30",
    );
    expect(julMorning.status).toBe(200);
    const julBody = (await julMorning.json()) as {
      fares: Array<{
        ticket: { code: string };
        amountPence: number;
        railcard: { minimumFareApplied: boolean; julyAugustExempt: boolean };
      }>;
    };
    const julSds = julBody.fares.find((f) => f.ticket.code === "SDS");
    expect(julSds).toMatchObject({
      amountPence: 1025,
      railcard: { minimumFareApplied: false, julyAugustExempt: true },
    });
  });

  // admits: integration: refusals must be problem+json from the route layer, not a 200 with no journeys.
  test.each([
    ["/v1/journeys/search?from=KGX&to=ZZZ&date=2027-01-12", 404],
    ["/v1/journeys/search?from=KGX&to=DHM&date=2027-02-30", 400],
    ["/v1/fares?from=KGX&to=DHM&date=2027-01-12&railcard=BAD", 400],
    ["/v1/fares?from=KGX&to=DHM&date=2027-01-12&unknown=1", 400],
  ])("refuses %s", async (path, status) => {
    const response = await get(path);
    expect(response.status).toBe(status);
    expect(response.headers.get("content-type")).toContain("application/problem+json");
  });

  // admits: integration: verifies live R2 and KV partitioned snapshots serve .ALF multi-terminal journeys, .NFO fares, and AA portions cleanly alongside zero-key seed mode, and fail closed on broken live stores.
  test("serves live partitioned R2 and KV snapshots cleanly alongside seed mode and fails closed on corrupt bindings", async () => {
    // 1. Default zero-key mode reports seed snapshot source on /healthz.
    const seedHealth = await get("/healthz");
    expect(seedHealth.status).toBe(200);
    expect(await seedHealth.json()).toMatchObject({
      ok: true,
      service: "open-gbr-journey",
      snapshot: { source: "seed", snapshotId: null },
    });

    // 2. Live R2 snapshot binding via JourneyEntrypoint & fetch serves multi-terminal ALF + NFO + AA.
    const built = await buildLiveSnapshotFeeds();
    const r2Backing = new Map<string, string>();
    const r2Bucket: R2BucketLike = {
      async get(key) {
        const text = r2Backing.get(key);
        return text === undefined ? null : { text: async () => text };
      },
      async put(key, value) {
        r2Backing.set(key, value);
      },
    };
    await Effect.runPromise(writeSnapshotToStore(built, r2SnapshotStore(r2Bucket, "live")));
    const r2Env: JourneyEnv = { RDM_SNAPSHOT_R2: r2Bucket, RDM_SNAPSHOT_PREFIX: "live" };

    const r2Health = await get("/healthz", r2Env);
    expect(r2Health.status).toBe(200);
    expect(await r2Health.json()).toMatchObject({
      ok: true,
      snapshot: { source: "r2", snapshotId: built.manifest.snapshotId },
    });

    const crossLondonRes = await get(
      "/v1/journeys/search?from=CDF&to=EDB&date=2027-01-12&departAfter=11:40&limit=1",
      r2Env,
    );
    expect(crossLondonRes.status).toBe(200);
    expect(await crossLondonRes.json()).toMatchObject({
      from: { crs: "CDF" },
      to: { crs: "EDB" },
      journeys: [
        {
          changes: 1,
          legs: [
            { toc: "GW", from: { crs: "CDF" }, to: { crs: "PAD" } },
            { mode: "TUBE", from: { crs: "PAD" }, to: { crs: "KGX" } },
            { trainUid: "X14360", toc: "GR", from: { crs: "KGX" }, to: { crs: "EDB" } },
          ],
          splitTicket: {
            throughPence: 24900,
            splitPence: 24900,
            routeing: {
              permitted: true,
              crossLondonTransfer: true,
              malteseCrossRequired: true,
            },
          },
        },
      ],
      fares: [{ amountPence: 24900, crossLondon: true, nonDerivable: true }],
    });

    const divideRes = await get(
      "/v1/journeys/search?from=PAD&to=SWI&date=2027-01-12&departAfter=08:00&limit=1",
      r2Env,
    );
    expect(divideRes.status).toBe(200);
    expect(await divideRes.json()).toMatchObject({
      journeys: [
        {
          changes: 0,
          legs: [
            { trainUid: "P95001", from: { crs: "PAD" }, to: { crs: "DID" } },
            {
              trainUid: "P95002",
              from: { crs: "DID" },
              to: { crs: "SWI" },
              association: { category: "divide", atCrs: "DID" },
            },
          ],
        },
      ],
    });

    // 3. Live KV snapshot binding via worker.fetch serves stations & fares identically.
    const kvBacking = new Map<string, string>();
    const kvNs: KvNamespaceLike = {
      async get(key) {
        return kvBacking.get(key) ?? null;
      },
      async put(key, value) {
        kvBacking.set(key, value);
      },
    };
    await Effect.runPromise(writeSnapshotToStore(built, kvSnapshotStore(kvNs, "rdm")));
    const kvEnv: JourneyEnv = { RDM_SNAPSHOT_KV: kvNs, RDM_SNAPSHOT_PREFIX: "rdm" };
    const ctx = { waitUntil() {} };
    const kvStationsRes = await worker.fetch(
      new Request("https://journey.test/v1/stations?q=EDB"),
      kvEnv,
      ctx,
    );
    expect(kvStationsRes.status).toBe(200);
    expect(await kvStationsRes.json()).toMatchObject({
      stations: [{ crs: "EDB", name: "EDINBURGH" }],
    });

    // 4. Fail-closed: bound R2 bucket with no manifest returns 503 problem+json (never falls back to seed).
    const brokenEnv: JourneyEnv = {
      RDM_SNAPSHOT_R2: { get: async () => null },
    };
    const brokenRes = await get("/v1/stations?q=PAD", brokenEnv);
    expect(brokenRes.status).toBe(503);
    expect(brokenRes.headers.get("content-type")).toContain("application/problem+json");
  });
});
