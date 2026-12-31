/**
 * Partitioned live Rail Data Marketplace (`RSPS5045`/`RSPS5046`/`RSPS5047`) snapshot builder and
 * Cloudflare Worker-safe lazy loader. Pure zero-Node Effect v4 (`@sibylline-labs/hera/core`):
 * no `node:*`, no `cloudflare:*`, no `fetch`, no `Date.now`, no `Math.random`.
 *
 * Partitioning layout:
 * - `manifest.json` — Effect Schema-validated index, shard descriptors, byte sizes, and hashes
 * - `core.json` — stations, TIPLOC map, `.ALF` fixed links, fare locations/groups/clusters,
 *   `.TTY` tickets, `.RTE` routes, `.RST` restrictions, `.RLC`/`.RCM`/`.DIS` railcards, and
 *   `.RGS`/`.RGL`/`.RGR`/`.RGF` Routeing Guide
 * - `tt/<YYYY-MM>-d<0..6>.json` (+ `tt/open-d<0..6>.json` for open-ended schedules) — compact
 *   passenger-only schedules (passing points stripped) and `.MCA` `AA` associations
 * - `fares/b-<NNN>.json` — deterministic origin-NLC-bucketed `.FFL` flows/fares (with reversible
 *   flows indexed in both origin and destination buckets) and `.NFO` non-derivable fare overrides
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HeraError, fn as heraFn } from "@sibylline-labs/hera/core";
import {
  buildRailDataset,
  fareCodesForCrs,
  type RailDataset,
  type RailFeeds,
  type Station,
} from "./dataset.ts";
import {
  OPEN_END,
  addDays,
  weekdayIndex,
  type IsoDate,
} from "./feeds/fixed-width.ts";
import type {
  Dated,
  FareLocation,
  Flow,
  FlowFare,
  NonDerivableFareOverride,
  Restriction,
  TicketType,
} from "./feeds/rsps5045.ts";
import type {
  AssociationCategory,
  AssociationDateIndicator,
  FixedLink,
  FixedLinkMode,
  Schedule,
  ScheduleCall,
  StpIndicator,
  TrainAssociation,
} from "./feeds/rsps5046.ts";
import { isPence } from "./money.ts";
import type { RailcardFeedData } from "./railcards.ts";
import type { RestrictionTable } from "./restrictions.ts";
import type { RouteingGuideData } from "./routeing.ts";

export const SNAPSHOT_SCHEMA_VERSION = 1 as const;
export const DEFAULT_MANIFEST_KEY = "manifest.json";
export const DEFAULT_FARE_SHARD_COUNT = 64;
/** 24 MiB default bounded LRU cache cap — safely under the 128 MiB Cloudflare Worker isolate limit. */
export const DEFAULT_MAX_CACHE_BYTES = 24 * 1024 * 1024;
export const DEFAULT_MAX_TIMETABLE_SHARDS = 8;
export const DEFAULT_MAX_FARE_SHARDS = 32;

const TEXT_ENCODER = new TextEncoder();

/** Store I/O failure — carries key and operation only, never raw upstream error messages. */
export class SnapshotStoreError extends HeraError.define("SnapshotStoreError", {
  code: "service_unavailable",
  status: 503,
  publicMessage: "Rail snapshot storage request failed",
  fields: { key: Schema.String, operation: Schema.String },
}) {}

/** Fail-closed snapshot integrity or schema validation failure. */
export class SnapshotLoadError extends HeraError.define("SnapshotLoadError", {
  code: "service_unavailable",
  status: 503,
  publicMessage: "Rail snapshot is missing, corrupt, or incompatible",
  fields: { reason: Schema.String, key: Schema.String },
}) {}

/** Pure Effect v4 object/KV store contract implemented by R2, KV, and in-memory adapters. */
export interface SnapshotStore {
  readonly get: (key: string) => Effect.Effect<string | null, SnapshotStoreError>;
  readonly put?: (key: string, value: string) => Effect.Effect<void, SnapshotStoreError>;
}

/** Structural subset of Cloudflare `R2ObjectBody` (zero `@cloudflare/workers-types` runtime import). */
export interface R2ObjectBodyLike {
  text(): Promise<string>;
}

/** Structural subset of Cloudflare `R2Bucket`. */
export interface R2BucketLike {
  get(key: string): Promise<R2ObjectBodyLike | null>;
  put?(key: string, value: string): Promise<unknown>;
}

/** Structural subset of Cloudflare `KVNamespace`. */
export interface KvNamespaceLike {
  get(key: string, type?: "text"): Promise<string | null>;
  put?(key: string, value: string): Promise<void>;
}

function normalizePrefix(prefix: string | undefined): string {
  if (!prefix) return "";
  const cleaned = prefix.replace(/^\/+|\/+$/g, "");
  return cleaned ? `${cleaned}/` : "";
}

/** Adapts a Cloudflare `R2Bucket` (or compatible test double) to `SnapshotStore`. */
export function r2SnapshotStore(bucket: R2BucketLike, prefix?: string): SnapshotStore {
  const base = normalizePrefix(prefix);
  const fullKey = (key: string) => `${base}${key}`;
  return {
    get: (key) =>
      Effect.tryPromise({
        try: async () => {
          const obj = await bucket.get(fullKey(key));
          return obj ? await obj.text() : null;
        },
        catch: () => new SnapshotStoreError({ key, operation: "r2.get" }),
      }),
    ...(bucket.put
      ? {
          put: (key: string, value: string) =>
            Effect.tryPromise({
              try: async () => {
                await bucket.put!(fullKey(key), value);
              },
              catch: () => new SnapshotStoreError({ key, operation: "r2.put" }),
            }),
        }
      : {}),
  };
}

/** Adapts a Cloudflare `KVNamespace` (or compatible test double) to `SnapshotStore`. */
export function kvSnapshotStore(kv: KvNamespaceLike, prefix?: string): SnapshotStore {
  const base = normalizePrefix(prefix);
  const fullKey = (key: string) => `${base}${key}`;
  return {
    get: (key) =>
      Effect.tryPromise({
        try: () => kv.get(fullKey(key), "text"),
        catch: () => new SnapshotStoreError({ key, operation: "kv.get" }),
      }),
    ...(kv.put
      ? {
          put: (key: string, value: string) =>
            Effect.tryPromise({
              try: () => kv.put!(fullKey(key), value),
              catch: () => new SnapshotStoreError({ key, operation: "kv.put" }),
            }),
        }
      : {}),
  };
}

/** Pure in-memory `SnapshotStore` backed by a `Map<string, string>` for tests and local runs. */
export function memorySnapshotStore(
  initial?: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): SnapshotStore & { readonly entries: Map<string, string> } {
  const entries = new Map<string, string>();
  if (initial instanceof Map) {
    for (const [k, v] of initial) entries.set(k, v);
  } else if (initial) {
    for (const [k, v] of Object.entries(initial)) entries.set(k, v);
  }
  return {
    entries,
    get: (key) => Effect.sync(() => entries.get(key) ?? null),
    put: (key, value) =>
      Effect.sync(() => {
        entries.set(key, value);
      }),
  };
}

