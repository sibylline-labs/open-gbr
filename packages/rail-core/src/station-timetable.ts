/**
 * Pure zero-Node station-indexed published National Rail timetable loader and multi-hop journey
 * planner for Cloudflare Workers R2.
 *
 * Layout in R2 (prefix optional):
 * - `timetable/manifest.json` — Effect Schema-validated feed metadata, date window, and list of
 *   busy hubs sharded by day-of-week (`0=Mon..6=Sun`)
 * - `timetable/s/<CRS>.json.gz` (or `timetable/s/<CRS>-d<0..6>.json.gz` for sharded hubs) —
 *   gzip-compressed JSON array of deduplicated real passenger schedules calling at `<CRS>` across
 *   the horizon, each carrying a base36 active-date bitmask.
 *
 * Zero `node:*`, `fetch`, `Date.now`, or `Math.random`: safe in Workers, Bun, and browsers.
 */
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { HeraError, fn as heraFn } from "@sibylline-labs/hera/core";
import { weekdayIndex, type IsoDate } from "./feeds/fixed-width.ts";
import type { FixedLinkMode } from "./feeds/rsps5046.ts";
import { isFixedLink, trainsOf, type Journey, type JourneyLeg } from "./planner.ts";
import { greatCircleMiles, LONDON_TRANSFER_LINKS, type LondonTransferLink } from "./network/graph.ts";
import { getGbStation, getGbStations, type GbStation } from "./stations/index.ts";
import { MAX_STATION_PAIRS, rankStationPairs, type StationPair } from "./station-pairs.ts";

export const STATION_TIMETABLE_SCHEMA_VERSION = 1 as const;
export const STATION_TIMETABLE_MANIFEST_KEY = "timetable/manifest.json";
export const DEFAULT_MAX_STATION_SHARDS = 48;
const MAX_INTERCHANGE_WAIT_MINUTES = 180;
/** How much sooner a linked terminal has to get a passenger there before it is offered beside the asked station's own trains. */
const LINK_MUST_SAVE_MINUTES = 60;
/** Interchanges read at each end when no train runs from the asked station. Each read is about 1 MB. */
const MAX_LINK_INTERCHANGES = 4;
/** Below this many journeys, interchanges are read too. Not the caller's limit: a sale searches again with a limit of one. */
const ENOUGH_JOURNEYS = 5;
/** Interchanges read to find how a city is reached when few direct trains are left. */
const MAX_PAIR_INTERCHANGES = 4;
/** Pairs searched with every file they ask for, when the timetable shows no way between two cities in one change. */
const MAX_WIDE_PAIRS = 2;
const DAY_MS = 86_400_000;

/** Fail-closed error when a populated timetable store is corrupt or unreadable. */
export class StationTimetableError extends HeraError.define("StationTimetableError", {
  code: "service_unavailable",
  status: 503,
  publicMessage: "Published timetable snapshot is unreadable or corrupt",
  fields: { key: Schema.String, reason: Schema.String },
}) {}

/** Schema for `timetable/manifest.json`. */
export const StationTimetableManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(STATION_TIMETABLE_SCHEMA_VERSION),
  feedVersion: Schema.String,
  builtAt: Schema.String,
  validFrom: Schema.String,
  validTo: Schema.String,
  horizonDays: Schema.Number,
  stationCount: Schema.Number,
  tripCount: Schema.Number,
  shardedStations: Schema.Array(Schema.String),
  /** When > 0, non-sharded stations are grouped into `timetable/b-<NNN>.json.gz` buckets. */
  bucketCount: Schema.optionalKey(Schema.Number),
});

export type StationTimetableManifest = typeof StationTimetableManifestSchema.Type;

/** Compact wire representation of one station call: `[crs, arrMin, depMin, plat, board, alight]`. */
export type StationShardCallWire = readonly [
  crs: string,
  arr: number,
  dep: number,
  platform: string | null,
  canBoard: 0 | 1,
  canAlight: 0 | 1,
];

/** Compact wire representation of one real schedule calling at the shard's station. */
export type StationShardTripWire = readonly [
  uid: string,
  toc: string,
  isBus: 0 | 1,
  activeBitsBase36: string,
  calls: readonly StationShardCallWire[],
];

/** Structural subset of Cloudflare `R2ObjectBody` needed for binary/text reads. */
export interface R2BinaryObjectLike {
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** Structural subset of Cloudflare `R2Bucket` needed for timetable shard reads. */
export interface R2BinaryBucketLike {
  get(key: string): Promise<R2BinaryObjectLike | null>;
}

/** Abstract read-only key/value store for station-indexed timetable shards. */
export interface StationTimetableStore {
  readonly getText: (key: string) => Promise<string | null>;
  readonly getBytes: (key: string) => Promise<Uint8Array | null>;
}

function prefixedKey(prefix: string | undefined, key: string): string {
  if (!prefix) return key;
  const clean = prefix.replace(/^\/+|\/+$/g, "");
  return clean.length === 0 ? key : `${clean}/${key}`;
}

/** Wraps a Cloudflare R2 bucket as a `StationTimetableStore`. */
export function r2StationTimetableStore(
  bucket: R2BinaryBucketLike,
  prefix?: string,
): StationTimetableStore {
  return {
    getText: async (key) => {
      const obj = await bucket.get(prefixedKey(prefix, key));
      return obj === null ? null : obj.text();
    },
    getBytes: async (key) => {
      const obj = await bucket.get(prefixedKey(prefix, key));
      if (obj === null) return null;
      return new Uint8Array(await obj.arrayBuffer());
    },
  };
}

/** In-memory `StationTimetableStore` for pure unit and integration tests. */
export function memoryStationTimetableStore(
  entries: ReadonlyMap<string, string | Uint8Array>,
): StationTimetableStore {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  return {
    getText: async (key) => {
      const val = entries.get(key);
      if (val === undefined) return null;
      return typeof val === "string" ? val : decoder.decode(val);
    },
    getBytes: async (key) => {
      const val = entries.get(key);
      if (val === undefined) return null;
      return typeof val === "string" ? encoder.encode(val) : val;
    },
  };
}

/** Encodes a non-negative BigInt bitmask as compact base36. */
export function encodeBitmaskBase36(bits: bigint): string {
  return bits.toString(36);
}

/** Decodes a compact base36 string back into a BigInt bitmask. */
export function decodeBitmaskBase36(raw: string): bigint {
  let acc = 0n;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    let digit: number;
    if (code >= 48 && code <= 57) digit = code - 48;
    else if (code >= 97 && code <= 122) digit = code - 87;
    else if (code >= 65 && code <= 90) digit = code - 55;
    else return 0n;
    acc = acc * 36n + BigInt(digit);
  }
  return acc;
}

/** Exact UTC day difference `b - a` for `YYYY-MM-DD` dates. */
export function isoDaysBetween(fromDate: string, toDate: string): number {
  const [fy, fm, fd] = fromDate.split("-").map(Number);
  const [ty, tm, td] = toDate.split("-").map(Number);
  const a = Date.UTC(fy!, fm! - 1, fd!);
  const b = Date.UTC(ty!, tm! - 1, td!);
  return Math.round((b - a) / DAY_MS);
}

