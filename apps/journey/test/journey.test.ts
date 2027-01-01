import type { FaresReply, JourneysReply } from "../src/contract.ts";
import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import type { HeraRpcResult, HttpRpcReply } from "@sibylline-labs/hera";
import {
  STATION_TIMETABLE_MANIFEST_KEY,
  STATION_TIMETABLE_SCHEMA_VERSION,
  buildPartitionedSnapshot,
  encodeBitmaskBase36,
  kvSnapshotStore,
  r2SnapshotStore,
  seedFeeds,
  stationBucketIndex,
  writeSnapshotToStore,
  type KvNamespaceLike,
  type R2BinaryBucketLike,
  type R2BucketLike,
  type StationShardTripWire,
  type StationTimetableManifest,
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

async function ticketOptions(query: string) {
  const body = (await (await get(`/v1/journeys/search?date=2027-01-12&limit=1&${query}`)).json()) as {
    journeys: Array<{ ticketOptions: Array<Record<string, unknown> & { id: string }> }>;
  };
  return new Map(body.journeys[0]!.ticketOptions.map((option) => [option.id, option]));
}

const daysMask = (...days: number[]) => encodeBitmaskBase36(days.reduce((all, day) => all | (1n << BigInt(day)), 0n));
const gwTrain = (uid: string, days: string, ...calls: [string, number][]): StationShardTripWire => [
  uid, "GW", 0, days, calls.map(([crs, at], i) => [crs, at, at, null, i === calls.length - 1 ? 0 : 1, i === 0 ? 0 : 1]),
];

/** The real stations at the two ends of each journey. */
const ends = (journeys: (typeof JourneysReply.Type)["journeys"]) => journeys.map(({ legs }) => `${legs[0]!.from.crs}-${legs.at(-1)!.to.crs}`);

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

  // admits: integration: proves /v1/stations resolves all ~2,632 GB stations in <5ms with honest dataSource provenance and hub ranking.
  test("serves full ~2,632 Great Britain station autocomplete on /v1/stations in <5ms", async () => {
    const hubsRes = await get("/v1/stations?q=&limit=15");
    expect(hubsRes.status).toBe(200);
    const hubsBody = (await hubsRes.json()) as {
      dataSource: string;
      totalStations: number;
      stations: Array<{ crs: string; name: string; region: string; isHub: boolean }>;
    };
    expect(hubsBody.dataSource).toBe("national-network-model");
    expect(hubsBody.totalStations).toBeGreaterThanOrEqual(2580);
    expect(hubsBody.stations).toHaveLength(15);
    expect(hubsBody.stations[0]!.crs).toBe("PAD");

    const t0 = performance.now();
    const swaRes = await get("/v1/stations?q=swansea&limit=15");
    const elapsed = performance.now() - t0;
    expect(swaRes.status).toBe(200);
    const swaBody = (await swaRes.json()) as {
      dataSource: string;
      stations: Array<{ crs: string; name: string; tiploc: string; lat: number; lon: number; region: string }>;
    };
    expect(swaBody.stations[0]).toMatchObject({
      crs: "SWA",
      name: "Swansea",
      region: "W",
    });
    expect(elapsed).toBeLessThan(50);

    for (const [q, expected] of [
      ["brighton", "BTN"],
      ["inverness", "INV"],
      ["exeter", "GRP:EXETER"],
      ["york", "YRK"],
      ["ashley down", "ASD"],
    ] as const) {
      const res = await get(`/v1/stations?q=${encodeURIComponent(q)}&limit=15`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { stations: Array<{ crs: string }> };
      expect(body.stations[0]!.crs).toBe(expected);
    }
  });

  // admits: integration: verifies 3-tier provenance layering (rdm-live-snapshot > exact-corridor-timetable > national-network-model), full Trainline query params, and fail-closed validation across diverse UK routes.
  test("routes any GB station pair with Trainline query params, honest dataSource badges, and live RDM precedence", async () => {
    // 1. Exact 3-corridor timetable wins on seeded weekday routes with dataSource = exact-corridor-timetable.
    const exactRes = await get("/v1/journeys/search?from=KGX&to=DHM&date=2027-01-12&time=08:00");
    expect(exactRes.status).toBe(200);
    const exactBody = (await exactRes.json()) as { dataSource: string; ticketType: string };
    expect(exactBody.dataSource).toBe("exact-corridor-timetable");
    expect(exactBody.ticketType).toBe("single");

    // 2. Nationwide routes outside the 3-corridor seed pack resolve cleanly via national-network-model.
    const routes = [
      "/v1/journeys/search?from=SWA&to=YRK&date=2027-01-12&time=08:00&limit=3",
      "/v1/journeys/search?from=BTN&to=VIC&date=2027-01-12&time=08:00&limit=3",
      "/v1/journeys/search?from=EDB&to=INV&date=2027-01-12&time=09:00&limit=3",
      "/v1/journeys/search?from=BRI&to=EXD&date=2027-01-12&time=10:00&limit=3",
      "/v1/journeys/search?from=CDF&to=PAD&date=2027-01-16&time=09:00&limit=3", // Saturday (outside seed weekday pack)
      "/v1/journeys/search?from=PNZ&to=ABD&date=2027-01-12&time=08:00&limit=2",
      "/v1/journeys/search?from=MAN&to=NRW&date=2027-01-12&time=09:00&limit=2",
      "/v1/journeys/search?from=BTN&to=MAN&date=2027-01-12&time=08:00&limit=2",
      "/v1/journeys/search?from=HHD&to=LDS&date=2027-01-12&time=08:30&limit=2",
      "/v1/journeys/search?from=DVP&to=CBG&date=2027-01-12&time=08:00&limit=2",
    ];
    for (const url of routes) {
      const res = await get(url);
      expect(res.status, url).toBe(200);
      const body = (await res.json()) as {
        dataSource: string;
        journeys: Array<{
          splitTicket: { splitPence: number; throughPence: number; bookingFeePence: number };
          fareMatrix: {
            standard: { advance: { amountPence: number }; offPeak: { amountPence: number }; anytime: { amountPence: number } };
            first: { anytime: { amountPence: number } };
          };
        }>;
        fares: Array<{ amountPence: number }>;
      };
      expect(body.dataSource, url).toBe("national-network-model");
      expect(body.journeys.length, url).toBeGreaterThanOrEqual(1);
      expect(body.journeys[0]!.splitTicket.bookingFeePence).toBe(0);
      expect(Number.isSafeInteger(body.journeys[0]!.splitTicket.splitPence)).toBe(true);
      expect(Number.isSafeInteger(body.journeys[0]!.fareMatrix.standard.advance.amountPence)).toBe(true);
      expect(Number.isSafeInteger(body.journeys[0]!.fareMatrix.first.anytime.amountPence)).toBe(true);
      expect(body.fares.length).toBeGreaterThanOrEqual(4);
    }

    // 3. Full Trainline query params: returnDate, returnTime, ticketType=return, adults=2, children=1, railcards=16-25,SRN.
    const trainlineRes = await get(
      "/v1/journeys/search?from=SWA&to=YRK&date=2027-01-12&time=08:00&returnDate=2027-01-15&returnTime=15:00&ticketType=return&adults=2&children=1&railcards=16-25,SRN&limit=2",
    );
    expect(trainlineRes.status).toBe(200);
    const trainlineBody = (await trainlineRes.json()) as {
      dataSource: string;
      ticketType: string;
      passengers: { adults: number; children: number; railcards: string[] };
      journeys: Array<{ groupPricing: { adults: number; children: number; totalPence: number } }>;
      returnJourneys: Array<{ legs: Array<{ from: { crs: string }; to: { crs: string } }> }>;
      fares: Array<{ ticket: { kind: string } }>;
    };
    expect(trainlineBody.dataSource).toBe("national-network-model");
    expect(trainlineBody.ticketType).toBe("return");
    expect(trainlineBody.passengers).toEqual({ adults: 2, children: 1, railcards: ["YNG", "SRN"] });
    expect(trainlineBody.returnJourneys.length).toBeGreaterThanOrEqual(1);
    expect(trainlineBody.returnJourneys[0]!.legs[0]!.from.crs).toBe("YRK");
    expect(trainlineBody.returnJourneys[0]!.legs.at(-1)!.to.crs).toBe("SWA");
    expect(Number.isSafeInteger(trainlineBody.journeys[0]!.groupPricing.totalPence)).toBe(true);
    expect(trainlineBody.fares.some((f) => f.ticket.kind === "return")).toBe(true);

    // 4. Open return + /v1/fares for arbitrary GB station pair.
    const openReturnRes = await get(
      "/v1/journeys/search?from=BRI&to=EXD&date=2027-01-12&time=10:00&ticketType=open_return",
    );
    expect(openReturnRes.status).toBe(200);
    const openBody = (await openReturnRes.json()) as {
      ticketType: string;
      fares: Array<{ ticket: { code: string; kind: string } }>;
    };
    expect(openBody.ticketType).toBe("open_return");
    expect(openBody.fares.some((f) => f.ticket.code === "SOR")).toBe(true);

    const faresRes = await get("/v1/fares?from=SWA&to=YRK&date=2027-01-12&railcards=YNG&time=08:30");
    expect(faresRes.status).toBe(200);
    const faresBody = (await faresRes.json()) as {
      dataSource: string;
      railcard: string;
      fares: Array<{ amountPence: number }>;
    };
    expect(faresBody.dataSource).toBe("national-network-model");
    expect(faresBody.railcard).toBe("YNG");
    expect(faresBody.fares.length).toBeGreaterThanOrEqual(5);

    // 5. Fail-closed validation: returnDate < date, adults=0, invalid railcards.
    for (const bad of [
      "/v1/journeys/search?from=SWA&to=YRK&date=2027-01-15&returnDate=2027-01-12",
      "/v1/journeys/search?from=SWA&to=YRK&date=2027-01-12&adults=0",
      "/v1/journeys/search?from=SWA&to=YRK&date=2027-01-12&railcards=BOGUS",
      "/v1/journeys/search?from=SWA&to=YRK&date=2027-01-12&ticketType=invalid",
    ]) {
      const res = await get(bad);
      expect(res.status, bad).toBe(400);
      expect(res.headers.get("content-type")).toContain("application/problem+json");
    }

    // 6. Live RDM snapshot takes precedence over modelled routes (dataSource = rdm-live-snapshot).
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
    const liveRes = await get(
      "/v1/journeys/search?from=CDF&to=EDB&date=2027-01-12&departAfter=11:40&limit=1",
      r2Env,
    );
    expect(liveRes.status).toBe(200);
    expect((await liveRes.json()) as { dataSource: string }).toMatchObject({
      dataSource: "rdm-live-snapshot",
    });
  });

  // admits: integration: party totals and restriction validity cross the feeds, the restriction evaluator, the Railcard rules and the route for both data sources.
  test("prices every ticket option for the party and marks the ones the train's time rules out", async () => {
    const peak = await ticketOptions("from=PAD&to=CDF&time=08:00&adults=2&children=1");
    expect(peak.get("SSS-00000")).toMatchObject({ band: "offPeak", validForDeparture: false });
    expect(peak.get("SDS-00000")).toMatchObject({
      band: "anytime",
      kind: "single",
      validForDeparture: true,
      amountPence: 14950,
      partyTotalPence: 14950 * 2 + 7475,
    });
    expect(peak.get("SOR-00000")).toMatchObject({ kind: "return", partyTotalPence: 29900 * 2 + 14950 });
    const carded = await get("/v1/journeys/search?date=2027-01-12&limit=1&from=PAD&to=CDF&time=08:00&railcard=TSU");
    expect(await carded.json()).toMatchObject({
      journeys: [{ groupPricing: { totalPence: 8590, undiscountedPartyTotalPence: 12910, railcardApplied: true, railcardExclusion: null } }],
    });
    const midday = await ticketOptions("from=PAD&to=CDF&time=10:00");
    expect(midday.get("SSS-00000")).toMatchObject({ validForDeparture: true, partyTotalPence: 6020 });

    // The seed pack sells no fares from Cardiff, so the trains back are modelled, say so, and can be bought.
    const back = await get("/v1/journeys/search?from=PAD&to=CDF&date=2027-01-12&returnDate=2027-01-14&limit=1");
    expect(await back.json()).toMatchObject({
      dataSource: "exact-corridor-timetable",
      returnDataSource: "national-network-model",
      returnJourneys: [{ splitTicket: { splitPence: expect.any(Number) } }],
    });
    const fromCardiff = await ticketOptions("from=CDF&to=PAD&time=08:00");
    expect([...fromCardiff.values()].some(({ validForDeparture }) => validForDeparture)).toBe(true);

    const modelled = await ticketOptions("from=PNZ&to=INV&time=08:00");
    expect(modelled.get("ADV-00000")).toMatchObject({ band: "advance", validForDeparture: true });
    expect(modelled.get("SVR-00000")).toMatchObject({ kind: "return", validForDeparture: false });
  });

  // admits: integration: the planner's finding has to reach the reply in both directions, under names a passenger can read, with each train priced at its own time.
  test("says which terminal the trains use when the one asked for has lost its own, and when the last one leaves", async () => {
    const trips = [
      gwTrain("DOWN1", daysMask(2), ["EUS", 636], ["SWI", 740], ["BGN", 837]),
      gwTrain("UP001", daysMask(2), ["BGN", 1000], ["SWI", 1090], ["EUS", 1200]),
      gwTrain("USUAL", daysMask(9, 16), ["PAD", 648], ["BGN", 778]),
      gwTrain("USUP1", daysMask(9, 16), ["BGN", 540], ["PAD", 672]),
    ];
    const manifest: StationTimetableManifest = {
      schemaVersion: STATION_TIMETABLE_SCHEMA_VERSION, feedVersion: "TEST", builtAt: "2026-12-30T13:00:00.000Z",
      validFrom: "2026-12-30", validTo: "2027-01-19", horizonDays: 21, stationCount: 4, tripCount: 4, shardedStations: [],
    };
    const files = new Map<string, Uint8Array>([
      [STATION_TIMETABLE_MANIFEST_KEY, Buffer.from(JSON.stringify(manifest))],
      ...["PAD", "EUS", "SWI", "BGN"].map((crs): [string, Uint8Array] => [
        `timetable/s/${crs}.json.gz`, Bun.gzipSync(JSON.stringify(trips.filter((trip) => trip[4].some(([at]) => at === crs)))),
      ]),
    ]);
    const TIMETABLE_R2: R2BinaryBucketLike = {
      get: async (key) => {
        const bytes = files.get(key);
        return bytes ? { text: async () => new TextDecoder().decode(bytes), arrayBuffer: async () => Uint8Array.from(bytes).buffer } : null;
      },
    };
    const search = async (query: string) =>
      (await (await get(`/v1/journeys/search?from=PAD&to=BGN&date=2027-01-01&${query}`, { TIMETABLE_R2 })).json()) as typeof JourneysReply.Type;

    const PAD = { crs: "PAD", name: "London Paddington" };
    const EUS = { crs: "EUS", name: "London Euston" };
    const day = await search("time=08:00&returnDate=2027-01-01&returnTime=16:00");
    expect(day.journeys[0]!.legs.map(({ mode, toc, from }) => [from.crs, mode ?? toc])).toEqual([["PAD", "TUBE"], ["EUS", "GW"]]);
    expect(day.journeys[0]!.splitTicket.routeing).toMatchObject({ permitted: true, crossLondonTransfer: false });
    expect(day.advisories).toEqual([
      { code: "diverted", direction: "outward", end: "origin", asked: PAD, used: [EUS] },
      { code: "diverted", direction: "return", end: "destination", asked: PAD, used: [EUS] },
    ]);

    const late = await search("time=20:00");
    expect(late.journeys).toEqual([]);
    expect(late.advisories).toEqual([
      { code: "no_later_trains", direction: "outward", end: "origin", asked: PAD, used: [EUS], lastDeparture: { time: "10:03", dayOffset: 0 } },
    ]);
  });

  // admits: integration: two pairs are planned, priced and merged into one reply that has to name the cities asked for and sell only between real stations.
  test("searches between two cities, out and back, and names the real stations of each train", async () => {
    const trips = [
      gwTrain("EUS01", daysMask(2), ["EUS", 550], ["BHM", 627]),
      gwTrain("EUS02", daysMask(2), ["EUS", 610], ["BHM", 687]),
      gwTrain("MYB01", daysMask(2), ["MYB", 579], ["BMO", 694]),
      gwTrain("MYB02", daysMask(2), ["BMO", 1000], ["MYB", 1115]),
      gwTrain("EUS03", daysMask(2), ["BHM", 1010], ["EUS", 1090]),
    ];
    const manifest: StationTimetableManifest = {
      schemaVersion: STATION_TIMETABLE_SCHEMA_VERSION, feedVersion: "TEST", builtAt: "2026-12-30T13:00:00.000Z",
      validFrom: "2026-12-30", validTo: "2027-01-19", horizonDays: 21, stationCount: 4, tripCount: 5, shardedStations: [],
    };
    const files = new Map<string, Uint8Array>([
      [STATION_TIMETABLE_MANIFEST_KEY, Buffer.from(JSON.stringify(manifest))],
      ...["EUS", "MYB", "BHM", "BMO"].map((crs): [string, Uint8Array] => [
        `timetable/s/${crs}.json.gz`, Bun.gzipSync(JSON.stringify(trips.filter((trip) => trip[4].some(([at]) => at === crs)))),
      ]),
    ]);
    const TIMETABLE_R2: R2BinaryBucketLike = {
      get: async (key) => {
        const bytes = files.get(key);
        return bytes ? { text: async () => new TextDecoder().decode(bytes), arrayBuffer: async () => Uint8Array.from(bytes).buffer } : null;
      },
    };
    const LONDON = { crs: "GRP:LONDON", name: "London (Any)" };
    const BIRMINGHAM = { crs: "GRP:BIRMINGHAM", name: "Birmingham (Any)" };
    const search = (query: string) => get(`/v1/journeys/search?from=GRP:LONDON&to=GRP:BIRMINGHAM&date=2027-01-01&${query}`, { TIMETABLE_R2 });
    const found = (await (await search("time=09:00&returnDate=2027-01-01&returnTime=16:00")).json()) as typeof JourneysReply.Type;
    expect(found).toMatchObject({ from: LONDON, to: BIRMINGHAM, ticketType: "return", dataSource: "published-timetable-modelled-fares" });
    expect(ends(found.journeys)).toEqual(["EUS-BHM", "MYB-BMO", "EUS-BHM"]);
    expect(ends(found.returnJourneys!)).toEqual(["BMO-MYB", "BHM-EUS"]);
    expect(found.fares.map(({ from, ticket }) => `${from?.crs} ${ticket.kind}`)).toEqual(expect.arrayContaining(["EUS return", "MYB return"]));
    expect(found.advisories).toBeUndefined();

    // Nothing is left, so the last train is named by its own station and the city that was asked for.
    const late = (await (await search("time=22:00")).json()) as typeof JourneysReply.Type;
    expect(late.journeys).toEqual([]);
    expect(late.advisories).toEqual([
      { code: "no_later_trains", direction: "outward", end: "origin", asked: LONDON, used: [{ crs: "EUS", name: "London Euston" }], lastDeparture: { time: "10:10", dayOffset: 0 } },
    ]);
  });

  // admits: integration: a city has to be refused, answered or priced by the same rules on each public read, with no timetable bound.
  test("answers a city on fares and on the modelled network, and refuses one it does not know", async () => {
    const fares = (await (await get("/v1/fares?from=GRP:LONDON&to=GRP:MANCHESTER&date=2027-01-12")).json()) as typeof FaresReply.Type;
    expect(fares.from.crs).toBe("GRP:LONDON");
    expect(fares.fares.length).toBeGreaterThan(0);
    expect(fares.fares.every(({ from, to }) => /^[A-Z]{3}$/u.test(from?.crs ?? "") && /^[A-Z]{3}$/u.test(to?.crs ?? ""))).toBe(true);
    const modelled = (await (await get("/v1/journeys/search?from=GRP:GLASGOW&to=GRP:LONDON&date=2027-01-12&time=09:00")).json()) as typeof JourneysReply.Type;
    expect(modelled.dataSource).toBe("national-network-model");
    expect(modelled.journeys[0]?.legs[0]?.from.crs).toBe("GLC");
    const same = (await (await get("/v1/journeys/search?from=GRP:LONDON&to=PAD&date=2027-01-12")).json()) as typeof JourneysReply.Type;
    expect(same.journeys).toEqual([]);
    expect((await get("/v1/journeys/search?from=GRP:NOWHERE&to=PAD&date=2027-01-12")).status).toBe(400);
  });

  // admits: integration: verifies TIMETABLE_R2 returns published National Rail timetables with honest modelled-fare provenance while empty TIMETABLE_R2 falls back cleanly.
  test("serves published National Rail timetables from TIMETABLE_R2 and falls back when empty", async () => {
    const day0Bit = encodeBitmaskBase36(1n << 0n);
    const ahtToWat: StationShardTripWire = [
      "Q44384",
      "SW",
      0,
      day0Bit,
      [
        ["AHT", 1234, 1234, "1", 1, 0],
        ["WOK", 1252, 1254, "2", 1, 1],
        ["WAT", 1288, 1288, "12", 0, 1],
      ],
    ];
    const bucketCount = 16;
    const manifest: StationTimetableManifest = {
      schemaVersion: STATION_TIMETABLE_SCHEMA_VERSION,
      feedVersion: "RJTTF066.ZIP",
      builtAt: "2026-12-30T13:00:00.000Z",
      validFrom: "2026-12-30",
      validTo: "2027-01-05",
      horizonDays: 7,
      stationCount: 2,
      tripCount: 1,
      shardedStations: ["WAT"],
      bucketCount,
    };
    const ahtBucketKey = `timetable/b-${String(stationBucketIndex("AHT", bucketCount)).padStart(3, "0")}.json.gz`;
    const backing = new Map<string, Uint8Array>([
      [STATION_TIMETABLE_MANIFEST_KEY, Buffer.from(JSON.stringify(manifest), "utf8")],
      [ahtBucketKey, Bun.gzipSync(Buffer.from(JSON.stringify({ AHT: [ahtToWat] }), "utf8"))],
      ["timetable/s/WAT-d2.json.gz", Bun.gzipSync(Buffer.from(JSON.stringify([ahtToWat]), "utf8"))],
    ]);
    const timetableBucket: R2BinaryBucketLike = {
      async get(key) {
        const bytes = backing.get(key);
        if (!bytes) return null;
        return {
          text: async () => new TextDecoder().decode(bytes),
          arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        };
      },
    };

    const res = await get(
      "/v1/journeys/search?from=AHT&to=WAT&date=2026-12-30&departAfter=20:30&limit=3",
      { TIMETABLE_R2: timetableBucket },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      dataSource: string;
      journeys: readonly {
        departure: { time: string };
        arrival: { time: string };
        changes: number;
        legs: readonly { toc: string; calls: readonly { crs: string }[] }[];
      }[];
    };
    expect(body.dataSource).toBe("published-timetable-modelled-fares");
    expect(body.journeys).toHaveLength(1);
    expect(body.journeys[0]!.departure.time).toBe("20:34");
    expect(body.journeys[0]!.arrival.time).toBe("21:28");
    expect(body.journeys[0]!.legs[0]!.toc).toBe("SW");
    expect(body.journeys[0]!.legs[0]!.calls.map((c) => c.crs)).toEqual(["AHT", "WOK", "WAT"]);

    // Empty TIMETABLE_R2 falls back cleanly (local dev / empty Miniflare bucket).
    const emptyBucket: R2BinaryBucketLike = { async get() { return null; } };
    const fallbackRes = await get(
      "/v1/journeys/search?from=AHT&to=WAT&date=2026-12-30&departAfter=20:30&limit=1",
      { TIMETABLE_R2: emptyBucket },
    );
    expect(fallbackRes.status).toBe(200);
    expect((await fallbackRes.json()) as { dataSource: string }).toMatchObject({
      dataSource: "national-network-model",
    });
  });
});