/** Pure deterministic 64-bit FNV-1a hex digest (16 lowercase hex chars, zero crypto/Node imports). */
export function fnv1a64Hex(text: string): string {
  const bytes = TEXT_ENCODER.encode(text);
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= BigInt(bytes[i]!);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

function byteLengthUtf8(text: string): number {
  return TEXT_ENCODER.encode(text).byteLength;
}

/** Deterministic origin-NLC/group/cluster shard bucket index in `[0, shardCount)`. */
export function fareShardBucket(originCode: string, shardCount: number): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < originCode.length; i++) {
    hash ^= originCode.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % shardCount;
}

function fareBucketId(bucket: number): string {
  return String(bucket).padStart(3, "0");
}

export const CoreShardDescriptorSchema = Schema.Struct({
  key: Schema.String,
  bytes: Schema.Number,
  hash: Schema.String,
});

export const TimetableShardDescriptorSchema = Schema.Struct({
  key: Schema.String,
  bytes: Schema.Number,
  hash: Schema.String,
  schedules: Schema.Number,
  associations: Schema.Number,
});

export const FareShardDescriptorSchema = Schema.Struct({
  key: Schema.String,
  bytes: Schema.Number,
  hash: Schema.String,
  flows: Schema.Number,
  fares: Schema.Number,
  nfoOverrides: Schema.Number,
});

export const SnapshotCountsSchema = Schema.Struct({
  stations: Schema.Number,
  schedules: Schema.Number,
  associations: Schema.Number,
  fixedLinks: Schema.Number,
  flows: Schema.Number,
  fares: Schema.Number,
  nfoOverrides: Schema.Number,
  tickets: Schema.Number,
  routes: Schema.Number,
  restrictions: Schema.Number,
  railcards: Schema.Number,
  routeingStations: Schema.Number,
  mapLinks: Schema.Number,
  permittedRoutes: Schema.Number,
  easements: Schema.Number,
});

export const SnapshotManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SNAPSHOT_SCHEMA_VERSION),
  snapshotId: Schema.String,
  validFrom: Schema.NullOr(Schema.String),
  validTo: Schema.NullOr(Schema.String),
  fareShardCount: Schema.Number,
  core: CoreShardDescriptorSchema,
  timetableShards: Schema.Record(Schema.String, TimetableShardDescriptorSchema),
  fareShards: Schema.Record(Schema.String, FareShardDescriptorSchema),
  counts: SnapshotCountsSchema,
  totalBytes: Schema.Number,
});

export type SnapshotManifest = typeof SnapshotManifestSchema.Type;
export type TimetableShardDescriptor = typeof TimetableShardDescriptorSchema.Type;
export type FareShardDescriptor = typeof FareShardDescriptorSchema.Type;

const decodeManifest = Schema.decodeUnknownEffect(SnapshotManifestSchema);

// Compact wire tuples inside JSON shards (keep field overhead minimal inside Workers).
type WireStation = readonly [crs: string, name: string, aliases: readonly string[], changeMinutes: number];
type WireFixedLink = readonly [
  mode: FixedLinkMode,
  from: string,
  to: string,
  minutes: number,
  startMinutes: number,
  endMinutes: number,
  priority: number,
  fromDate: IsoDate | null,
  toDate: IsoDate | null,
  daysRun: string,
];
type WireLocation = readonly [
  uic: string,
  nlc: string,
  description: string,
  crs: string,
  fareGroup: string | null,
  from: IsoDate,
  to: IsoDate,
];
type WireGroupMember = readonly [memberUic: string, groupNlc: string, to: IsoDate];
type WireCluster = readonly [nlc: string, clusterId: string, from: IsoDate, to: IsoDate];
type WireTicket = readonly [
  code: string,
  description: string,
  travelClass: TicketType["travelClass"],
  kind: TicketType["kind"],
  from: IsoDate,
  to: IsoDate,
];
type WireRoute = readonly [code: string, description: string, from: IsoDate, to: IsoDate];

interface CoreShardWire {
  readonly v: typeof SNAPSHOT_SCHEMA_VERSION;
  readonly validFrom: IsoDate | null;
  readonly validTo: IsoDate | null;
  readonly stations: readonly WireStation[];
  readonly crsByTiploc: readonly (readonly [string, string])[];
  readonly fixedLinks: readonly WireFixedLink[];
  readonly locations: readonly WireLocation[];
  readonly groupMembers: readonly WireGroupMember[];
  readonly clusters: readonly WireCluster[];
  readonly tickets: readonly WireTicket[];
  readonly routes: readonly WireRoute[];
  readonly restrictionTable: RestrictionTable;
  readonly railcardData: RailcardFeedData;
  readonly routeingGuide: Omit<RouteingGuideData, "stationNames">;
}

type WireCall = readonly [
  tiploc: string,
  arrival: number | null,
  departure: number | null,
  platform: string | null,
  flags: number,
];

type WireSchedule = readonly [
  uid: string,
  runsFrom: IsoDate,
  runsTo: IsoDate,
  daysRun: string,
  bankHoliday: string | null,
  headcode: string | null,
  stp: StpIndicator,
  toc: string | null,
  calls: readonly WireCall[],
];

type WireAssociation = readonly [
  baseUid: string,
  assocUid: string,
  runsFrom: IsoDate,
  runsTo: IsoDate,
  daysRun: string,
  category: AssociationCategory,
  dateIndicator: AssociationDateIndicator,
  location: string,
  baseSuffix: string | null,
  assocSuffix: string | null,
  passenger: 0 | 1,
  stp: StpIndicator,
];

interface TimetableShardWire {
  readonly v: typeof SNAPSHOT_SCHEMA_VERSION;
  readonly schedules: readonly WireSchedule[];
  readonly associations: readonly WireAssociation[];
}

type WireFlow = readonly [
  lookupOrigin: string,
  lookupDestination: string,
  routeCode: string,
  statusCode: string,
  reversible: 0 | 1,
  from: IsoDate,
  to: IsoDate,
  toc: string,
  flowId: string,
  crossLondonIndicator: "0" | "1" | "2" | "3",
];

type WireFlowFare = readonly [
  flowId: string,
  ticketCode: string,
  pence: number,
  restrictionCode: string | null,
];

type WireNfo = readonly [
  origin: string,
  destination: string,
  routeCode: string,
  railcardCode: string | null,
  ticketCode: string,
  recordType: "N" | "O",
  from: IsoDate,
  to: IsoDate,
  quoteDate: IsoDate | null,
  suppressed: 0 | 1,
  adultPence: number | null,
  childPence: number | null,
  restrictionCode: string | null,
  composite: 0 | 1,
  crossLondon: 0 | 1,
  privateSettlement: 0 | 1,
];

interface FareShardWire {
  readonly v: typeof SNAPSHOT_SCHEMA_VERSION;
  readonly flows: readonly WireFlow[];
  readonly fares: readonly WireFlowFare[];
  readonly nfo: readonly WireNfo[];
}

export interface BuildSnapshotOptions {
  /** Number of origin-NLC fare shards (`1..4096`, default `64`). */
  readonly fareShardCount?: number;
  /** Optional explicit snapshot id; defaults to deterministic content hash. */
  readonly snapshotId?: string;
  /** Drop `.NFO` rows with `composite === false` (RSPS5045 §4.4.3 duplicates of `.FFL`). Default `true`. */
  readonly pruneNonCompositeNfo?: boolean;
}