/** Deterministic FNV-1a bucket index (`0..bucketCount-1`) for a 3-letter CRS code. */
export function stationBucketIndex(crs: string, bucketCount: number): number {
  const upper = crs.toUpperCase();
  let h = 0x811c9dc5;
  for (let i = 0; i < upper.length; i++) {
    h ^= upper.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % bucketCount;
}

/** Builds the R2 key for one station shard (or its hash bucket when `bucketCount > 0`). */
export function stationShardKey(
  crs: string,
  dow: number,
  sharded: ReadonlySet<string>,
  bucketCount = 0,
): string {
  const upper = crs.toUpperCase();
  if (sharded.has(upper)) return `timetable/s/${upper}-d${dow}.json.gz`;
  if (bucketCount > 0) {
    const id = String(stationBucketIndex(upper, bucketCount)).padStart(3, "0");
    return `timetable/b-${id}.json.gz`;
  }
  return `timetable/s/${upper}.json.gz`;
}

async function decodeShardPayload(bytes: Uint8Array): Promise<string> {
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (!isGzip) {
    return new TextDecoder().decode(bytes);
  }
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

interface DecodedCall {
  readonly crs: string;
  readonly arr: number;
  readonly dep: number;
  readonly platform: string | null;
  readonly canBoard: boolean;
  readonly canAlight: boolean;
}

interface DecodedTrip {
  readonly uid: string;
  readonly toc: string;
  readonly isBus: boolean;
  readonly bits: bigint;
  readonly calls: readonly DecodedCall[];
  /** First index of each CRS in `calls` for fast lookup. */
  readonly indexByCrs: ReadonlyMap<string, number>;
}

function parseShardTrips(raw: unknown): readonly DecodedTrip[] {
  if (!Array.isArray(raw)) {
    throw new Error("shard payload is not an array");
  }
  const trips: DecodedTrip[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const uid = String(row[0]);
    const toc = String(row[1]);
    const isBus = row[2] === 1;
    const bits = decodeBitmaskBase36(String(row[3]));
    const rawCalls = row[4];
    if (!Array.isArray(rawCalls) || rawCalls.length < 2) continue;
    const calls: DecodedCall[] = [];
    const indexByCrs = new Map<string, number>();
    for (let i = 0; i < rawCalls.length; i++) {
      const c = rawCalls[i] as StationShardCallWire;
      const crs = String(c[0]);
      if (!indexByCrs.has(crs)) indexByCrs.set(crs, i);
      calls.push({
        crs,
        arr: Number(c[1]),
        dep: Number(c[2]),
        platform: c[3] === null || c[3] === undefined || c[3] === "" ? null : String(c[3]),
        canBoard: c[4] !== 0,
        canAlight: c[5] !== 0,
      });
    }
    trips.push({ uid, toc, isBus, bits, calls, indexByCrs });
  }
  return trips;
}

function buildTransferMap(): ReadonlyMap<string, readonly LondonTransferLink[]> {
  const map = new Map<string, LondonTransferLink[]>();
  const push = (link: LondonTransferLink) => {
    const list = map.get(link.from);
    if (list) list.push(link);
    else map.set(link.from, [link]);
  };
  for (const link of LONDON_TRANSFER_LINKS) {
    push(link);
    push({ from: link.to, to: link.from, mode: link.mode, minutes: link.minutes });
  }
  return map;
}

const TRANSFERS_BY_CRS = buildTransferMap();

function stationChangeMinutes(crs: string): number {
  return getGbStation(crs)?.changeMinutes ?? 5;
}

function sliceLeg(trip: DecodedTrip, fromIdx: number, toIdx: number): JourneyLeg {
  const fromCall = trip.calls[fromIdx]!;
  const toCall = trip.calls[toIdx]!;
  const calls = trip.calls.slice(fromIdx, toIdx + 1).map((c, idx, arr) => ({
    crs: c.crs,
    arrival: idx === 0 ? null : c.arr,
    departure: idx === arr.length - 1 ? null : c.dep,
    platform: c.platform,
  }));
  return {
    uid: trip.uid,
    headcode: null,
    toc: trip.toc,
    ...(trip.isBus ? { mode: "BUS" as FixedLinkMode } : {}),
    from: fromCall.crs,
    to: toCall.crs,
    departure: fromCall.dep,
    arrival: toCall.arr,
    calls,
  };
}

function transferLeg(link: LondonTransferLink, depart: number): JourneyLeg {
  const arrive = depart + link.minutes;
  return {
    uid: `ALF:${link.mode}:${link.from}-${link.to}`,
    headcode: null,
    toc: null,
    mode: link.mode,
    from: link.from,
    to: link.to,
    departure: depart,
    arrival: arrive,
    calls: [
      { crs: link.from, arrival: null, departure: depart, platform: null },
      { crs: link.to, arrival: arrive, departure: null, platform: null },
    ],
  };
}

interface OutboundHop {
  readonly trip: DecodedTrip;
  readonly fromIdx: number;
  readonly toIdx: number;
  readonly dep: number;
  readonly arr: number;
  readonly toCrs: string;
}

interface InboundHop {
  readonly trip: DecodedTrip;
  readonly fromIdx: number;
  readonly toIdx: number;
  readonly dep: number;
  readonly arr: number;
  readonly fromCrs: string;
}

function collectDirectJourneys(
  fromTrips: readonly DecodedTrip[],
  fromCrs: string,
  toCrs: string,
  departAfter: number,
): Journey[] {
  const out: Journey[] = [];
  for (const trip of fromTrips) {
    const iFrom = trip.indexByCrs.get(fromCrs);
    const iTo = trip.indexByCrs.get(toCrs);
    if (iFrom === undefined || iTo === undefined || iTo <= iFrom) continue;
    const depCall = trip.calls[iFrom]!;
    const arrCall = trip.calls[iTo]!;
    if (!depCall.canBoard || !arrCall.canAlight) continue;
    if (depCall.dep < departAfter) continue;
    const leg = sliceLeg(trip, iFrom, iTo);
    out.push({
      departure: leg.departure,
      arrival: leg.arrival,
      changes: 0,
      legs: [leg],
    });
  }
  return out;
}

function indexInboundByOrigin(
  toTrips: readonly DecodedTrip[],
  toCrs: string,
  minDeparture: number,
): Map<string, InboundHop[]> {
  const byFrom = new Map<string, InboundHop[]>();
  for (const trip of toTrips) {
    const iTo = trip.indexByCrs.get(toCrs);
    if (iTo === undefined || iTo === 0) continue;
    const arrCall = trip.calls[iTo]!;
    if (!arrCall.canAlight) continue;
    for (let i = 0; i < iTo; i++) {
      const c = trip.calls[i]!;
      if (!c.canBoard || c.dep < minDeparture) continue;
      let list = byFrom.get(c.crs);
      if (!list) {
        list = [];
        byFrom.set(c.crs, list);
      }
      list.push({
        trip,
        fromIdx: i,
        toIdx: iTo,
        dep: c.dep,
        arr: arrCall.arr,
        fromCrs: c.crs,
      });
    }
  }
  for (const list of byFrom.values()) {
    list.sort((a, b) => a.dep - b.dep || a.arr - b.arr);
  }
  return byFrom;
}

/** Binary search for the earliest inbound hop departing at or after `minDep` with best arrival. */
function findBestConnectingHop(
  hops: readonly InboundHop[],
  minDep: number,
  maxDep: number,
  excludeUid: string,
): InboundHop | null {
  let lo = 0;
  let hi = hops.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (hops[mid]!.dep < minDep) lo = mid + 1;
    else hi = mid;
  }
  let best: InboundHop | null = null;
  for (let i = lo; i < hops.length; i++) {
    const cand = hops[i]!;
    if (cand.dep > maxDep) break;
    if (cand.trip.uid === excludeUid) continue;
    if (best === null || cand.arr < best.arr) {
      best = cand;
    }
    // Once candidate departs after our best arrival, no later departure can beat it.
    if (best !== null && cand.dep >= best.arr) break;
  }
  return best;
}

function collectOneChangeJourneys(
  fromTrips: readonly DecodedTrip[],
  inboundByOrigin: ReadonlyMap<string, readonly InboundHop[]>,
  fromCrs: string,
  toCrs: string,
  departAfter: number,
): Journey[] {
  const candidates: Journey[] = [];
  for (const trip of fromTrips) {
    const iFrom = trip.indexByCrs.get(fromCrs);
    if (iFrom === undefined) continue;
    const depCall = trip.calls[iFrom]!;
    if (!depCall.canBoard || depCall.dep < departAfter) continue;

    // Best 1-change itinerary for this specific departing train
    let bestForTrip: Journey | null = null;

    for (let iMid = iFrom + 1; iMid < trip.calls.length; iMid++) {
      const midCall = trip.calls[iMid]!;
      if (!midCall.canAlight || midCall.crs === toCrs || midCall.crs === fromCrs) continue;
      if (bestForTrip !== null && midCall.arr >= bestForTrip.arrival) break;

      // 1a. Same-station interchange
      const sameStationHops = inboundByOrigin.get(midCall.crs);
      if (sameStationHops) {
        const mct = stationChangeMinutes(midCall.crs);
        const hop = findBestConnectingHop(
          sameStationHops,
          midCall.arr + mct,
          midCall.arr + MAX_INTERCHANGE_WAIT_MINUTES,
          trip.uid,
        );
        if (hop && (bestForTrip === null || hop.arr < bestForTrip.arrival)) {
          bestForTrip = {
            departure: depCall.dep,
            arrival: hop.arr,
            changes: 1,
            legs: [sliceLeg(trip, iFrom, iMid), sliceLeg(hop.trip, hop.fromIdx, hop.toIdx)],
          };
        }
      }

      // 1b. Cross-London / city fixed transfer link (e.g. WAT -> Tube -> KGX)
      const transfers = TRANSFERS_BY_CRS.get(midCall.crs);
      if (transfers) {
        const mctFrom = stationChangeMinutes(midCall.crs);
        for (const link of transfers) {
          if (link.to === fromCrs || link.to === toCrs) continue;
          const nextHops = inboundByOrigin.get(link.to);
          if (!nextHops) continue;
          const xferDep = midCall.arr + mctFrom;
          const xferArr = xferDep + link.minutes;
          const mctTo = stationChangeMinutes(link.to);
          const hop = findBestConnectingHop(
            nextHops,
            xferArr + mctTo,
            xferArr + MAX_INTERCHANGE_WAIT_MINUTES,
            trip.uid,
          );
          if (hop && (bestForTrip === null || hop.arr < bestForTrip.arrival)) {
            bestForTrip = {
              departure: depCall.dep,
              arrival: hop.arr,
              changes: 1,
              legs: [
                sliceLeg(trip, iFrom, iMid),
                transferLeg(link, xferDep),
                sliceLeg(hop.trip, hop.fromIdx, hop.toIdx),
              ],
            };
          }
        }
      }
    }

    if (bestForTrip !== null) {
      candidates.push(bestForTrip);
    }
  }
  return candidates;
}

function pickBridgeHubs(
  fromTrips: readonly DecodedTrip[],
  fromCrs: string,
  toCrs: string,
  departAfter: number,
): readonly string[] {
  const counts = new Map<string, number>();
  for (const trip of fromTrips) {
    const iFrom = trip.indexByCrs.get(fromCrs);
    if (iFrom === undefined) continue;
    const depCall = trip.calls[iFrom]!;
    if (!depCall.canBoard || depCall.dep < departAfter) continue;
    for (let i = iFrom + 1; i < trip.calls.length; i++) {
      const c = trip.calls[i]!;
      if (!c.canAlight || c.crs === fromCrs || c.crs === toCrs) continue;
      const st = getGbStation(c.crs);
      if (st?.isHub) {
        counts.set(c.crs, (counts.get(c.crs) ?? 0) + 1);
      }
    }
  }
  return [...counts.entries()]
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 2)
    .map(([crs]) => crs);
}

