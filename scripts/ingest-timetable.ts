/**
 * Builds station-indexed gzipped published National Rail timetable shards from a GTFS National
 * Rail feed directory (built from RDG RSPS5046 CIF timetables) and optionally uploads them to
 * Cloudflare R2 (`open-gbr-rdm-snapshots`) via the GA `cf` CLI (zero `wrangler`), writing
 * `timetable/manifest.json` last for atomic cutover.
 *
 * Usage:
 *   bun scripts/ingest-timetable.ts --dir /path/to/gtfs-nr --out /path/to/shards
 *   CLOUDFLARE_ACCOUNT_ID=<32-hex> bun scripts/ingest-timetable.ts --dir /path/to/gtfs-nr --bucket open-gbr-rdm-snapshots
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import {
  STATION_TIMETABLE_MANIFEST_KEY,
  STATION_TIMETABLE_SCHEMA_VERSION,
  createStationTimetablePlanner,
  encodeBitmaskBase36,
  memoryStationTimetableStore,
  stationBucketIndex,
  toIsoDate,
  type IsoDate,
  type StationShardCallWire,
  type StationShardTripWire,
  type StationTimetableManifest,
} from "../packages/rail-core/src/index.ts";

const ROOT = resolve(import.meta.dir, "..");
const CF_BIN = join(ROOT, "node_modules", ".bin", "cf");
const DEFAULT_HORIZON_DAYS = 91;
/** Stations with raw single-shard JSON above this threshold are sharded by day-of-week (`d0..d6`). */
const DOW_SHARD_THRESHOLD_BYTES = 2 * 1024 * 1024;
/** Hash buckets for non-sharded stations so total R2 uploads stay well under 1,200 req/5min. */
const DEFAULT_STATION_BUCKET_COUNT = 256;
const DEFAULT_CONCURRENCY = 16;

interface IngestOptions {
  readonly dir: string;
  readonly out?: string;
  readonly bucket?: string;
  readonly feedVersion?: string;
  readonly startDate?: string;
  readonly horizonDays: number;
  readonly concurrency: number;
}

function parseArgs(argv: readonly string[]): IngestOptions {
  let dir = "";
  let out: string | undefined;
  let bucket: string | undefined;
  let feedVersion: string | undefined;
  let startDate: string | undefined;
  let horizonDays = DEFAULT_HORIZON_DAYS;
  let concurrency = DEFAULT_CONCURRENCY;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--dir") dir = argv[++i] ?? "";
    else if (arg === "--out") out = argv[++i];
    else if (arg === "--bucket") bucket = argv[++i];
    else if (arg === "--feed-version") feedVersion = argv[++i];
    else if (arg === "--start-date") startDate = argv[++i];
    else if (arg === "--horizon-days") horizonDays = Number(argv[++i] ?? DEFAULT_HORIZON_DAYS);
    else if (arg === "--concurrency") concurrency = Number(argv[++i] ?? DEFAULT_CONCURRENCY);
    else throw new Error(`Unknown flag: ${arg}`);
  }
  if (!dir) {
    throw new Error("Missing --dir <unzipped-gtfs-directory>");
  }
  return {
    dir,
    ...(out ? { out } : {}),
    ...(bucket ? { bucket } : {}),
    ...(feedVersion ? { feedVersion } : {}),
    ...(startDate ? { startDate } : {}),
    horizonDays,
    concurrency: Math.max(1, Math.min(32, Math.trunc(concurrency))),
  };
}

function parseCsvLine(line: string): string[] {
  if (!line.includes('"')) return line.split(",");
  const cols: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cols.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  cols.push(cur);
  return cols;
}

function parseHmsToMinutes(hms: string): number {
  const [h, m] = hms.split(":");
  return Number(h) * 60 + Number(m);
}