export interface SnapshotBuildStats {
  readonly totalBytes: number;
  readonly coreBytes: number;
  readonly timetableShardCount: number;
  readonly maxTimetableShardBytes: number;
  readonly fareShardCount: number;
  readonly maxFareShardBytes: number;
  readonly totalShardFiles: number;
}

export interface BuiltPartitionedSnapshot {
  readonly manifest: SnapshotManifest;
  /** Serialized JSON strings keyed by relative shard path (`manifest.json`, `core.json`, `tt/*`, `fares/*`). */
  readonly shards: ReadonlyMap<string, string>;
  readonly stats: SnapshotBuildStats;
}

function monthRange(from: IsoDate, to: IsoDate, maxMonths = 24): readonly string[] {
  const startYear = Number(from.slice(0, 4));
  const startMonth = Number(from.slice(5, 7));
  const endYear = Number(to.slice(0, 4));
  const endMonth = Number(to.slice(5, 7));
  const months: string[] = [];
  let y = startYear;
  let m = startMonth;
  while ((y < endYear || (y === endYear && m <= endMonth)) && months.length < maxMonths) {
    months.push(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return months;
}

function timetableMonthsFor(
  runsFrom: IsoDate,
  runsTo: IsoDate,
  horizonMonths: readonly string[],
): { readonly months: readonly string[]; readonly openEnded: boolean } {
  const openEnded = runsTo === OPEN_END;
  if (horizonMonths.length === 0) {
    return {
      months: openEnded ? [] : monthRange(runsFrom, runsTo),
      openEnded,
    };
  }
  const fromYm = runsFrom.slice(0, 7);
  const toYm = runsTo.slice(0, 7);
  const matched = horizonMonths.filter((ym) => ym >= fromYm && ym <= toYm);
  if (matched.length === 0 && !openEnded) {
    return { months: monthRange(runsFrom, runsTo), openEnded: false };
  }
  return { months: matched, openEnded };
}

function encodeCore(dataset: RailDataset): CoreShardWire {
  const stations: WireStation[] = [];
  for (const s of dataset.stations.values()) {
    stations.push([s.crs, s.name, s.aliases, s.changeMinutes]);
  }
  const crsByTiploc = [...dataset.crsByTiploc.entries()];
  const fixedLinks: WireFixedLink[] = dataset.fixedLinks.map((l) => [
    l.mode,
    l.from,
    l.to,
    l.minutes,
    l.startMinutes,
    l.endMinutes,
    l.priority,
    l.fromDate,
    l.toDate,
    l.daysRun,
  ]);
  const locations: WireLocation[] = [];
  for (const [crs, list] of dataset.locationsByCrs) {
    for (const loc of list) {
      locations.push([loc.uic, loc.nlc, loc.description, crs, loc.fareGroup, loc.from, loc.to]);
    }
  }
  const groupMembers: WireGroupMember[] = [];
  for (const [memberUic, list] of dataset.groupsByMember) {
    for (const g of list) groupMembers.push([memberUic, g.nlc, g.to]);
  }
  const clusters: WireCluster[] = [];
  for (const [nlc, list] of dataset.clustersByNlc) {
    for (const c of list) clusters.push([nlc, c.nlc, c.from, c.to]);
  }
  const tickets: WireTicket[] = [];
  for (const list of dataset.tickets.values()) {
    for (const t of list) {
      tickets.push([t.code, t.description, t.travelClass, t.kind, t.from, t.to]);
    }
  }
  const routes: WireRoute[] = [];
  for (const [code, list] of dataset.routes) {
    for (const r of list) routes.push([code, r.description, r.from, r.to]);
  }
  const { stationNames: _omit, ...routeingWithoutNames } = dataset.routeingGuide;
  return {
    v: SNAPSHOT_SCHEMA_VERSION,
    validFrom: dataset.validFrom,
    validTo: dataset.validTo,
    stations,
    crsByTiploc,
    fixedLinks,
    locations,
    groupMembers,
    clusters,
    tickets,
    routes,
    restrictionTable: dataset.restrictionTable,
    railcardData: dataset.railcardData,
    routeingGuide: routeingWithoutNames,
  };
}

function encodeSchedule(schedule: Schedule, crsByTiploc: ReadonlyMap<string, string>): WireSchedule {
  // Strip non-public passing points and non-CRS TIPLOCs (typically ~75% of raw CIF `.MCA` rows).
  const calls: WireCall[] = [];
  for (const call of schedule.calls) {
    if (!crsByTiploc.has(call.tiploc)) continue;
    if (!call.canBoard && !call.canAlight) continue;
    const flags = (call.canBoard ? 1 : 0) | (call.canAlight ? 2 : 0);
    calls.push([call.tiploc, call.arrival, call.departure, call.platform, flags]);
  }
  return [
    schedule.uid,
    schedule.runsFrom,
    schedule.runsTo,
    schedule.daysRun,
    schedule.bankHoliday,
    schedule.headcode,
    schedule.stp,
    schedule.toc,
    calls,
  ];
}

function encodeAssociation(assoc: TrainAssociation): WireAssociation {
  return [
    assoc.baseUid,
    assoc.assocUid,
    assoc.runsFrom,
    assoc.runsTo,
    assoc.daysRun,
    assoc.category,
    assoc.dateIndicator,
    assoc.location,
    assoc.baseSuffix,
    assoc.assocSuffix,
    assoc.passenger ? 1 : 0,
    assoc.stp,
  ];
}

/**
 * Parses `feeds` through the exact same RSPS5045/5046/5047 parsers as `buildRailDataset` and
 * emits a deterministic, partitioned set of JSON shards plus `manifest.json` sized for Cloudflare
 * Workers R2 / KV storage.
 */
export const buildPartitionedSnapshot = heraFn("RailCore.buildPartitionedSnapshot")(function* (
  feeds: RailFeeds,
  options: BuildSnapshotOptions = {},
) {
  const dataset = yield* buildRailDataset(feeds);
  const fareShardCount = Math.max(
    1,
    Math.min(4096, Math.trunc(options.fareShardCount ?? DEFAULT_FARE_SHARD_COUNT)),
  );
  const pruneNonCompositeNfo = options.pruneNonCompositeNfo ?? true;

  const shards = new Map<string, string>();

  // 1. Core metadata shard.
  const coreKey = "core.json";
  const coreJson = JSON.stringify(encodeCore(dataset));
  const coreBytes = byteLengthUtf8(coreJson);
  const coreHash = fnv1a64Hex(coreJson);
  shards.set(coreKey, coreJson);

  // 2. Partition timetable schedules & associations by `(YYYY-MM, weekday)` (+ `open-d<weekday>`).
  let finiteMaxTo: IsoDate | null = null;
  for (const s of dataset.schedules) {
    if (s.runsTo !== OPEN_END && (finiteMaxTo === null || s.runsTo > finiteMaxTo)) {
      finiteMaxTo = s.runsTo;
    }
  }
  const horizonMonths =
    dataset.validFrom !== null && finiteMaxTo !== null
      ? monthRange(dataset.validFrom, finiteMaxTo)
      : [];

  const ttBuckets = new Map<
    string,
    { schedules: WireSchedule[]; associations: WireAssociation[] }
  >();
  const getTtBucket = (bucketId: string) => {
    let bucket = ttBuckets.get(bucketId);
    if (!bucket) {
      bucket = { schedules: [], associations: [] };
      ttBuckets.set(bucketId, bucket);
    }
    return bucket;
  };

  for (const schedule of dataset.schedules) {
    const encoded = encodeSchedule(schedule, dataset.crsByTiploc);
    // Keep STP cancellations even with 0 calls; drop non-passenger trains with < 2 public calls.
    if (schedule.stp !== "C" && encoded[8].length < 2) continue;
    const { months, openEnded } = timetableMonthsFor(
      schedule.runsFrom,
      schedule.runsTo,
      horizonMonths,
    );
    for (let dow = 0; dow < 7; dow++) {
      if (schedule.daysRun[dow] !== "1") continue;
      for (const ym of months) getTtBucket(`${ym}-d${dow}`).schedules.push(encoded);
      if (openEnded) getTtBucket(`open-d${dow}`).schedules.push(encoded);
    }
  }

  for (const assoc of dataset.associations) {
    const encoded = encodeAssociation(assoc);
    const { months, openEnded } = timetableMonthsFor(assoc.runsFrom, assoc.runsTo, horizonMonths);
    for (let dow = 0; dow < 7; dow++) {
      if (assoc.daysRun[dow] !== "1") continue;
      for (const ym of months) getTtBucket(`${ym}-d${dow}`).associations.push(encoded);
      if (openEnded) getTtBucket(`open-d${dow}`).associations.push(encoded);
    }
  }

  const timetableShards: Record<string, TimetableShardDescriptor> = {};
  let maxTimetableShardBytes = 0;
  for (const bucketId of [...ttBuckets.keys()].toSorted()) {
    const bucket = ttBuckets.get(bucketId)!;
    const key = `tt/${bucketId}.json`;
    const payload: TimetableShardWire = {
      v: SNAPSHOT_SCHEMA_VERSION,
      schedules: bucket.schedules,
      associations: bucket.associations,
    };
    const json = JSON.stringify(payload);
    const bytes = byteLengthUtf8(json);
    const hash = fnv1a64Hex(json);
    shards.set(key, json);
    timetableShards[bucketId] = {
      key,
      bytes,
      hash,
      schedules: bucket.schedules.length,
      associations: bucket.associations.length,
    };
    if (bytes > maxTimetableShardBytes) maxTimetableShardBytes = bytes;
  }

  // 3. Partition flows, fares, and `.NFO` overrides by deterministic origin-NLC bucket.
  const fareBuckets = new Map<
    string,
    { flows: WireFlow[]; fares: WireFlowFare[]; seenFlowIds: Set<string>; nfo: WireNfo[] }
  >();
  const getFareBucket = (originCode: string) => {
    const id = fareBucketId(fareShardBucket(originCode, fareShardCount));
    let bucket = fareBuckets.get(id);
    if (!bucket) {
      bucket = { flows: [], fares: [], seenFlowIds: new Set(), nfo: [] };
      fareBuckets.set(id, bucket);
    }
    return bucket;
  };

  let uniqueFlows = 0;
  const seenGlobalFlowIds = new Set<string>();
  for (const [pairKey, flowList] of dataset.flowsByPair) {
    const sep = pairKey.indexOf(">");
    const lookupOrigin = pairKey.slice(0, sep);
    const lookupDestination = pairKey.slice(sep + 1);
    const bucket = getFareBucket(lookupOrigin);
    for (const flow of flowList) {
      if (!seenGlobalFlowIds.has(flow.flowId)) {
        seenGlobalFlowIds.add(flow.flowId);
        uniqueFlows += 1;
      }
      bucket.flows.push([
        lookupOrigin,
        lookupDestination,
        flow.routeCode,
        flow.statusCode,
        flow.reversible ? 1 : 0,
        flow.from,
        flow.to,
        flow.toc,
        flow.flowId,
        flow.crossLondonIndicator ?? "0",
      ]);
      if (!bucket.seenFlowIds.has(flow.flowId)) {
        bucket.seenFlowIds.add(flow.flowId);
        for (const fare of dataset.faresByFlow.get(flow.flowId) ?? []) {
          bucket.fares.push([fare.flowId, fare.ticketCode, Number(fare.pence), fare.restrictionCode]);
        }
      }
    }
  }

  let totalNfo = 0;
  for (const list of dataset.nfoByPair.values()) {
    for (const o of list) {
      if (pruneNonCompositeNfo && !o.composite) continue;
      totalNfo += 1;
      const bucket = getFareBucket(o.origin);
      bucket.nfo.push([
        o.origin,
        o.destination,
        o.routeCode,
        o.railcardCode,
        o.ticketCode,
        o.recordType,
        o.from,
        o.to,
        o.quoteDate,
        o.suppressed ? 1 : 0,
        o.adultPence === null ? null : Number(o.adultPence),
        o.childPence === null ? null : Number(o.childPence),
        o.restrictionCode,
        o.composite ? 1 : 0,
        o.crossLondon ? 1 : 0,
        o.privateSettlement ? 1 : 0,
      ]);
    }
  }

  const fareShards: Record<string, FareShardDescriptor> = {};
  let maxFareShardBytes = 0;
  for (const bucketId of [...fareBuckets.keys()].toSorted()) {
    const bucket = fareBuckets.get(bucketId)!;
    const key = `fares/b-${bucketId}.json`;
    const payload: FareShardWire = {
      v: SNAPSHOT_SCHEMA_VERSION,
      flows: bucket.flows,
      fares: bucket.fares,
      nfo: bucket.nfo,
    };
    const json = JSON.stringify(payload);
    const bytes = byteLengthUtf8(json);
    const hash = fnv1a64Hex(json);
    shards.set(key, json);
    fareShards[bucketId] = {
      key,
      bytes,
      hash,
      flows: bucket.flows.length,
      fares: bucket.fares.length,
      nfoOverrides: bucket.nfo.length,
    };
    if (bytes > maxFareShardBytes) maxFareShardBytes = bytes;
  }

  let totalFares = 0;
  for (const list of dataset.faresByFlow.values()) totalFares += list.length;
  let totalTickets = 0;
  for (const list of dataset.tickets.values()) totalTickets += list.length;
  let totalRoutes = 0;
  for (const list of dataset.routes.values()) totalRoutes += list.length;

  let shardsTotalBytes = coreBytes;
  for (const d of Object.values(timetableShards)) shardsTotalBytes += d.bytes;
  for (const d of Object.values(fareShards)) shardsTotalBytes += d.bytes;

  const contentSeed = [
    coreHash,
    ...Object.entries(timetableShards)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${v.hash}`),
    ...Object.entries(fareShards)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${v.hash}`),
  ].join("|");
  const snapshotId = options.snapshotId ?? `rdm-${fnv1a64Hex(contentSeed)}`;

  const manifestDraft: SnapshotManifest = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    snapshotId,
    validFrom: dataset.validFrom,
    validTo: dataset.validTo,
    fareShardCount,
    core: { key: coreKey, bytes: coreBytes, hash: coreHash },
    timetableShards,
    fareShards,
    counts: {
      stations: dataset.stations.size,
      schedules: dataset.schedules.length,
      associations: dataset.associations.length,
      fixedLinks: dataset.fixedLinks.length,
      flows: uniqueFlows,
      fares: totalFares,
      nfoOverrides: totalNfo,
      tickets: totalTickets,
      routes: totalRoutes,
      restrictions: dataset.restrictionTable.restrictions.length,
      railcards: dataset.railcardData.railcards?.length ?? 0,
      routeingStations: dataset.routeingGuide.stations.length,
      mapLinks: dataset.routeingGuide.mapLinks.length,
      permittedRoutes: dataset.routeingGuide.permittedRoutes.length,
      easements: dataset.routeingGuide.easements.length,
    },
    totalBytes: shardsTotalBytes,
  };

  const manifestJson = JSON.stringify(manifestDraft);
  const manifestBytes = byteLengthUtf8(manifestJson);
  const manifest: SnapshotManifest = {
    ...manifestDraft,
    totalBytes: shardsTotalBytes + manifestBytes,
  };
  const finalManifestJson = JSON.stringify(manifest);
  shards.set(DEFAULT_MANIFEST_KEY, finalManifestJson);

  return {
    manifest,
    shards,
    stats: {
      totalBytes: manifest.totalBytes,
      coreBytes,
      timetableShardCount: Object.keys(timetableShards).length,
      maxTimetableShardBytes,
      fareShardCount: Object.keys(fareShards).length,
      maxFareShardBytes,
      totalShardFiles: shards.size,
    },
  } satisfies BuiltPartitionedSnapshot;
});