function collectTwoChangeJourneys(
  fromTrips: readonly DecodedTrip[],
  hubTrips: readonly DecodedTrip[],
  hubCrs: string,
  inboundByOrigin: ReadonlyMap<string, readonly InboundHop[]>,
  fromCrs: string,
  toCrs: string,
  departAfter: number,
): Journey[] {
  // Earliest outbound legs from `fromCrs` to `hubCrs`
  const leg1List: OutboundHop[] = [];
  for (const trip of fromTrips) {
    const iFrom = trip.indexByCrs.get(fromCrs);
    const iHub = trip.indexByCrs.get(hubCrs);
    if (iFrom === undefined || iHub === undefined || iHub <= iFrom) continue;
    const depCall = trip.calls[iFrom]!;
    const arrCall = trip.calls[iHub]!;
    if (!depCall.canBoard || !arrCall.canAlight || depCall.dep < departAfter) continue;
    leg1List.push({
      trip,
      fromIdx: iFrom,
      toIdx: iHub,
      dep: depCall.dep,
      arr: arrCall.arr,
      toCrs: hubCrs,
    });
  }
  if (leg1List.length === 0) return [];
  leg1List.sort((a, b) => a.dep - b.dep || a.arr - b.arr);

  // Plan 1-change journeys from `hubCrs` to `toCrs` starting from earliest arrival at hub
  const mctHub = stationChangeMinutes(hubCrs);
  const earliestHubReady = leg1List[0]!.arr + mctHub;
  const hubOnward = pruneJourneys(
    collectOneChangeJourneys(hubTrips, inboundByOrigin, hubCrs, toCrs, earliestHubReady),
    24,
  );
  if (hubOnward.length === 0) return [];

  const results: Journey[] = [];
  for (const leg1 of leg1List) {
    const ready = leg1.arr + mctHub;
    const maxReady = leg1.arr + MAX_INTERCHANGE_WAIT_MINUTES;
    let bestTail: Journey | null = null;
    for (const tail of hubOnward) {
      if (tail.departure < ready) continue;
      if (tail.departure > maxReady) break;
      if (bestTail === null || tail.arrival < bestTail.arrival) {
        bestTail = tail;
      }
    }
    if (bestTail) {
      results.push({
        departure: leg1.dep,
        arrival: bestTail.arrival,
        changes: 2,
        legs: [sliceLeg(leg1.trip, leg1.fromIdx, leg1.toIdx), ...bestTail.legs],
      });
    }
  }
  return results;
}

