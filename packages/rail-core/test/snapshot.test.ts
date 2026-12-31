import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  buildPartitionedSnapshot,
  buildRailDataset,
  createSnapshotLoader,
  findFares,
  fnv1a64Hex,
  kvSnapshotStore,
  memorySnapshotStore,
  optimizeJourneySplit,
  planJourneys,
  r2SnapshotStore,
  searchStations,
  seedFeeds,
  toIsoDate,
  writeSnapshotToStore,
  type KvNamespaceLike,
  type R2BucketLike,
  type RailFeeds,
} from "../src/index.ts";

const TUESDAY = toIsoDate("2027-01-12")!;
const HOLIDAY = toIsoDate("2027-01-01")!;

function row(width: number, cells: Readonly<Record<number, string>>): string {
  let line = "";
  for (const [col, val] of Object.entries(cells)) line = line.padEnd(Number(col) - 1) + val;
  return `${line.padEnd(width)}\r\n`;
}

function hhmm(m: number): string {
  return `${String(Math.floor(m / 60) % 24).padStart(2, "0")}${String(m % 60).padStart(2, "0")}`;
}

function makeRichCorridorFeeds(): RailFeeds {
  const base = seedFeeds();
  // Make BPW<->CDF reversible + add a cross-London train + AA divide portion + .NFO override.
  const ffl = base.ffl.replace("RF3899323099903000AS", "RF3899323099903000AR");
  const extraMca =
    row(80, { 1: "AANP91001P910022612132705151111100VVSDIDCOTP", 47: "TP", 80: "P" }) +
    row(80, { 1: "BSNP910012612132705151111100", 30: "PXX", 80: "P" }) +
    row(80, { 1: "BX", 12: "GWY" }) +
    row(80, { 1: "LO", 3: "PADTON", 11: "0800", 16: "0800", 30: "TB" }) +
    row(80, { 1: "LI", 3: "DIDCOTP", 11: "0840", 16: "0843", 26: "08400843", 43: "T" }) +
    row(80, { 1: "LT", 3: "BRSTLTM", 11: "0930", 16: "0930", 26: "TF" }) +
    row(80, { 1: "BSNP910022612132705151111100", 30: "PXX", 80: "P" }) +
    row(80, { 1: "BX", 12: "GWY" }) +
    row(80, { 1: "LO", 3: "DIDCOTP", 11: "0842", 16: "0842", 30: "TB" }) +
    row(80, { 1: "LT", 3: "SDON", 11: "0905", 16: "0905", 26: "TF" }) +
    row(80, { 1: "BSNX143602612132705151111100", 30: "PXX", 80: "P" }) +
    row(80, { 1: "BX", 12: "GRY" }) +
    row(80, { 1: "LO", 3: "KNGX", 11: "1436", 16: "1436", 30: "TB" }) +
    row(80, { 1: "LI", 3: "YORK", 11: "1630", 16: "1633", 26: "16301633", 43: "T" }) +
    row(80, { 1: "LT", 3: "EDINBUR", 11: "1855", 16: "1855", 26: "TF" });

  const nfo =
    row(67, {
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
    }) +
    row(67, {
      1: "R",
      2: "1072",
      6: "3149",
      10: "00000",
      18: "SDS",
      21: "O",
      22: "31122999",
      30: "01012026",
      38: "01012026",
      46: "N",
      47: "00002950",
      55: "00001475",
      65: "Y",
      66: "N",
      67: "N",
    });

  return { ...base, ffl, mca: extraMca + base.mca, nfo };
}