/**
 * Publishes all data shards first and writes `manifest.json` last so concurrent Worker readers
 * never observe a manifest referencing an unuploaded shard.
 */
export const writeSnapshotToStore = heraFn("RailCore.writeSnapshotToStore")(function* (
  built: BuiltPartitionedSnapshot,
  store: SnapshotStore,
  manifestKey = DEFAULT_MANIFEST_KEY,
) {
  if (!store.put) {
    return yield* new SnapshotLoadError({ reason: "unsupported_store_write", key: manifestKey });
  }
  const put = store.put;
  let manifestPayload: string | null = null;
  for (const [key, value] of built.shards) {
    if (key === DEFAULT_MANIFEST_KEY) {
      manifestPayload = value;
      continue;
    }
    yield* put(key, value);
  }
  if (manifestPayload !== null) {
    yield* put(manifestKey, manifestPayload);
  }
  return { writtenKeys: built.shards.size, snapshotId: built.manifest.snapshotId };
});

// ---- Decoding & Worker-safe bounded-LRU lazy loader ----

interface DecodedCore {
  readonly validFrom: IsoDate | null;
  readonly validTo: IsoDate | null;
  readonly stations: ReadonlyMap<string, Station>;
  readonly crsByTiploc: ReadonlyMap<string, string>;
  readonly fixedLinks: readonly FixedLink[];
  readonly locationsByCrs: ReadonlyMap<string, readonly FareLocation[]>;
  readonly groupsByMember: ReadonlyMap<string, readonly (Pick<Dated, "to"> & { nlc: string })[]>;
  readonly clustersByNlc: ReadonlyMap<string, readonly (Dated & { nlc: string })[]>;
  readonly tickets: ReadonlyMap<string, readonly TicketType[]>;
  readonly routes: ReadonlyMap<string, readonly (Dated & { description: string })[]>;
  readonly restrictions: ReadonlyMap<string, readonly (Dated & { detail: Restriction })[]>;
  readonly restrictionTable: RestrictionTable;
  readonly railcardData: RailcardFeedData;
  readonly routeingGuide: RouteingGuideData;
}