const linksFrom = (crs: string): readonly LondonTransferLink[] => TRANSFERS_BY_CRS.get(crs) ?? [];
const areLinked = (a: string, b: string): boolean => linksFrom(a).some(({ to }) => to === b);

/** The link out of `fromCrs`, left as late as the first train allows. A change like any other, so it never outranks a direct train. */
function startWithLink(link: LondonTransferLink, rest: Journey, departAfter: number): Journey | null {
  const departure = rest.departure - stationChangeMinutes(link.to) - link.minutes;
  if (departure < departAfter) return null;
  return { departure, arrival: rest.arrival, changes: rest.changes + 1, legs: [transferLeg(link, departure), ...rest.legs] };
}

function endWithLink(rest: Journey, link: LondonTransferLink): Journey {
  const leg = transferLeg(link, rest.arrival + stationChangeMinutes(link.from));
  return { departure: rest.departure, arrival: leg.arrival, changes: rest.changes + 1, legs: [...rest.legs, leg] };
}

interface LinkedSearch {
  readonly fromTrips: readonly DecodedTrip[];
  readonly toTrips: readonly DecodedTrip[];
  readonly inboundByOrigin: ReadonlyMap<string, readonly InboundHop[]>;
  readonly fromCrs: string;
  readonly toCrs: string;
  /** Out of `fromCrs`, and out of `toCrs`. */
  readonly startLinks: readonly LondonTransferLink[];
  readonly endLinks: readonly LondonTransferLink[];
  readonly departAfter: number;
}

/**
 * A direct train from a terminal linked to `fromCrs`, or to one linked to `toCrs`. Needs no other file: a
 * station's file holds every train that calls there, whichever terminal it uses.
 */
function collectLinkedJourneys({ fromTrips, toTrips, fromCrs, toCrs, startLinks, endLinks, departAfter }: LinkedSearch): Journey[] {
  const out: Journey[] = [];
  for (const link of startLinks) {
    for (const train of collectDirectJourneys(toTrips, link.to, toCrs, departAfter)) {
      const journey = startWithLink(link, train, departAfter);
      if (journey) out.push(journey);
    }
  }
  for (const { to: terminal, mode, minutes } of endLinks) {
    for (const train of collectDirectJourneys(fromTrips, fromCrs, terminal, departAfter)) {
      out.push(endWithLink(train, { from: terminal, to: toCrs, mode, minutes }));
    }
  }
  return out;
}

/** Two trains by way of `hubCrs`, with the link before the first or after the second. */
function collectLinkedJourneysVia(
  hubCrs: string,
  hubTrips: readonly DecodedTrip[],
  { fromTrips, inboundByOrigin, fromCrs, toCrs, startLinks, endLinks, departAfter }: LinkedSearch,
): Journey[] {
  const out: Journey[] = [];
  const change = stationChangeMinutes(hubCrs);
  const join = (first: Journey, onward: readonly InboundHop[] | undefined): Journey | null => {
    const hop = onward && findBestConnectingHop(onward, first.arrival + change, first.arrival + MAX_INTERCHANGE_WAIT_MINUTES, first.legs[0]!.uid);
    if (!hop) return null;
    return { departure: first.departure, arrival: hop.arr, changes: 1, legs: [...first.legs, sliceLeg(hop.trip, hop.fromIdx, hop.toIdx)] };
  };
  for (const link of startLinks) {
    for (const first of collectDirectJourneys(hubTrips, link.to, hubCrs, departAfter)) {
      const both = join(first, inboundByOrigin.get(hubCrs));
      const journey = both && startWithLink(link, both, departAfter);
      if (journey) out.push(journey);
    }
  }
  const toHub = endLinks.length > 0 ? collectDirectJourneys(fromTrips, fromCrs, hubCrs, departAfter) : [];
  if (toHub.length > 0) {
    for (const { to: terminal, mode, minutes } of endLinks) {
      const onward = indexInboundByOrigin(hubTrips, terminal, departAfter).get(hubCrs);
      for (const first of toHub) {
        const both = join(first, onward);
        if (both) out.push(endWithLink(both, { from: terminal, to: toCrs, mode, minutes }));
      }
    }
  }
  return out;
}

function nearestHubs(near: GbStation, reachable: readonly string[], limit: number): readonly string[] {
  return reachable
    .flatMap((crs) => getGbStation(crs) ?? [])
    .map((station) => ({ crs: station.crs, isHub: station.isHub, miles: greatCircleMiles(near, station) }))
    .toSorted((a, b) => Number(b.isHub) - Number(a.isHub) || a.miles - b.miles || a.crs.localeCompare(b.crs))
    .slice(0, limit)
    .map(({ crs }) => crs);
}

/** The interchanges to read for `collectLinkedJourneysVia`: hubs on the far side's trains, nearest the linked terminals first. */
function pickLinkInterchanges({ fromTrips, inboundByOrigin, fromCrs, toCrs, startLinks, endLinks, departAfter }: LinkedSearch): readonly string[] {
  const nearest = (near: string, reachable: Iterable<string>): readonly string[] => {
    const terminal = getGbStation(near);
    if (!terminal) return [];
    const usable = [...new Set(reachable)].filter((crs) => crs !== fromCrs && crs !== toCrs && !areLinked(near, crs));
    return nearestHubs(terminal, usable, MAX_LINK_INTERCHANGES);
  };
  const outward = startLinks.length > 0 ? nearest(fromCrs, inboundByOrigin.keys()) : [];
  if (endLinks.length === 0) return outward;
  const reached = fromTrips.flatMap((trip) => {
    const at = trip.indexByCrs.get(fromCrs);
    const call = at === undefined ? undefined : trip.calls[at];
    if (at === undefined || !call?.canBoard || call.dep < departAfter) return [];
    return trip.calls.slice(at + 1).flatMap(({ crs, canAlight }) => (canAlight ? [crs] : []));
  });
  return [...new Set([...outward, ...nearest(toCrs, reached)])];
}

/** True for a journey on the asked stations' own trains, which neither links to another terminal nor rides away to reach one. */
function isOrdinary({ legs }: Journey, fromCrs: string, toCrs: string): boolean {
  return !legs.some((leg) => isFixedLink(leg) && (leg.from === fromCrs || leg.to === toCrs || areLinked(fromCrs, leg.to) || areLinked(leg.from, toCrs)));
}

/** Leaves out a linked journey when a later ordinary one gets there nearly as soon. */
function withoutNeedlessLinks(ordinary: readonly Journey[], linked: readonly Journey[]): Journey[] {
  return linked.filter(
    (journey) =>
      !ordinary.some(({ departure, arrival }) => departure >= journey.departure && arrival <= journey.arrival + LINK_MUST_SAVE_MINUTES),
  );
}