/** Synthesizes a realistic multi-corridor national-scale RSPS5045/5046 refresh slice for Worker-limit measurement. */
function makeSyntheticNationalScaleFeeds(): RailFeeds {
  const base = seedFeeds();
  const stationCount = 240;
  const msnLines: string[] = [];
  const locLines: string[] = [];
  const extraStations: Array<{ crs: string; tiploc: string; nlc: string }> = [];

  for (let i = 0; i < stationCount; i++) {
    const c1 = String.fromCharCode(65 + Math.floor(i / 26));
    const c2 = String.fromCharCode(65 + (i % 26));
    const crs = `Z${c1}${c2}`;
    const tiploc = `ZTIP${String(i).padStart(3, "0")}`;
    const nlc = `5${String(i).padStart(3, "0")}`;
    extraStations.push({ crs, tiploc, nlc });
    msnLines.push(
      row(82, {
        1: "A",
        6: `SYNTHETIC STATION ${String(i).padStart(3, "0")}`,
        36: "0",
        37: tiploc,
        44: crs,
        50: `${crs}14000`,
        59: `62000 5`,
      }),
    );
    locLines.push(
      row(75, {
        1: `RL70${nlc}0311229990104202501042025`,
        34: `70 ${nlc}`,
        41: `SYNTH STN ${String(i).padStart(3, "0")}`,
        57: crs,
        70: nlc,
      }),
    );
  }

  // 1,600 weekday schedules, each with 12 non-public passing points + 5 public stops (~27,200 CIF rows).
  const mcaLines: string[] = [];
  for (let s = 0; s < 1600; s++) {
    const uid = `N${String(s).padStart(5, "0")}`;
    const startIdx = (s * 7) % (stationCount - 6);
    const baseMin = 360 + (s % 900);
    const days = s % 5 === 0 ? "0000011" : "1111100";
    mcaLines.push(row(80, { 1: `BSN${uid}261213270228${days}`, 30: "PXX", 80: "P" }));
    mcaLines.push(row(80, { 1: "BX", 12: "GWY" }));
    const s0 = extraStations[startIdx]!;
    mcaLines.push(
      row(80, { 1: "LO", 3: s0.tiploc, 11: hhmm(baseMin), 16: hhmm(baseMin), 30: "TB" }),
    );
    let cursor = baseMin;
    for (let stop = 1; stop <= 4; stop++) {
      // 3 non-public passing timing points before each public stop (typical GB CIF ratio).
      for (let p = 0; p < 3; p++) {
        cursor += 2;
        mcaLines.push(
          row(80, { 1: "LI", 3: `PASS${String(p).padStart(3, "0")}`, 21: `${hhmm(cursor)} `, 26: "00000000" }),
        );
      }
      cursor += 8;
      const st = extraStations[startIdx + stop]!;
      const arr = hhmm(cursor);
      const dep = hhmm(cursor + 1);
      if (stop === 4) {
        mcaLines.push(row(80, { 1: "LT", 3: st.tiploc, 11: arr, 16: arr, 26: "TF" }));
      } else {
        mcaLines.push(
          row(80, { 1: "LI", 3: st.tiploc, 11: arr, 16: dep, 26: `${arr}${dep}`, 43: "T" }),
        );
      }
    }
  }

  // 12,000 flows * 3 fares = 36,000 flow fares + 6,000 .NFO overrides (half composite N pruned).
  const fflLines: string[] = [];
  let flowSeq = 1000;
  for (let o = 0; o < stationCount; o++) {
    const orig = extraStations[o]!.nlc;
    for (let step = 1; step <= 50; step++) {
      const dest = extraStations[(o + step) % stationCount]!.nlc;
      const fid = String(flowSeq++).padStart(7, "0");
      const basePence = 500 + step * 125;
      fflLines.push(`RF${orig}${dest}00000000AS3112299901042025GWR00N${fid}\r\n`);
      fflLines.push(`RT${fid}SDS${String(basePence).padStart(8, "0")}  \r\n`);
      fflLines.push(`RT${fid}SVS${String(basePence - 150).padStart(8, "0")}YC\r\n`);
      fflLines.push(`RT${fid}FDS${String(basePence + 900).padStart(8, "0")}  \r\n`);
    }
  }

  const nfoLines: string[] = [];
  for (let i = 0; i < 6000; i++) {
    const orig = extraStations[i % stationCount]!.nlc;
    const dest = extraStations[(i * 13 + 7) % stationCount]!.nlc;
    const composite = i % 2 === 0 ? "Y" : "N";
    nfoLines.push(
      row(67, {
        1: "R",
        2: orig,
        6: dest,
        10: "00000",
        18: "SDS",
        21: "O",
        22: "31122999",
        30: "01042025",
        38: "01042025",
        46: "N",
        47: String(750 + (i % 4000)).padStart(8, "0"),
        55: "99999999",
        65: composite,
        66: "N",
        67: "N",
      }),
    );
  }

  return {
    ...base,
    msn: base.msn + msnLines.join(""),
    loc: base.loc + locLines.join(""),
    mca: base.mca + mcaLines.join(""),
    ffl: base.ffl + fflLines.join(""),
    nfo: nfoLines.join(""),
  };
}