interface DecodedTimetableShard {
  readonly schedules: readonly Schedule[];
  readonly associations: readonly TrainAssociation[];
}

interface DecodedFareShard {
  readonly flowsByPair: ReadonlyMap<string, readonly Flow[]>;
  readonly faresByFlow: ReadonlyMap<string, readonly FlowFare[]>;
  readonly nfoByPair: ReadonlyMap<string, readonly NonDerivableFareOverride[]>;
}

function appendToMap<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function parseJsonOrFail(
  raw: string,
  key: string,
  reason: "manifest_invalid_json" | "shard_invalid_json",
): Effect.Effect<unknown, SnapshotLoadError> {
  return Effect.suspend(() => {
    try {
      return Effect.succeed(JSON.parse(raw) as unknown);
    } catch {
      return Effect.fail(new SnapshotLoadError({ reason, key }));
    }
  });
}

function decodeCoreWire(raw: unknown, key: string): Effect.Effect<DecodedCore, SnapshotLoadError> {
  return Effect.suspend(() => {
    if (
      !raw ||
      typeof raw !== "object" ||
      (raw as { v?: unknown }).v !== SNAPSHOT_SCHEMA_VERSION ||
      !Array.isArray((raw as { stations?: unknown }).stations) ||
      !Array.isArray((raw as { crsByTiploc?: unknown }).crsByTiploc)
    ) {
      return Effect.fail(new SnapshotLoadError({ reason: "shard_invalid_schema", key }));
    }
    const wire = raw as CoreShardWire;
    const stations = new Map<string, Station>();
    const stationNames = new Map<string, string>();
    for (const [crs, name, aliases, changeMinutes] of wire.stations) {
      stations.set(crs, { crs, name, aliases, changeMinutes });
      stationNames.set(crs, name);
    }
    const crsByTiploc = new Map<string, string>(wire.crsByTiploc);
    const fixedLinks: FixedLink[] = wire.fixedLinks.map(
      ([
        mode,
        from,
        to,
        minutes,
        startMinutes,
        endMinutes,
        priority,
        fromDate,
        toDate,
        daysRun,
      ]) => ({
        mode,
        from,
        to,
        minutes,
        startMinutes,
        endMinutes,
        priority,
        fromDate,
        toDate,
        daysRun,
      }),
    );
    const locationsByCrs = new Map<string, FareLocation[]>();
    for (const [uic, nlc, description, crs, fareGroup, from, to] of wire.locations) {
      appendToMap(locationsByCrs, crs, { uic, nlc, description, crs, fareGroup, from, to });
    }
    const groupsByMember = new Map<string, { nlc: string; to: IsoDate }[]>();
    for (const [memberUic, groupNlc, to] of wire.groupMembers) {
      appendToMap(groupsByMember, memberUic, { nlc: groupNlc, to });
    }
    const clustersByNlc = new Map<string, (Dated & { nlc: string })[]>();
    for (const [nlc, clusterId, from, to] of wire.clusters) {
      appendToMap(clustersByNlc, nlc, { nlc: clusterId, from, to });
    }
    const tickets = new Map<string, TicketType[]>();
    for (const [code, description, travelClass, kind, from, to] of wire.tickets) {
      appendToMap(tickets, code, { code, description, travelClass, kind, from, to });
    }
    const routes = new Map<string, (Dated & { description: string })[]>();
    for (const [code, description, from, to] of wire.routes) {
      appendToMap(routes, code, { description, from, to });
    }
    const restrictions = new Map<string, (Dated & { detail: Restriction })[]>();
    for (const detail of wire.restrictionTable.restrictions) {
      for (const { period, from, to } of wire.restrictionTable.periods) {
        if (period === detail.period) {
          appendToMap(restrictions, detail.code, { from, to, detail });
        }
      }
    }

    return Effect.succeed({
      validFrom: wire.validFrom,
      validTo: wire.validTo,
      stations,
      crsByTiploc,
      fixedLinks,
      locationsByCrs,
      groupsByMember,
      clustersByNlc,
      tickets,
      routes,
      restrictions,
      restrictionTable: wire.restrictionTable,
      railcardData: wire.railcardData,
      routeingGuide: { ...wire.routeingGuide, stationNames },
    } satisfies DecodedCore);
  });
}