/** Pareto-prunes dominated itineraries and returns up to `limit` chronological journeys. */
function pruneJourneys(candidates: readonly Journey[], limit: number): Journey[] {
  if (candidates.length === 0) return [];
  // Deduplicate exact (departure, arrival, leg UIDs)
  const seen = new Set<string>();
  const unique: Journey[] = [];
  for (const j of candidates) {
    const key = `${j.departure}|${j.arrival}|${j.legs.map((l) => `${l.uid}:${l.from}-${l.to}`).join(",")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(j);
  }

  // Sort by departure asc, arrival asc, changes asc
  unique.sort((a, b) => a.departure - b.departure || a.arrival - b.arrival || a.changes - b.changes);

  // Drop journeys strictly dominated by a later-or-equal departure with earlier-or-equal arrival
  // and fewer-or-equal changes (or much faster arrival even with +1 change, >20 min faster).
  const kept: Journey[] = [];
  for (let i = 0; i < unique.length; i++) {
    const a = unique[i]!;
    let dominated = false;
    for (let j = 0; j < unique.length; j++) {
      if (i === j) continue;
      const b = unique[j]!;
      const startsNotEarlier = b.departure >= a.departure;
      const arrivesNotLater = b.arrival <= a.arrival;
      if (startsNotEarlier && arrivesNotLater) {
        const strictlyBetterTime = b.departure > a.departure || b.arrival < a.arrival;
        if (b.changes <= a.changes && (strictlyBetterTime || b.changes < a.changes)) {
          dominated = true;
          break;
        }
      }
      // A connecting journey that only saves <= 15 minutes over a fewer-change train leaving
      // at the same time (or later) is noise (e.g. getting off a direct Waterloo train at Woking).
      if (a.changes > b.changes && b.departure >= a.departure && b.arrival <= a.arrival + 15) {
        dominated = true;
        break;
      }
    }
    if (!dominated) kept.push(a);
  }

  return kept.slice(0, limit);
}

export interface StationTimetableSearchInput {
  readonly from: string;
  readonly to: string;
  readonly date: IsoDate;
  readonly departAfter: number;
  readonly limit: number;
  /** Which ends stand for a city. Its other stations are searched in pairs of their own, so no link leads to them. */
  readonly cityEnds?: { readonly from: boolean; readonly to: boolean };
  /** False when the two stations' own files hold the trains, so that no interchange is read. True without it. */
  readonly readInterchanges?: boolean;
}

/** One pair of stations to search for a city, with how `planJourneys` should search it. */
export interface ChosenPair extends StationPair {
  readonly cityEnds: { readonly from: boolean; readonly to: boolean };
  readonly readInterchanges: boolean;
}

export interface StationPairsInput {
  /** The stations of each end, the principal one first. */
  readonly from: readonly string[];
  readonly to: readonly string[];
  readonly date: IsoDate;
  readonly departAfter: number;
}

/** Journeys that use another terminal in place of the one asked for. */
export interface TerminalDiversion {
  readonly end: "origin" | "destination";
  readonly asked: string;
  /** The terminals the trains use, in the order they first appear. */
  readonly used: readonly string[];
  /**
   * The asked terminal has direct trains on most dates in the timetable with the same day of the week, and none
   * on this one. That is what engineering work looks like, but the timetable does not give the reason.
   */
  readonly usuallyDirect: boolean;
}

export interface StationTimetablePlanResult {
  readonly manifest: StationTimetableManifest;
  readonly journeys: readonly Journey[];
  readonly diversions: readonly TerminalDiversion[];
  /** The last journey of the day, when there is none after the time asked for. */
  readonly latest?: Journey;
}

export interface StationDeparturesInput {
  readonly crs: string;
  readonly date: IsoDate;
  /** Earliest departure, in minutes after midnight. */
  readonly fromMinute: number;
  readonly limit: number;
  /** Keep only trains that call here later and let passengers alight. */
  readonly to?: string | undefined;
}

/** One scheduled train leaving `crs`, with the calls that follow it. */
export interface StationDeparture {
  readonly uid: string;
  readonly toc: string;
  readonly platform: string | null;
  readonly departure: number;
  readonly origin: string;
  readonly destination: string;
  /** Calls after the boarding station, in order. */
  readonly calls: readonly {
    readonly crs: string;
    readonly arrival: number;
    readonly canAlight: boolean;
  }[];
}

export interface StationDeparturesResult {
  readonly manifest: StationTimetableManifest;
  readonly departures: readonly StationDeparture[];
}

/** Does `from` have a direct train to `to` on most other dates that share this date's weekday, but not on the date itself? */
function missesUsualTrains(trips: readonly DecodedTrip[], from: string, to: string, dayIndex: number, horizonDays: number): boolean {
  let direct = 0n;
  for (const trip of trips) {
    const start = trip.indexByCrs.get(from);
    const end = trip.indexByCrs.get(to);
    if (start !== undefined && end !== undefined && end > start && trip.calls[start]!.canBoard && trip.calls[end]!.canAlight) direct |= trip.bits;
  }
  const runsOn = (day: number) => (direct & (1n << BigInt(day))) !== 0n;
  if (runsOn(dayIndex)) return false;
  let days = 0;
  let served = 0;
  for (let day = dayIndex % 7; day < horizonDays; day += 7) {
    if (day === dayIndex) continue;
    days++;
    if (runsOn(day)) served++;
  }
  return served * 2 > days;
}

function findDiversions(journeys: readonly Journey[], fromCrs: string, toCrs: string, usuallyDirect: () => boolean): readonly TerminalDiversion[] {
  const used = (end: (journey: Journey) => string, asked: string) => [...new Set(journeys.map(end).filter((crs) => crs !== asked))];
  const ends = [
    { end: "origin" as const, asked: fromCrs, used: used((journey) => trainsOf(journey)[0]!.from, fromCrs) },
    { end: "destination" as const, asked: toCrs, used: used((journey) => trainsOf(journey).at(-1)!.to, toCrs) },
  ].filter((each) => each.used.length > 0);
  return ends.length === 0 ? [] : ends.map((each) => ({ ...each, usuallyDirect: usuallyDirect() }));
}

interface TimedPair extends StationPair {
  readonly departure: number;
  readonly arrival: number;
}

const byArrival = (a: TimedPair, b: TimedPair): number => a.arrival - b.arrival || b.departure - a.departure;

/** Where a train is boarded and left: the first station in each list, principal first, that it serves in that order. */
function rideOn(trip: DecodedTrip, from: readonly string[], to: readonly string[], departAfter: number): TimedPair | null {
  for (const origin of from) {
    const start = trip.indexByCrs.get(origin);
    const board = start === undefined ? undefined : trip.calls[start];
    if (start === undefined || !board?.canBoard || board.dep < departAfter) continue;
    for (const destination of to) {
      const end = trip.indexByCrs.get(destination);
      const alight = end === undefined ? undefined : trip.calls[end];
      if (end !== undefined && end > start && alight?.canAlight) {
        return { from: origin, to: destination, departure: board.dep, arrival: alight.arr };
      }
    }
  }
  return null;
}

/** Gives each direct train to one pair, and puts the pairs with the quickest train first. */
function directPairs(trips: readonly DecodedTrip[], from: readonly string[], to: readonly string[], departAfter: number) {
  const quickest = new Map<string, TimedPair>();
  const minutes = ({ departure, arrival }: TimedPair) => arrival - departure;
  const trains = new Set<string>();
  for (const trip of trips) {
    const ride = rideOn(trip, from, to, departAfter);
    if (!ride) continue;
    trains.add(trip.uid);
    const key = `${ride.from}-${ride.to}`;
    const best = quickest.get(key);
    if (!best || minutes(ride) < minutes(best)) quickest.set(key, ride);
  }
  return { trains: trains.size, pairs: [...quickest.values()].toSorted((a, b) => minutes(a) - minutes(b)) };
}

/** Stations on the smaller side's trains where a train of the larger side may be changed for, hubs nearest the larger side first. */
function pickPairInterchanges(
  trips: readonly DecodedTrip[],
  from: readonly string[],
  to: readonly string[],
  fromIsNear: boolean,
  departAfter: number,
): readonly string[] {
  const near = fromIsNear ? from : to;
  const reached = new Set<string>();
  for (const { calls } of trips) {
    const isEnd = (call: DecodedCall) => near.includes(call.crs) && (fromIsNear ? call.canBoard && call.dep >= departAfter : call.canAlight);
    const at = fromIsNear ? calls.findIndex(isEnd) : calls.findLastIndex(isEnd);
    if (at < 0) continue;
    for (const call of fromIsNear ? calls.slice(at + 1) : calls.slice(0, at)) {
      if (fromIsNear ? call.canAlight : call.canBoard && call.dep >= departAfter) reached.add(call.crs);
    }
  }
  const far = getGbStation((fromIsNear ? to : from)[0] ?? "");
  if (!far) return [];
  return nearestHubs(far, [...reached].filter((crs) => !from.includes(crs) && !to.includes(crs)), MAX_PAIR_INTERCHANGES);
}

/** The pairs joined by one change at `hub`, each with its earliest arrival. */
function connectingPairs(
  hub: { readonly crs: string; readonly trips: readonly DecodedTrip[] },
  near: readonly { readonly trips: readonly DecodedTrip[] }[],
  from: readonly string[],
  to: readonly string[],
  fromIsNear: boolean,
  departAfter: number,
): readonly TimedPair[] {
  const nearTrips = near.flatMap(({ trips }) => trips);
  const rides = (trips: readonly DecodedTrip[], a: readonly string[], b: readonly string[]) =>
    trips.flatMap((trip) => rideOn(trip, a, b, departAfter) ?? []);
  const first = rides(fromIsNear ? nearTrips : hub.trips, from, [hub.crs]);
  const second = rides(fromIsNear ? hub.trips : nearTrips, [hub.crs], to);
  const change = stationChangeMinutes(hub.crs);
  const best = new Map<string, TimedPair>();
  for (const a of first) {
    for (const b of second) {
      if (b.departure < a.arrival + change || b.departure > a.arrival + MAX_INTERCHANGE_WAIT_MINUTES) continue;
      const pair = { from: a.from, to: b.to, departure: a.departure, arrival: b.arrival };
      const key = `${pair.from}-${pair.to}`;
      const known = best.get(key);
      if (!known || byArrival(pair, known) < 0) best.set(key, pair);
    }
  }
  return [...best.values()];
}

export interface StationTimetablePlanner {
  readonly getManifest: () => Effect.Effect<StationTimetableManifest | null, StationTimetableError>;
  readonly planJourneys: (
    input: StationTimetableSearchInput,
  ) => Effect.Effect<StationTimetablePlanResult | null, StationTimetableError>;
  /**
   * The pairs of stations worth searching between two cities, quickest first and at most `MAX_STATION_PAIRS`. `null` when
   * no timetable is published for the date.
   */
  readonly stationPairs: (
    input: StationPairsInput,
  ) => Effect.Effect<readonly ChosenPair[] | null, StationTimetableError>;
  /** `null` when no timetable is published or `date` falls outside its window. */
  readonly departures: (
    input: StationDeparturesInput,
  ) => Effect.Effect<StationDeparturesResult | null, StationTimetableError>;
}

/**
 * Creates a bounded-LRU, Worker-safe planner over a station-indexed published National Rail
 * timetable stored in R2. Returns `null` when the bucket has no manifest (empty local dev store)
 * and fails closed (`503`) if a present manifest or shard is corrupt.
 */
export function createStationTimetablePlanner(
  store: StationTimetableStore,
  options?: { readonly maxCachedShards?: number },
): StationTimetablePlanner {
  const maxCachedShards = Math.max(4, options?.maxCachedShards ?? DEFAULT_MAX_STATION_SHARDS);
  let cachedManifest: StationTimetableManifest | null | undefined = undefined;
  let shardedSet: ReadonlySet<string> = new Set();
  let bucketCount = 0;
  const shardCache = new Map<string, readonly DecodedTrip[]>();
  const bucketCache = new Map<string, ReadonlyMap<string, readonly DecodedTrip[]>>();

  const loadManifest = heraFn("RailCore.loadStationTimetableManifest")(function* () {
    if (cachedManifest !== undefined) return cachedManifest;
    const text = yield* Effect.tryPromise({
      try: () => store.getText(STATION_TIMETABLE_MANIFEST_KEY),
      catch: () =>
        new StationTimetableError({
          key: STATION_TIMETABLE_MANIFEST_KEY,
          reason: "storage_read_failed",
        }),
    });
    if (text === null) {
      cachedManifest = null;
      return null;
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(text);
    } catch {
      return yield* new StationTimetableError({
        key: STATION_TIMETABLE_MANIFEST_KEY,
        reason: "invalid_json",
      });
    }
    const manifest = yield* Schema.decodeUnknownEffect(StationTimetableManifestSchema)(
      parsedJson,
    ).pipe(
      Effect.mapError(
        () =>
          new StationTimetableError({
            key: STATION_TIMETABLE_MANIFEST_KEY,
            reason: "invalid_manifest_schema",
          }),
      ),
    );
    cachedManifest = manifest;
    shardedSet = new Set(manifest.shardedStations.map((c) => c.toUpperCase()));
    bucketCount = Math.max(0, Math.trunc(manifest.bucketCount ?? 0));
    return manifest;
  });

  const loadStationShard = heraFn("RailCore.loadStationShard")(function* (crs: string, dow: number) {
    const upper = crs.toUpperCase();
    const isBucketed = !shardedSet.has(upper) && bucketCount > 0;
    const key = stationShardKey(upper, dow, shardedSet, bucketCount);

    if (isBucketed) {
      const bucketHit = bucketCache.get(key);
      if (bucketHit !== undefined) {
        bucketCache.delete(key);
        bucketCache.set(key, bucketHit);
        return bucketHit.get(upper) ?? [];
      }
      const bytes = yield* Effect.tryPromise({
        try: () => store.getBytes(key),
        catch: () => new StationTimetableError({ key, reason: "storage_read_failed" }),
      });
      if (bytes === null) {
        return [] as readonly DecodedTrip[];
      }
      const decodedBucket = yield* Effect.tryPromise({
        try: async () => {
          const text = await decodeShardPayload(bytes);
          const parsed = JSON.parse(text) as unknown;
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            throw new Error("bucket payload is not an object");
          }
          const byStation = new Map<string, readonly DecodedTrip[]>();
          for (const [stationCrs, rawList] of Object.entries(parsed as Record<string, unknown>)) {
            byStation.set(stationCrs.toUpperCase(), parseShardTrips(rawList));
          }
          return byStation;
        },
        catch: () => new StationTimetableError({ key, reason: "corrupt_shard" }),
      });
      if (bucketCache.size >= maxCachedShards) {
        const oldest = bucketCache.keys().next().value;
        if (oldest !== undefined) bucketCache.delete(oldest);
      }
      bucketCache.set(key, decodedBucket);
      return decodedBucket.get(upper) ?? [];
    }

    const hit = shardCache.get(key);
    if (hit !== undefined) {
      shardCache.delete(key);
      shardCache.set(key, hit);
      return hit;
    }
    const bytes = yield* Effect.tryPromise({
      try: () => store.getBytes(key),
      catch: () => new StationTimetableError({ key, reason: "storage_read_failed" }),
    });
    if (bytes === null) {
      return [] as readonly DecodedTrip[];
    }
    const decoded = yield* Effect.tryPromise({
      try: async () => {
        const text = await decodeShardPayload(bytes);
        return parseShardTrips(JSON.parse(text));
      },
      catch: () => new StationTimetableError({ key, reason: "corrupt_shard" }),
    });
    if (shardCache.size >= maxCachedShards) {
      const oldest = shardCache.keys().next().value;
      if (oldest !== undefined) shardCache.delete(oldest);
    }
    shardCache.set(key, decoded);
    return decoded;
  });

  const planJourneys = heraFn("RailCore.planStationTimetableJourneys")(function* (
    input: StationTimetableSearchInput,
  ) {
    const manifest = yield* loadManifest();
    if (manifest === null) return null;

    const dayIndex = isoDaysBetween(manifest.validFrom, input.date);
    if (dayIndex < 0 || dayIndex >= manifest.horizonDays || input.date > manifest.validTo) {
      return null;
    }

    const fromCrs = input.from.toUpperCase();
    const toCrs = input.to.toUpperCase();
    if (fromCrs === toCrs) {
      return { manifest, journeys: [], diversions: [] } satisfies StationTimetablePlanResult;
    }

    const dow = weekdayIndex(input.date);
    const dayBit = 1n << BigInt(dayIndex);
    const activeOnly = (trips: readonly DecodedTrip[]) =>
      trips.filter((t) => (t.bits & dayBit) !== 0n);

    const [fromRaw, toRaw] = yield* Effect.all(
      [loadStationShard(fromCrs, dow), loadStationShard(toCrs, dow)],
      { concurrency: 2 },
    );

    const fromTrips = activeOnly(fromRaw);
    const toTrips = activeOnly(toRaw);
    // Two linked terminals are a Tube ride apart, whatever the trains do.
    const mayLink = !areLinked(fromCrs, toCrs);
    const { cityEnds, readInterchanges = true } = input;
    const startLinks = cityEnds?.from ? [] : linksFrom(fromCrs);
    const endLinks = cityEnds?.to ? [] : linksFrom(toCrs);

    const search = heraFn("RailCore.searchStationTimetable")(function* (departAfter: number, limit: number, wholeDay = false) {
      const inboundByOrigin = indexInboundByOrigin(toTrips, toCrs, departAfter);
      const linkedSearch: LinkedSearch = { fromTrips, toTrips, inboundByOrigin, fromCrs, toCrs, startLinks, endLinks, departAfter };
      const onFoundTrains = [
        ...collectDirectJourneys(fromTrips, fromCrs, toCrs, departAfter),
        ...collectOneChangeJourneys(fromTrips, inboundByOrigin, fromCrs, toCrs, departAfter),
      ];
      const ordinary = onFoundTrains.filter((journey) => isOrdinary(journey, fromCrs, toCrs));
      let allCandidates: Journey[] = [
        ...onFoundTrains,
        ...(mayLink ? withoutNeedlessLinks(ordinary, collectLinkedJourneys(linkedSearch)) : []),
      ];

      if (readInterchanges && mayLink && ordinary.length === 0 && (wholeDay || pruneJourneys(allCandidates, ENOUGH_JOURNEYS).length < ENOUGH_JOURNEYS)) {
        const hubs = pickLinkInterchanges(linkedSearch);
        const shards = yield* Effect.all(
          hubs.map((hub) => loadStationShard(hub, dow)),
          { concurrency: 2 },
        );
        allCandidates = [
          ...allCandidates,
          ...hubs.flatMap((hub, i) => collectLinkedJourneysVia(hub, activeOnly(shards[i]!), linkedSearch)),
        ];
      }
      let pruned = pruneJourneys(allCandidates, limit);

      // 2-change hub bridge when direct + 1-change did not fill the requested limit (e.g. rural -> hub -> mainline -> rural).
      if (readInterchanges && pruned.length < limit && fromTrips.length > 0 && toTrips.length > 0) {
        const hubs = pickBridgeHubs(fromTrips, fromCrs, toCrs, departAfter);
        if (hubs.length > 0) {
          const hubShards = yield* Effect.all(
            hubs.map((hub) => loadStationShard(hub, dow)),
            { concurrency: 2 },
          );
          for (let i = 0; i < hubs.length; i++) {
            const twoChange = collectTwoChangeJourneys(
              fromTrips,
              activeOnly(hubShards[i]!),
              hubs[i]!,
              inboundByOrigin,
              fromCrs,
              toCrs,
              departAfter,
            );
            allCandidates = [...allCandidates, ...twoChange];
          }
          pruned = pruneJourneys(allCandidates, limit);
        }
      }
      return pruned;
    });

    const journeys = yield* search(input.departAfter, input.limit);
    const latest = journeys.length === 0 && input.departAfter > 0 ? (yield* search(0, Number.POSITIVE_INFINITY, true)).at(-1) : undefined;
    return {
      manifest,
      journeys,
      diversions: findDiversions(journeys, fromCrs, toCrs, () => missesUsualTrains(fromRaw, fromCrs, toCrs, dayIndex, manifest.horizonDays)),
      ...(latest ? { latest } : {}),
    } satisfies StationTimetablePlanResult;
  });

  const stationPairs = heraFn("RailCore.stationPairs")(function* (input: StationPairsInput) {
    const manifest = yield* loadManifest();
    if (manifest === null) return null;
    const dayIndex = isoDaysBetween(manifest.validFrom, input.date);
    if (dayIndex < 0 || dayIndex >= manifest.horizonDays || input.date > manifest.validTo) return null;

    const { from, to } = input;
    const dow = weekdayIndex(input.date);
    const dayBit = 1n << BigInt(dayIndex);
    const load = (stations: readonly string[]) =>
      Effect.all(
        stations.map((crs) =>
          Effect.map(loadStationShard(crs, dow), (trips) => ({ crs, trips: trips.filter(({ bits }) => (bits & dayBit) !== 0n) })),
        ),
        { concurrency: 2 },
      );
    const choose = (pairs: readonly StationPair[], readInterchanges: boolean): readonly ChosenPair[] =>
      pairs.map((pair) => ({ ...pair, cityEnds: { from: from.length > 1, to: to.length > 1 }, readInterchanges }));

    // A station's file holds every train that calls there, so the files of the smaller side name every direct train.
    const fromIsNear = from.length < to.length;
    const near = yield* load(fromIsNear ? from : to);
    const nearTrips = near.flatMap(({ trips }) => trips);
    const direct = directPairs(nearTrips, from, to, input.departAfter);
    let found = direct.pairs;
    if (direct.trains < ENOUGH_JOURNEYS) {
      const hubs = yield* load(pickPairInterchanges(nearTrips, from, to, fromIsNear, input.departAfter));
      found = [...found, ...hubs.flatMap((hub) => connectingPairs(hub, near, from, to, fromIsNear, input.departAfter)).toSorted(byArrival)];
    }
    // Nothing is left today. The pairs with the latest trains tell the passenger when the last one went.
    if (found.length === 0) found = nearTrips.flatMap((trip) => rideOn(trip, from, to, 0) ?? []).toSorted((a, b) => b.departure - a.departure);
    if (found.length > 0) {
      const unique = new Map(found.map(({ from: a, to: b }) => [`${a}-${b}`, { from: a, to: b }]));
      return choose([...unique.values()].slice(0, MAX_STATION_PAIRS), false);
    }
    return choose(rankStationPairs(from, to, MAX_WIDE_PAIRS), true);
  });

  const departures = heraFn("RailCore.stationDepartures")(function* (input: StationDeparturesInput) {
    const manifest = yield* loadManifest();
    if (manifest === null) return null;
    const dayIndex = isoDaysBetween(manifest.validFrom, input.date);
    if (dayIndex < 0 || dayIndex >= manifest.horizonDays || input.date > manifest.validTo) return null;

    const crs = input.crs.toUpperCase();
    const to = input.to?.toUpperCase();
    const dayBit = 1n << BigInt(dayIndex);
    const trips = yield* loadStationShard(crs, weekdayIndex(input.date));
    const found: StationDeparture[] = [];
    for (const trip of trips) {
      if (trip.isBus || (trip.bits & dayBit) === 0n) continue;
      const at = trip.indexByCrs.get(crs);
      const call = at === undefined ? undefined : trip.calls[at];
      if (at === undefined || call === undefined || !call.canBoard || at >= trip.calls.length - 1) continue;
      if (call.dep < input.fromMinute) continue;
      const after = trip.calls.slice(at + 1);
      if (to !== undefined && !after.some((next) => next.crs === to && next.canAlight)) continue;
      found.push({
        uid: trip.uid,
        toc: trip.toc,
        platform: call.platform,
        departure: call.dep,
        origin: trip.calls[0]!.crs,
        destination: trip.calls.at(-1)!.crs,
        calls: after.map((next) => ({ crs: next.crs, arrival: next.arr, canAlight: next.canAlight })),
      });
    }
    found.sort((a, b) => a.departure - b.departure || a.uid.localeCompare(b.uid));
    return { manifest, departures: found.slice(0, input.limit) } satisfies StationDeparturesResult;
  });

  return {
    getManifest: loadManifest,
    planJourneys,
    stationPairs,
    departures,
  };
}

/** One published train on one day. Times are minutes after midnight and run past 1440 for an overnight train. */
export interface DayTrip {
  readonly uid: string;
  readonly toc: string;
  readonly calls: readonly {
    readonly crs: string;
    readonly arrives: number;
    readonly departs: number;
    readonly canBoard: boolean;
    readonly canAlight: boolean;
  }[];
}

/** Which trips to keep for one date. */
export interface DayWanted {
  readonly date: IsoDate;
  readonly keep: (trip: DayTrip) => boolean;
}

const FILES_AT_ONCE = 4;

/**
 * Every train that runs on each wanted date, one per uid, from a single pass over the published files.
 * `null` when no timetable is published. A date outside its window is left out of the result. One file is held at a time per reader, so
 * memory stays near what the kept trains need. A file that cannot be read fails the whole load.
 */
export async function loadDayTrips(
  store: StationTimetableStore,
  wanted: readonly DayWanted[],
): Promise<ReadonlyMap<string, ReadonlyMap<string, DayTrip>> | null> {
  const text = await store.getText(STATION_TIMETABLE_MANIFEST_KEY);
  if (text === null) return null;
  const read = Schema.decodeUnknownResult(StationTimetableManifestSchema)(JSON.parse(text));
  if (Result.isFailure(read)) throw new StationTimetableError({ key: STATION_TIMETABLE_MANIFEST_KEY, reason: "invalid_manifest_schema" });
  const manifest = read.success;

  const days = wanted
    .map(({ date, keep }) => ({ date, keep, index: isoDaysBetween(manifest.validFrom, date), trips: new Map<string, DayTrip>() }))
    .filter(({ index, date }) => index >= 0 && index < manifest.horizonDays && date <= manifest.validTo);

  const sharded = new Set(manifest.shardedStations.map((crs) => crs.toUpperCase()));
  const bucketCount = Math.max(0, Math.trunc(manifest.bucketCount ?? 0));
  const keys = new Set<string>();
  for (const crs of sharded) for (const { date } of days) keys.add(stationShardKey(crs, weekdayIndex(date), sharded, bucketCount));
  if (bucketCount > 0) {
    for (let id = 0; id < bucketCount; id++) keys.add(`timetable/b-${String(id).padStart(3, "0")}.json.gz`);
  } else {
    for (const { crs } of getGbStations()) if (!sharded.has(crs)) keys.add(stationShardKey(crs, 0, sharded, 0));
  }

  const take = (rows: unknown): void => {
    if (!Array.isArray(rows)) throw new Error("shard payload is not an array");
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 5 || !Array.isArray(row[4]) || row[4].length < 2 || row[2] === 1) continue;
      const uid = String(row[0]);
      let bits: bigint | null = null;
      let trip: DayTrip | null = null;
      for (const day of days) {
        if (day.trips.has(uid)) continue;
        bits ??= decodeBitmaskBase36(String(row[3]));
        if ((bits & (1n << BigInt(day.index))) === 0n) continue;
        trip ??= {
          uid,
          toc: String(row[1]),
          calls: (row[4] as StationShardCallWire[]).map((call) => ({
            crs: String(call[0]),
            arrives: Number(call[1]),
            departs: Number(call[2]),
            canBoard: call[4] !== 0,
            canAlight: call[5] !== 0,
          })),
        };
        if (day.keep(trip)) day.trips.set(uid, trip);
      }
    }
  };

  const queue = [...keys];
  const worker = async (): Promise<void> => {
    for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
      const bytes = await store.getBytes(key).catch(() => {
        throw new StationTimetableError({ key, reason: "storage_read_failed" });
      });
      if (bytes === null) continue;
      try {
        const parsed = JSON.parse(await decodeShardPayload(bytes)) as unknown;
        if (Array.isArray(parsed)) take(parsed);
        else if (typeof parsed === "object" && parsed !== null) for (const rows of Object.values(parsed)) take(rows);
        else throw new Error("shard payload is neither a list nor an object");
      } catch {
        throw new StationTimetableError({ key, reason: "corrupt_shard" });
      }
    }
  };
  await Promise.all(Array.from({ length: FILES_AT_ONCE }, worker));
  return new Map(days.map(({ date, trips }) => [date, trips]));
}