describe("partitioned RDM snapshot builder & Worker-safe loader", () => {
  // admits: integration: partitioned shard build and lazy reassembly must match full in-memory RailDataset across stations, fares, reversible flows, .NFO, AA portions, .ALF transfers, and Condition 19 splits.
  test("matches monolithic RailDataset across stations, fares, reversible flows, .NFO, AA, .ALF, and splits", async () => {
    const feeds = makeRichCorridorFeeds();
    const monolithic = await Effect.runPromise(buildRailDataset(feeds));
    const built = await Effect.runPromise(
      buildPartitionedSnapshot(feeds, { fareShardCount: 16 }),
    );
    const store = memorySnapshotStore();
    await Effect.runPromise(writeSnapshotToStore(built, store));

    const loader = createSnapshotLoader(store);

    // 1. Station search loads only manifest + core (0 timetable shards, 0 fare shards).
    const stationDs = await Effect.runPromise(loader.loadStationsDataset());
    expect(searchStations(stationDs, "LON", 10)).toEqual(searchStations(monolithic, "LON", 10));
    expect(loader.stats()).toMatchObject({
      manifestLoads: 1,
      coreLoads: 1,
      timetableShardLoads: 0,
      fareShardLoads: 0,
    });

    // 2. Fare lookup matches for normal flows, reversible flows (BPW -> CDF), and .NFO overrides (PAD->RDG, CDF->EDB).
    for (const [from, to] of [
      ["PAD", "RDG"],
      ["BPW", "CDF"],
      ["CDF", "EDB"],
      ["KGX", "EDB"],
    ] as const) {
      const fareDs = await Effect.runPromise(loader.loadFaresDataset(from, TUESDAY));
      expect(findFares(fareDs, from, to, TUESDAY)).toEqual(
        findFares(monolithic, from, to, TUESDAY),
      );
    }
    expect(loader.stats().timetableShardLoads).toBe(0);

    // 3. Timetable queries match on normal weekday, holiday cancellation, AA divide, and ALF cross-London transfer.
    const ttDs = await Effect.runPromise(loader.loadTimetableDataset(TUESDAY));
    for (const [from, to, departAfter] of [
      ["KGX", "DHM", 480],
      ["PAD", "SWI", 480],
      ["CDF", "EDB", 700],
    ] as const) {
      expect(planJourneys(ttDs, { from, to, date: TUESDAY, departAfter, limit: 3 })).toEqual(
        planJourneys(monolithic, { from, to, date: TUESDAY, departAfter, limit: 3 }),
      );
    }
    const holidayDs = await Effect.runPromise(loader.loadTimetableDataset(HOLIDAY));
    expect(
      planJourneys(holidayDs, { from: "KGX", to: "DHM", date: HOLIDAY, departAfter: 480, limit: 3 }),
    ).toEqual([]);

    // 4. Split-ticket optimization over cross-London .ALF + .NFO and ECML PBO split matches monolith exactly.
    const crossLondon = planJourneys(ttDs, {
      from: "CDF",
      to: "EDB",
      date: TUESDAY,
      departAfter: 700,
      limit: 1,
    })[0]!;
    const crossOrigins = [
      ...new Set(crossLondon.legs.flatMap((l) => l.calls.map((c) => c.crs))),
    ];
    const journeyDs = await Effect.runPromise(loader.loadJourneyDataset(TUESDAY, crossOrigins));
    const snapSplit = await Effect.runPromise(
      optimizeJourneySplit({ dataset: journeyDs, journey: crossLondon, date: TUESDAY }),
    );
    const monoSplit = await Effect.runPromise(
      optimizeJourneySplit({ dataset: monolithic, journey: crossLondon, date: TUESDAY }),
    );
    expect(snapSplit).toEqual(monoSplit);
  });

  // admits: boundary-io: R2/KV adapters, atomic manifest-last publication, bounded LRU eviction, and fail-closed corruption checks cross real store boundaries.
  test("supports R2 and KV adapters, writes manifest last, enforces LRU eviction, and fails closed on corruption", async () => {
    const feeds = makeRichCorridorFeeds();
    const built = await Effect.runPromise(
      buildPartitionedSnapshot(feeds, { fareShardCount: 32 }),
    );

    // Verify atomic manifest-last write order via R2 adapter with prefix.
    const r2Map = new Map<string, string>();
    const writeOrder: string[] = [];
    const fakeR2: R2BucketLike = {
      async get(key) {
        const text = r2Map.get(key);
        return text === undefined ? null : { text: async () => text };
      },
      async put(key, value) {
        writeOrder.push(key);
        r2Map.set(key, value);
      },
    };
    const r2Store = r2SnapshotStore(fakeR2, "/rdm/2027-01/");
    await Effect.runPromise(writeSnapshotToStore(built, r2Store));
    expect(writeOrder.at(-1)).toBe("rdm/2027-01/manifest.json");

    // Verify KV adapter + bounded LRU eviction (`maxCachedFareShards: 1`).
    const kvMap = new Map<string, string>();
    const fakeKv: KvNamespaceLike = {
      async get(key) {
        return kvMap.get(key) ?? null;
      },
      async put(key, value) {
        kvMap.set(key, value);
      },
    };
    const kvStore = kvSnapshotStore(fakeKv, "snap");
    await Effect.runPromise(writeSnapshotToStore(built, kvStore));
    const boundedLoader = createSnapshotLoader(kvStore, {
      maxCachedFareShards: 1,
      maxCachedTimetableShards: 1,
    });
    await Effect.runPromise(boundedLoader.loadFaresDataset("PAD", TUESDAY));
    await Effect.runPromise(boundedLoader.loadFaresDataset("KGX", TUESDAY));
    await Effect.runPromise(boundedLoader.loadFaresDataset("CDF", TUESDAY));
    await Effect.runPromise(boundedLoader.loadFaresDataset("BPW", TUESDAY));
    expect(boundedLoader.stats().cachedFareShards).toBeLessThanOrEqual(1);
    expect(boundedLoader.stats().evictions).toBeGreaterThan(0);

    // Fail-closed: missing manifest.
    const emptyLoader = createSnapshotLoader(memorySnapshotStore());
    const missingErr = await Effect.runPromise(Effect.flip(emptyLoader.loadStationsDataset()));
    expect(missingErr).toMatchObject({ _tag: "SnapshotLoadError", reason: "manifest_missing" });

    // Fail-closed: unsupported schemaVersion in manifest.
    const badSchemaStore = memorySnapshotStore({
      "manifest.json": JSON.stringify({ ...built.manifest, schemaVersion: 99 }),
    });
    const schemaErr = await Effect.runPromise(
      Effect.flip(createSnapshotLoader(badSchemaStore).getManifest()),
    );
    expect(schemaErr).toMatchObject({ _tag: "SnapshotLoadError", reason: "manifest_invalid_schema" });

    // Fail-closed: tampered shard content triggers checksum mismatch.
    const tampered = memorySnapshotStore(built.shards);
    tampered.entries.set("core.json", `${tampered.entries.get("core.json")!} `);
    const hashErr = await Effect.runPromise(
      Effect.flip(createSnapshotLoader(tampered).loadStationsDataset()),
    );
    expect(hashErr).toMatchObject({
      _tag: "SnapshotLoadError",
      reason: "shard_checksum_mismatch",
      key: "core.json",
    });
  });

  // admits: integration: proves partitioned national-scale snapshot shards, cold/warm query latency, and isolate cache memory stay inside Cloudflare Worker limits.
  test("measures national-scale partitioned snapshot size, shard bounds, and Worker query latency", async () => {
    const feeds = makeSyntheticNationalScaleFeeds();
    const rawFeedBytes =
      feeds.msn.length +
      feeds.mca.length +
      feeds.loc.length +
      feeds.ffl.length +
      (feeds.nfo?.length ?? 0);

    const built = await Effect.runPromise(
      buildPartitionedSnapshot(feeds, { fareShardCount: 128 }),
    );
    const store = memorySnapshotStore();
    await Effect.runPromise(writeSnapshotToStore(built, store));
    const loader = createSnapshotLoader(store, { maxCacheBytes: 8 * 1024 * 1024 });

    // Cold query: station search + fare lookup + journey planning on synthetic national scale.
    const coldStart = performance.now();
    const ds = await Effect.runPromise(loader.loadJourneyDataset(TUESDAY, ["ZAA", "ZAB"]));
    const fares = findFares(ds, "ZAA", "ZAB", TUESDAY);
    const journeys = planJourneys(ds, {
      from: "ZAA",
      to: "ZAE",
      date: TUESDAY,
      departAfter: 360,
      limit: 3,
    });
    const coldMs = performance.now() - coldStart;

    // Warm cached query.
    const warmStart = performance.now();
    const warmDs = await Effect.runPromise(loader.loadJourneyDataset(TUESDAY, ["ZAA", "ZAB"]));
    const warmFares = findFares(warmDs, "ZAA", "ZAB", TUESDAY);
    const warmMs = performance.now() - warmStart;

    const loaderStats = loader.stats();
    expect(fares.length).toBeGreaterThan(0);
    expect(warmFares.length).toBe(fares.length);
    expect(journeys.length).toBeGreaterThan(0);
    expect(rawFeedBytes).toBeGreaterThan(4 * 1024 * 1024);

    // Worker isolate & KV/R2 shard ceilings:
    // - Max single fare shard well under 512 KiB (Cloudflare KV value cap is 25 MiB)
    // - Max single timetable shard well under 2 MiB (passing timing points stripped)
    // - Core metadata shard well under 1 MiB
    // - Isolate shard cache strictly under 8 MiB (Cloudflare Worker isolate cap is 128 MiB)
    // - Only 2 fare shards loaded out of 128 for a 2-station query
    expect(built.stats.maxFareShardBytes).toBeLessThan(512 * 1024);
    expect(built.stats.maxTimetableShardBytes).toBeLessThan(2 * 1024 * 1024);
    expect(built.stats.coreBytes).toBeLessThan(1024 * 1024);
    expect(loaderStats.fareShardLoads).toBeLessThanOrEqual(2);
    expect(loaderStats.timetableShardLoads).toBeLessThanOrEqual(2);
    expect(loaderStats.cachedBytes).toBeLessThan(8 * 1024 * 1024);
    expect(coldMs).toBeLessThan(500);
    expect(warmMs).toBeLessThan(50);
  });
});

// admits: boundary-io: stored shard bytes are untyped, so a fare that is not whole pence must be refused at decode.
test("refuses a fare shard whose amount is not whole pence, even with a matching checksum", async () => {
  const built = await Effect.runPromise(buildPartitionedSnapshot(seedFeeds(), { fareShardCount: 1 }));
  const [key, raw] = [...built.shards].find(([, text]) => text.includes('"fares":[['))!;
  const wire = JSON.parse(raw) as { fares: unknown[][] };
  wire.fares[0]![2] = 10.5;
  const altered = JSON.stringify(wire);
  const store = memorySnapshotStore(built.shards);
  store.entries.set(key, altered);
  store.entries.set("manifest.json", store.entries.get("manifest.json")!.replace(fnv1a64Hex(raw), fnv1a64Hex(altered)));
  const error = await Effect.runPromise(Effect.flip(createSnapshotLoader(store).loadFaresDataset("PAD", TUESDAY)));
  expect(error).toMatchObject({ _tag: "SnapshotLoadError", reason: "shard_invalid_schema", key });
});