function decodeTimetableWire(
  raw: unknown,
  key: string,
): Effect.Effect<DecodedTimetableShard, SnapshotLoadError> {
  return Effect.suspend(() => {
    if (
      !raw ||
      typeof raw !== "object" ||
      (raw as { v?: unknown }).v !== SNAPSHOT_SCHEMA_VERSION ||
      !Array.isArray((raw as { schedules?: unknown }).schedules) ||
      !Array.isArray((raw as { associations?: unknown }).associations)
    ) {
      return Effect.fail(new SnapshotLoadError({ reason: "shard_invalid_schema", key }));
    }
    const wire = raw as TimetableShardWire;
    const schedules: Schedule[] = wire.schedules.map(
      ([uid, runsFrom, runsTo, daysRun, bankHoliday, headcode, stp, toc, calls]) => ({
        uid,
        runsFrom,
        runsTo,
        daysRun,
        bankHoliday,
        headcode,
        stp,
        toc,
        calls: calls.map(
          ([tiploc, arrival, departure, platform, flags]): ScheduleCall => ({
            tiploc,
            arrival,
            departure,
            platform,
            canBoard: (flags & 1) !== 0,
            canAlight: (flags & 2) !== 0,
          }),
        ),
      }),
    );
    const associations: TrainAssociation[] = wire.associations.map(
      ([
        baseUid,
        assocUid,
        runsFrom,
        runsTo,
        daysRun,
        category,
        dateIndicator,
        location,
        baseSuffix,
        assocSuffix,
        passenger,
        stp,
      ]) => ({
        baseUid,
        assocUid,
        runsFrom,
        runsTo,
        daysRun,
        category,
        dateIndicator,
        location,
        baseSuffix,
        assocSuffix,
        passenger: passenger === 1,
        stp,
      }),
    );
    return Effect.succeed({ schedules, associations } satisfies DecodedTimetableShard);
  });
}

function decodeFareWire(
  raw: unknown,
  key: string,
): Effect.Effect<DecodedFareShard, SnapshotLoadError> {
  return Effect.suspend(() => {
    if (
      !raw ||
      typeof raw !== "object" ||
      (raw as { v?: unknown }).v !== SNAPSHOT_SCHEMA_VERSION ||
      !Array.isArray((raw as { flows?: unknown }).flows) ||
      !Array.isArray((raw as { fares?: unknown }).fares) ||
      !Array.isArray((raw as { nfo?: unknown }).nfo)
    ) {
      return Effect.fail(new SnapshotLoadError({ reason: "shard_invalid_schema", key }));
    }
    const wire = raw as FareShardWire;
    const flowsByPair = new Map<string, Flow[]>();
    for (const [
      lookupOrigin,
      lookupDestination,
      routeCode,
      statusCode,
      reversible,
      from,
      to,
      toc,
      flowId,
      crossLondonIndicator,
    ] of wire.flows) {
      appendToMap(flowsByPair, `${lookupOrigin}>${lookupDestination}`, {
        origin: lookupOrigin,
        destination: lookupDestination,
        routeCode,
        statusCode,
        reversible: reversible === 1,
        from,
        to,
        toc,
        flowId,
        crossLondonIndicator,
      });
    }
    const faresByFlow = new Map<string, FlowFare[]>();
    for (const [flowId, ticketCode, amount, restrictionCode] of wire.fares) {
      if (!isPence(amount)) {
        return Effect.fail(new SnapshotLoadError({ reason: "shard_invalid_schema", key }));
      }
      appendToMap(faresByFlow, flowId, {
        flowId,
        ticketCode,
        pence: amount,
        restrictionCode,
      });
    }
    const nfoByPair = new Map<string, NonDerivableFareOverride[]>();
    for (const [
      origin,
      destination,
      routeCode,
      railcardCode,
      ticketCode,
      recordType,
      from,
      to,
      quoteDate,
      suppressed,
      adultPence,
      childPence,
      restrictionCode,
      composite,
      crossLondon,
      privateSettlement,
    ] of wire.nfo) {
      if ((adultPence !== null && !isPence(adultPence)) || (childPence !== null && !isPence(childPence))) {
        return Effect.fail(new SnapshotLoadError({ reason: "shard_invalid_schema", key }));
      }
      appendToMap(nfoByPair, `${origin}>${destination}`, {
        origin,
        destination,
        routeCode,
        railcardCode,
        ticketCode,
        recordType,
        from,
        to,
        quoteDate,
        suppressed: suppressed === 1,
        adultPence,
        childPence,
        restrictionCode,
        composite: composite === 1,
        crossLondon: crossLondon === 1,
        privateSettlement: privateSettlement === 1,
      });
    }
    return Effect.succeed({ flowsByPair, faresByFlow, nfoByPair } satisfies DecodedFareShard);
  });
}

export interface SnapshotLoaderOptions {
  readonly manifestKey?: string;
  readonly maxCachedTimetableShards?: number;
  readonly maxCachedFareShards?: number;
  readonly maxCacheBytes?: number;
  /** Verify FNV-1a 64-bit hash of every shard against `manifest.json` on load (default `true`). */
  readonly verifyChecksums?: boolean;
}

export interface SnapshotLoaderStats {
  readonly manifestLoads: number;
  readonly coreLoads: number;
  readonly timetableShardLoads: number;
  readonly fareShardLoads: number;
  readonly cacheHits: number;
  readonly cachedTimetableShards: number;
  readonly cachedFareShards: number;
  readonly cachedBytes: number;
  readonly evictions: number;
}

export type SnapshotLoaderError = SnapshotLoadError | SnapshotStoreError;

export interface SnapshotLoader {
  readonly getManifest: () => Effect.Effect<SnapshotManifest, SnapshotLoaderError>;
  /** Loads only `core.json` (0 timetable shards, 0 fare shards) for station search. */
  readonly loadStationsDataset: () => Effect.Effect<RailDataset, SnapshotLoaderError>;
  /** Loads `core.json` + only the origin fare shards for `from` on `date` (0 timetable shards). */
  readonly loadFaresDataset: (
    from: string,
    date: IsoDate,
  ) => Effect.Effect<RailDataset, SnapshotLoaderError>;
  /** Loads `core.json` + only the timetable shards for `date` and `date - 1` (0 fare shards). */
  readonly loadTimetableDataset: (date: IsoDate) => Effect.Effect<RailDataset, SnapshotLoaderError>;
  /** Loads `core.json` + timetable shards for `date`/`date-1` + fare shards for `fareOriginCrs`. */
  readonly loadJourneyDataset: (
    date: IsoDate,
    fareOriginCrs: readonly string[],
  ) => Effect.Effect<RailDataset, SnapshotLoaderError>;
  readonly stats: () => SnapshotLoaderStats;
}