function formatYmdToIso(ymd: string): string {
  return `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;
}

interface UniqueTrip {
  readonly uid: string;
  readonly toc: string;
  readonly isBus: 0 | 1;
  bits: bigint;
  readonly calls: readonly StationShardCallWire[];
}

export function buildStationShardsFromGtfs(options: {
  readonly dir: string;
  readonly feedVersion?: string;
  readonly startDate?: string;
  readonly horizonDays: number;
}): {
  readonly manifest: StationTimetableManifest;
  readonly files: Map<string, Uint8Array>;
} {
  const { dir, horizonDays } = options;

  // Read feed_info.txt for default start date & version
  let feedVersion = options.feedVersion ?? "GTFS-NR";
  let startIso = options.startDate;
  const feedInfoPath = join(dir, "feed_info.txt");
  if (existsSync(feedInfoPath)) {
    const lines = readFileSync(feedInfoPath, "utf8").split(/\r?\n/).filter(Boolean);
    if (lines.length >= 2) {
      const headers = parseCsvLine(lines[0]!);
      const row = parseCsvLine(lines[1]!);
      const idxStart = headers.indexOf("feed_start_date");
      const idxVer = headers.indexOf("feed_version");
      if (!startIso && idxStart >= 0 && row[idxStart] && /^\d{8}$/.test(row[idxStart]!)) {
        startIso = formatYmdToIso(row[idxStart]!);
      }
      if (!options.feedVersion && idxVer >= 0 && row[idxVer]) {
        feedVersion = row[idxVer]!;
      }
    }
  }
  if (!startIso) {
    startIso = new Date().toISOString().slice(0, 10);
  }

  // 1. Build date horizon
  const [sy, sm, sd] = startIso.split("-").map(Number);
  const startMs = Date.UTC(sy!, sm! - 1, sd!);
  const dayIso: string[] = [];
  const dayYmd: string[] = [];
  const dayDow: number[] = [];
  for (let d = 0; d < horizonDays; d++) {
    const dt = new Date(startMs + d * 86_400_000);
    const iso = dt.toISOString().slice(0, 10);
    dayIso.push(iso);
    dayYmd.push(iso.replace(/-/g, ""));
    dayDow.push((dt.getUTCDay() + 6) % 7);
  }
  const ymdToDay = new Map<string, number>(dayYmd.map((y, i) => [y, i]));
  const dowMasks: bigint[] = Array.from({ length: 7 }, () => 0n);
  for (let d = 0; d < horizonDays; d++) {
    dowMasks[dayDow[d]!] = dowMasks[dayDow[d]!]! | (1n << BigInt(d));
  }

  // 2. Parse stops.txt -> stop_id -> { crs, platform }
  const stopToCrs = new Map<string, { readonly crs: string; readonly plat: string | null }>();
  const stopLines = readFileSync(join(dir, "stops.txt"), "utf8").split(/\r?\n/);
  const stopHeaders = parseCsvLine(stopLines[0] ?? "");
  const idxStopId = stopHeaders.indexOf("stop_id");
  const idxStopCode = stopHeaders.indexOf("stop_code");
  const idxPlat = stopHeaders.indexOf("platform_code");
  for (let i = 1; i < stopLines.length; i++) {
    const line = stopLines[i];
    if (!line) continue;
    const cols = parseCsvLine(line);
    const stopId = cols[idxStopId] ?? "";
    const crs = (cols[idxStopCode] ?? "").trim().toUpperCase();
    const plat = (idxPlat >= 0 ? cols[idxPlat] : "")?.trim() || null;
    if (/^[A-Z]{3}$/.test(crs)) {
      stopToCrs.set(stopId, { crs, plat });
    }
  }

  // 3. Parse calendar.txt + calendar_dates.txt -> service_id -> 91-day active bitmask
  const serviceBits = new Map<string, bigint>();
  const calPath = join(dir, "calendar.txt");
  if (existsSync(calPath)) {
    for (const line of readFileSync(calPath, "utf8").split(/\r?\n/).slice(1)) {
      if (!line) continue;
      const [sid, mon, tue, wed, thu, fri, sat, sun, start, end] = parseCsvLine(line);
      const flags = [mon, tue, wed, thu, fri, sat, sun];
      let bits = 0n;
      for (let d = 0; d < horizonDays; d++) {
        if (dayYmd[d]! >= start! && dayYmd[d]! <= end! && flags[dayDow[d]!] === "1") {
          bits |= 1n << BigInt(d);
        }
      }
      if (bits !== 0n) serviceBits.set(sid!, bits);
    }
  }
  const calDatesPath = join(dir, "calendar_dates.txt");
  if (existsSync(calDatesPath)) {
    for (const line of readFileSync(calDatesPath, "utf8").split(/\r?\n/).slice(1)) {
      if (!line) continue;
      const [sid, ymd, ex] = parseCsvLine(line);
      const d = ymdToDay.get(ymd!);
      if (d === undefined) continue;
      const bit = 1n << BigInt(d);
      const cur = serviceBits.get(sid!) ?? 0n;
      if (ex === "1") serviceBits.set(sid!, cur | bit);
      else if (ex === "2") serviceBits.set(sid!, cur & ~bit);
    }
  }

  // 4. Parse trips.txt -> active trips
  const tripMeta = new Map<
    string,
    { readonly toc: string; readonly uid: string; readonly bits: bigint; readonly isBus: 0 | 1 }
  >();
  for (const line of readFileSync(join(dir, "trips.txt"), "utf8").split(/\r?\n/).slice(1)) {
    if (!line) continue;
    const [routeId, serviceId, tripId] = parseCsvLine(line);
    const bits = serviceBits.get(serviceId!);
    if (!bits) continue;
    const isBus: 0 | 1 = routeId!.endsWith("_RRB") ? 1 : 0;
    const toc = routeId!.replace(/_RRB$/, "").replace(/^=/, "");
    const uid = tripId!.split("_")[0]!;
    tripMeta.set(tripId!, { toc, uid, bits, isBus });
  }

  // 5. Parse stop_times.txt -> calls per trip
  const rawCallsByTrip = new Map<string, StationShardCallWire[]>();
  const stLines = readFileSync(join(dir, "stop_times.txt"), "utf8").split(/\r?\n/);
  for (let i = 1; i < stLines.length; i++) {
    const line = stLines[i];
    if (!line) continue;
    const cols = line.split(",");
    const tripId = cols[0]!;
    if (!tripMeta.has(tripId)) continue;
    const st = stopToCrs.get(cols[3]!);
    if (!st) continue;
    let list = rawCallsByTrip.get(tripId);
    if (!list) {
      list = [];
      rawCallsByTrip.set(tripId, list);
    }
    const arr = parseHmsToMinutes(cols[1]!);
    const dep = parseHmsToMinutes(cols[2]!);
    const canBoard: 0 | 1 = cols[6] === "1" ? 0 : 1;
    const canAlight: 0 | 1 = cols[7] === "1" ? 0 : 1;
    list.push([st.crs, arr, dep, st.plat, canBoard, canAlight]);
  }

  // 6. Deduplicate identical calling patterns + times by OR-ing active date bitmasks
  const dedup = new Map<string, UniqueTrip>();
  for (const [tripId, calls] of rawCallsByTrip) {
    if (calls.length < 2) continue;
    const meta = tripMeta.get(tripId)!;
    const key = `${meta.toc}|${meta.isBus}|${calls
      .map((c) => `${c[0]}:${c[1]}:${c[2]}:${c[3] ?? ""}:${c[4]}${c[5]}`)
      .join(",")}`;
    const existing = dedup.get(key);
    if (existing) {
      existing.bits |= meta.bits;
    } else {
      dedup.set(key, {
        uid: meta.uid,
        toc: meta.toc,
        isBus: meta.isBus,
        bits: meta.bits,
        calls,
      });
    }
  }

  // 7. Index unique trips by every CRS they call at
  const byStation = new Map<string, UniqueTrip[]>();
  for (const trip of dedup.values()) {
    const seen = new Set<string>();
    for (const call of trip.calls) {
      if (seen.has(call[0])) continue;
      seen.add(call[0]);
      let list = byStation.get(call[0]);
      if (!list) {
        list = [];
        byStation.set(call[0], list);
      }
      list.push(trip);
    }
  }

  // 8. Serialize gzipped station shards: busy hubs by day-of-week (`d0..d6`), remaining stations in 256 hash buckets.
  const files = new Map<string, Uint8Array>();
  const shardedStations: string[] = [];
  const buckets = new Map<number, Record<string, StationShardTripWire[]>>();
  const toWire = (t: UniqueTrip): StationShardTripWire => [
    t.uid,
    t.toc,
    t.isBus,
    encodeBitmaskBase36(t.bits),
    t.calls,
  ];

  for (const crs of [...byStation.keys()].toSorted()) {
    const trips = byStation.get(crs)!;
    const wireTrips = trips.map(toWire);
    const fullJson = JSON.stringify(wireTrips);
    if (Buffer.byteLength(fullJson, "utf8") > DOW_SHARD_THRESHOLD_BYTES) {
      shardedStations.push(crs);
      for (let dow = 0; dow < 7; dow++) {
        const mask = dowMasks[dow]!;
        const dowTrips = trips.filter((t) => (t.bits & mask) !== 0n);
        const dowJson = JSON.stringify(dowTrips.map(toWire));
        files.set(`timetable/s/${crs}-d${dow}.json.gz`, Bun.gzipSync(Buffer.from(dowJson, "utf8")));
      }
    } else {
      const idx = stationBucketIndex(crs, DEFAULT_STATION_BUCKET_COUNT);
      let bucket = buckets.get(idx);
      if (!bucket) {
        bucket = {};
        buckets.set(idx, bucket);
      }
      bucket[crs] = wireTrips;
    }
  }

  for (const [idx, bucket] of buckets) {
    const id = String(idx).padStart(3, "0");
    files.set(
      `timetable/b-${id}.json.gz`,
      Bun.gzipSync(Buffer.from(JSON.stringify(bucket), "utf8")),
    );
  }

  const manifest: StationTimetableManifest = {
    schemaVersion: STATION_TIMETABLE_SCHEMA_VERSION,
    feedVersion,
    builtAt: new Date().toISOString(),
    validFrom: dayIso[0]!,
    validTo: dayIso[dayIso.length - 1]!,
    horizonDays,
    stationCount: byStation.size,
    tripCount: dedup.size,
    shardedStations,
    bucketCount: DEFAULT_STATION_BUCKET_COUNT,
  };
  files.set(
    STATION_TIMETABLE_MANIFEST_KEY,
    Buffer.from(JSON.stringify(manifest), "utf8"),
  );

  return { manifest, files };
}

async function verifyRealRoutes(
  manifest: StationTimetableManifest,
  files: ReadonlyMap<string, Uint8Array>,
): Promise<void> {
  const planner = createStationTimetablePlanner(memoryStationTimetableStore(files));
  const checkDate = toIsoDate(manifest.validFrom)!;
  const normalTuesday = toIsoDate("2027-01-12")!;
  const checks: readonly (readonly [string, string, IsoDate, number, string])[] = [
    ["AHT", "WAT", checkDate, 1200, "SW"],
    ["PAD", "CDF", normalTuesday, 480, "GW"],
    ["KGX", "EDB", checkDate, 480, "GR"],
    ["EUS", "MAN", checkDate, 480, "VT"],
    ["AHT", "EDB", checkDate, 480, "SW"],
  ];
  for (const [from, to, date, departAfter, expectedFirstToc] of checks) {
    const res = await Effect.runPromise(
      planner.planJourneys({ from, to, date, departAfter, limit: 3 }),
    );
    if (!res || res.journeys.length === 0) {
      throw new Error(`Verification failed: 0 journeys found for ${from} -> ${to} on ${date}`);
    }
    const first = res.journeys[0]!;
    const firstToc = first.legs[0]?.toc;
    const depH = String(Math.floor(first.departure / 60)).padStart(2, "0");
    const depM = String(first.departure % 60).padStart(2, "0");
    const arrH = String(Math.floor(first.arrival / 60)).padStart(2, "0");
    const arrM = String(first.arrival % 60).padStart(2, "0");
    console.log(
      `  OK ${from} -> ${to}: ${res.journeys.length} trains, first ${depH}:${depM}->${arrH}:${arrM} (${first.changes} chg, TOC=${firstToc}, calls=${first.legs.map((l) => `${l.from}..${l.to}(${l.calls.length})`).join(" + ")})`,
    );
    if (firstToc !== expectedFirstToc) {
      console.warn(`  WARN ${from} -> ${to}: expected first TOC ${expectedFirstToc}, got ${firstToc}`);
    }
  }
}

async function uploadToR2(
  bucket: string,
  accountId: string,
  files: ReadonlyMap<string, Uint8Array>,
  outDir: string,
  concurrency: number,
): Promise<void> {
  const cfBin = existsSync(CF_BIN) ? CF_BIN : "cf";
  // Upload all data shards first, then manifest.json last for atomic cutover.
  const shardKeys = [...files.keys()].filter((k) => k !== STATION_TIMETABLE_MANIFEST_KEY).toSorted();
  const total = shardKeys.length + 1;
  let uploaded = 0;

  const uploadOne = async (key: string): Promise<void> => {
    const filePath = join(outDir, key);
    const contentType = key.endsWith(".gz") ? "application/gzip" : "application/json";
    for (let attempt = 1; attempt <= 4; attempt++) {
      const proc = Bun.spawn(
        [
          cfBin,
          "r2",
          "objects",
          "put",
          key,
          "--bucket-name",
          bucket,
          "--file",
          filePath,
          "--content-type",
          contentType,
        ],
        {
          cwd: ROOT,
          env: { ...process.env, CI: "true", CLOUDFLARE_ACCOUNT_ID: accountId },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      if (exitCode === 0) break;
      const combined = `${stderr}\n${stdout}`;
      if (combined.includes("429") && attempt < 4) {
        const waitMs = 60_000 * attempt;
        console.log(`  Rate-limited on ${key}, waiting ${waitMs / 1000}s (attempt ${attempt}/4)...`);
        await Bun.sleep(waitMs);
        continue;
      }
      throw new Error(`cf r2 objects put ${key} failed (exit ${exitCode}): ${combined.trim()}`);
    }
    uploaded += 1;
    if (uploaded % 100 === 0 || uploaded === total) {
      console.log(`  Uploaded ${uploaded}/${total} objects to R2 bucket ${bucket}`);
    }
  };

  let cursor = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= shardKeys.length) break;
      await uploadOne(shardKeys[idx]!);
    }
  });
  await Promise.all(workers);

  // Atomic cutover: upload manifest.json last
  await uploadOne(STATION_TIMETABLE_MANIFEST_KEY);
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const t0 = performance.now();
  console.log(`==> Building station-indexed timetable shards from ${opts.dir}`);
  const { manifest, files } = buildStationShardsFromGtfs({
    dir: opts.dir,
    ...(opts.feedVersion ? { feedVersion: opts.feedVersion } : {}),
    ...(opts.startDate ? { startDate: opts.startDate } : {}),
    horizonDays: opts.horizonDays,
  });

  let totalBytes = 0;
  for (const buf of files.values()) totalBytes += buf.byteLength;
  console.log(
    `  Built ${files.size} objects (${(totalBytes / 1e6).toFixed(1)} MB gzipped) in ${((performance.now() - t0) / 1000).toFixed(1)}s`,
  );
  console.log(
    `  Feed=${manifest.feedVersion} window=${manifest.validFrom}..${manifest.validTo} stations=${manifest.stationCount} trips=${manifest.tripCount} shardedHubs=${manifest.shardedStations.length}`,
  );

  console.log("==> Verifying real UK routes against built shards");
  await verifyRealRoutes(manifest, files);

  const outDir = opts.out ?? join(dirname(opts.dir), "timetable-shards-out");
  console.log(`==> Writing ${files.size} shards to ${outDir}`);
  for (const [key, buf] of files) {
    const dest = join(outDir, key);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, buf);
  }

  if (opts.bucket) {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? "";
    if (!/^[0-9a-f]{32}$/i.test(accountId)) {
      throw new Error("CLOUDFLARE_ACCOUNT_ID (32-hex) is required when --bucket is passed");
    }
    console.log(`==> Uploading ${files.size} objects to R2 bucket ${opts.bucket} (concurrency=${opts.concurrency})`);
    await uploadToR2(opts.bucket, accountId, files, outDir, opts.concurrency);
    console.log("==> Upload complete (manifest committed atomically last)");
  }
}

if (import.meta.main) {
  await main().catch((err: unknown) => {
    console.error(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