interface CacheSlot<T> {
  readonly value: T;
  readonly bytes: number;
}

const EMPTY_FLOWS: ReadonlyMap<string, readonly Flow[]> = new Map();
const EMPTY_FARES: ReadonlyMap<string, readonly FlowFare[]> = new Map();
const EMPTY_NFO: ReadonlyMap<string, readonly NonDerivableFareOverride[]> = new Map();

function materializeDataset(
  core: DecodedCore,
  ttShards: readonly DecodedTimetableShard[],
  fareShards: readonly DecodedFareShard[],
): RailDataset {
  let schedules: readonly Schedule[] = [];
  let associations: readonly TrainAssociation[] = [];
  if (ttShards.length === 1) {
    schedules = ttShards[0]!.schedules;
    associations = ttShards[0]!.associations;
  } else if (ttShards.length > 1) {
    const schedList: Schedule[] = [];
    const seenSched = new Set<string>();
    const assocList: TrainAssociation[] = [];
    const seenAssoc = new Set<string>();
    for (const shard of ttShards) {
      for (const s of shard.schedules) {
        const k = `${s.uid}|${s.stp}|${s.runsFrom}|${s.runsTo}|${s.daysRun}`;
        if (!seenSched.has(k)) {
          seenSched.add(k);
          schedList.push(s);
        }
      }
      for (const a of shard.associations) {
        const k = `${a.baseUid}|${a.assocUid}|${a.stp}|${a.runsFrom}|${a.runsTo}|${a.daysRun}|${a.location}|${a.baseSuffix ?? ""}|${a.assocSuffix ?? ""}`;
        if (!seenAssoc.has(k)) {
          seenAssoc.add(k);
          assocList.push(a);
        }
      }
    }
    schedules = schedList;
    associations = assocList;
  }

  let flowsByPair: ReadonlyMap<string, readonly Flow[]> = EMPTY_FLOWS;
  let faresByFlow: ReadonlyMap<string, readonly FlowFare[]> = EMPTY_FARES;
  let nfoByPair: ReadonlyMap<string, readonly NonDerivableFareOverride[]> = EMPTY_NFO;
  if (fareShards.length === 1) {
    flowsByPair = fareShards[0]!.flowsByPair;
    faresByFlow = fareShards[0]!.faresByFlow;
    nfoByPair = fareShards[0]!.nfoByPair;
  } else if (fareShards.length > 1) {
    const mergedFlows = new Map<string, Flow[]>();
    const mergedFares = new Map<string, FlowFare[]>();
    const mergedNfo = new Map<string, NonDerivableFareOverride[]>();
    for (const shard of fareShards) {
      for (const [k, list] of shard.flowsByPair) {
        const dest = mergedFlows.get(k);
        if (dest) dest.push(...list);
        else mergedFlows.set(k, [...list]);
      }
      for (const [k, list] of shard.faresByFlow) {
        if (!mergedFares.has(k)) mergedFares.set(k, [...list]);
      }
      for (const [k, list] of shard.nfoByPair) {
        const dest = mergedNfo.get(k);
        if (dest) dest.push(...list);
        else mergedNfo.set(k, [...list]);
      }
    }
    flowsByPair = mergedFlows;
    faresByFlow = mergedFares;
    nfoByPair = mergedNfo;
  }

  return {
    stations: core.stations,
    schedules,
    associations,
    fixedLinks: core.fixedLinks,
    validFrom: core.validFrom,
    validTo: core.validTo,
    crsByTiploc: core.crsByTiploc,
    locationsByCrs: core.locationsByCrs,
    groupsByMember: core.groupsByMember,
    clustersByNlc: core.clustersByNlc,
    flowsByPair,
    faresByFlow,
    nfoByPair,
    tickets: core.tickets,
    routes: core.routes,
    restrictions: core.restrictions,
    restrictionTable: core.restrictionTable,
    railcardData: core.railcardData,
    routeingGuide: core.routeingGuide,
  };
}

/**
 * Creates a Worker-safe lazy snapshot loader over any `SnapshotStore` (R2, KV, or in-memory).
 * Zero I/O on construction (`NFR-FAILCLOSED-6`); bounded LRU shard cache enforces isolate memory
 * discipline (`NFR-LIMITS-2`); fails closed on missing/corrupt manifest or shard (`NFR-FAILCLOSED-1`).
 */
export function createSnapshotLoader(
  store: SnapshotStore,
  options: SnapshotLoaderOptions = {},
): SnapshotLoader {
  const manifestKey = options.manifestKey ?? DEFAULT_MANIFEST_KEY;
  const maxTtShards = Math.max(1, options.maxCachedTimetableShards ?? DEFAULT_MAX_TIMETABLE_SHARDS);
  const maxFareShards = Math.max(1, options.maxCachedFareShards ?? DEFAULT_MAX_FARE_SHARDS);
  const maxCacheBytes = Math.max(64 * 1024, options.maxCacheBytes ?? DEFAULT_MAX_CACHE_BYTES);
  const verifyChecksums = options.verifyChecksums ?? true;

  let cachedManifest: SnapshotManifest | null = null;
  let cachedCore: CacheSlot<DecodedCore> | null = null;
  const ttCache = new Map<string, CacheSlot<DecodedTimetableShard>>();
  const fareCache = new Map<string, CacheSlot<DecodedFareShard>>();

  let manifestLoads = 0;
  let coreLoads = 0;
  let timetableShardLoads = 0;
  let fareShardLoads = 0;
  let cacheHits = 0;
  let cachedBytes = 0;
  let evictions = 0;

  const evictIfNeeded = () => {
    while (fareCache.size > maxFareShards) {
      const oldest = fareCache.keys().next().value;
      if (oldest === undefined) break;
      const entry = fareCache.get(oldest)!;
      fareCache.delete(oldest);
      cachedBytes -= entry.bytes;
      evictions += 1;
    }
    while (ttCache.size > maxTtShards) {
      const oldest = ttCache.keys().next().value;
      if (oldest === undefined) break;
      const entry = ttCache.get(oldest)!;
      ttCache.delete(oldest);
      cachedBytes -= entry.bytes;
      evictions += 1;
    }
    while (cachedBytes > maxCacheBytes) {
      if (fareCache.size > 0) {
        const oldest = fareCache.keys().next().value!;
        const entry = fareCache.get(oldest)!;
        fareCache.delete(oldest);
        cachedBytes -= entry.bytes;
        evictions += 1;
      } else if (ttCache.size > 0) {
        const oldest = ttCache.keys().next().value!;
        const entry = ttCache.get(oldest)!;
        ttCache.delete(oldest);
        cachedBytes -= entry.bytes;
        evictions += 1;
      } else {
        break;
      }
    }
  };

  const getManifest = heraFn("RailCore.SnapshotLoader.getManifest")(function* () {
    if (cachedManifest !== null) {
      cacheHits += 1;
      return cachedManifest;
    }
    const raw = yield* store.get(manifestKey);
    if (raw === null) {
      return yield* new SnapshotLoadError({ reason: "manifest_missing", key: manifestKey });
    }
    const parsed = yield* parseJsonOrFail(raw, manifestKey, "manifest_invalid_json");
    const manifest = yield* Effect.mapError(
      decodeManifest(parsed),
      () => new SnapshotLoadError({ reason: "manifest_invalid_schema", key: manifestKey }),
    );
    if (
      !Number.isInteger(manifest.fareShardCount) ||
      manifest.fareShardCount < 1 ||
      manifest.fareShardCount > 4096
    ) {
      return yield* new SnapshotLoadError({ reason: "manifest_invalid_schema", key: manifestKey });
    }
    manifestLoads += 1;
    cachedManifest = manifest;
    return manifest;
  });

  const loadShardRaw = (key: string, expectedHash: string) =>
    heraFn("RailCore.SnapshotLoader.loadShardRaw")(function* () {
      const raw = yield* store.get(key);
      if (raw === null) {
        return yield* new SnapshotLoadError({ reason: "shard_missing", key });
      }
      if (verifyChecksums && fnv1a64Hex(raw) !== expectedHash) {
        return yield* new SnapshotLoadError({ reason: "shard_checksum_mismatch", key });
      }
      const parsed = yield* parseJsonOrFail(raw, key, "shard_invalid_json");
      return { parsed, bytes: byteLengthUtf8(raw) };
    })();

  const loadCore = heraFn("RailCore.SnapshotLoader.loadCore")(function* () {
    const manifest = yield* getManifest();
    if (cachedCore !== null) {
      cacheHits += 1;
      return { manifest, core: cachedCore.value };
    }
    const { parsed, bytes } = yield* loadShardRaw(manifest.core.key, manifest.core.hash);
    const core = yield* decodeCoreWire(parsed, manifest.core.key);
    coreLoads += 1;
    cachedCore = { value: core, bytes };
    cachedBytes += bytes;
    evictIfNeeded();
    return { manifest, core };
  });

  const loadTimetableBucket = (manifest: SnapshotManifest, bucketId: string) =>
    heraFn("RailCore.SnapshotLoader.loadTimetableBucket")(function* () {
      const desc = manifest.timetableShards[bucketId];
      if (!desc) return null;
      const hit = ttCache.get(bucketId);
      if (hit) {
        ttCache.delete(bucketId);
        ttCache.set(bucketId, hit);
        cacheHits += 1;
        return hit.value;
      }
      const { parsed, bytes } = yield* loadShardRaw(desc.key, desc.hash);
      const decoded = yield* decodeTimetableWire(parsed, desc.key);
      timetableShardLoads += 1;
      ttCache.set(bucketId, { value: decoded, bytes });
      cachedBytes += bytes;
      evictIfNeeded();
      return decoded;
    })();

  const loadFareBucket = (manifest: SnapshotManifest, bucketId: string) =>
    heraFn("RailCore.SnapshotLoader.loadFareBucket")(function* () {
      const desc = manifest.fareShards[bucketId];
      if (!desc) return null;
      const hit = fareCache.get(bucketId);
      if (hit) {
        fareCache.delete(bucketId);
        fareCache.set(bucketId, hit);
        cacheHits += 1;
        return hit.value;
      }
      const { parsed, bytes } = yield* loadShardRaw(desc.key, desc.hash);
      const decoded = yield* decodeFareWire(parsed, desc.key);
      fareShardLoads += 1;
      fareCache.set(bucketId, { value: decoded, bytes });
      cachedBytes += bytes;
      evictIfNeeded();
      return decoded;
    })();

  const timetableBucketIdsFor = (manifest: SnapshotManifest, date: IsoDate): readonly string[] => {
    const ids = new Set<string>();
    for (const d of [addDays(date, -1), date]) {
      const dow = weekdayIndex(d);
      const datedId = `${d.slice(0, 7)}-d${dow}`;
      if (manifest.timetableShards[datedId]) ids.add(datedId);
      const openId = `open-d${dow}`;
      if (manifest.timetableShards[openId]) ids.add(openId);
    }
    return [...ids];
  };

  const fareBucketIdsFor = (
    manifest: SnapshotManifest,
    core: DecodedCore,
    originCrsList: readonly string[],
    date: IsoDate,
  ): readonly string[] => {
    const ids = new Set<string>();
    for (const crs of originCrsList) {
      for (const originCode of fareCodesForCrs(core, crs, date).keys()) {
        const id = fareBucketId(fareShardBucket(originCode, manifest.fareShardCount));
        if (manifest.fareShards[id]) ids.add(id);
      }
    }
    return [...ids];
  };

  return {
    getManifest,
    loadStationsDataset: () =>
      Effect.map(loadCore(), ({ core }) => materializeDataset(core, [], [])),
    loadFaresDataset: (from, date) =>
      heraFn("RailCore.SnapshotLoader.loadFaresDataset")(function* () {
        const { manifest, core } = yield* loadCore();
        const ids = fareBucketIdsFor(manifest, core, [from], date);
        const shards: DecodedFareShard[] = [];
        for (const id of ids) {
          const shard = yield* loadFareBucket(manifest, id);
          if (shard) shards.push(shard);
        }
        return materializeDataset(core, [], shards);
      })(),
    loadTimetableDataset: (date) =>
      heraFn("RailCore.SnapshotLoader.loadTimetableDataset")(function* () {
        const { manifest, core } = yield* loadCore();
        const ids = timetableBucketIdsFor(manifest, date);
        const shards: DecodedTimetableShard[] = [];
        for (const id of ids) {
          const shard = yield* loadTimetableBucket(manifest, id);
          if (shard) shards.push(shard);
        }
        return materializeDataset(core, shards, []);
      })(),
    loadJourneyDataset: (date, fareOriginCrs) =>
      heraFn("RailCore.SnapshotLoader.loadJourneyDataset")(function* () {
        const { manifest, core } = yield* loadCore();
        const ttIds = timetableBucketIdsFor(manifest, date);
        const ttShards: DecodedTimetableShard[] = [];
        for (const id of ttIds) {
          const shard = yield* loadTimetableBucket(manifest, id);
          if (shard) ttShards.push(shard);
        }
        const fareIds = fareBucketIdsFor(manifest, core, fareOriginCrs, date);
        const fareShards: DecodedFareShard[] = [];
        for (const id of fareIds) {
          const shard = yield* loadFareBucket(manifest, id);
          if (shard) fareShards.push(shard);
        }
        return materializeDataset(core, ttShards, fareShards);
      })(),
    stats: () => ({
      manifestLoads,
      coreLoads,
      timetableShardLoads,
      fareShardLoads,
      cacheHits,
      cachedTimetableShards: ttCache.size,
      cachedFareShards: fareCache.size,
      cachedBytes,
      evictions,
    }),
  };
}
