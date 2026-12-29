/**
 * Pure zero-I/O National Routeing Guide (RSPS5047) permitted-route evaluator.
 * Implements:
 * - Step 1: Direct (through) trains
 * - Step 2: Shortest route + 3.00 miles (exact integer hundredths of a mile, zero float)
 * - Steps 3–7: Routeing Point resolution, `.RGR`/`.RGL` ordered map-chain DP without doubleback
 * - London (`LO` / Group `G01`) split map chains + Maltese Cross (`+`) cross-London transfer checks
 * - Section E (`.RGF`) positive and negative easements
 */
import * as Effect from "effect/Effect";
import { fn as heraFn } from "@sibylline-labs/hera/core";
import { weekdayIndex, type IsoDate } from "./feeds/fixed-width.ts";
import { isCurrent } from "./feeds/rsps5045.ts";
import type { Easement, MapLink, PermittedRoute, RouteingStation } from "./feeds/rsps5047.ts";

/** National Routeing Guide shortest-route margin: 3.00 miles in exact integer hundredths. */
export const SHORTEST_ROUTE_MARGIN_HUNDREDTHS = 300;

/** Canonical RSPS5047 London Group routeing node. */
export const LONDON_GROUP = "G01";

/** National Rail London Group terminals eligible for Maltese Cross (`+`) cross-London transfer. */
export const LONDON_TERMINALS: ReadonlySet<string> = new Set([
  "BFR",
  "CHX",
  "CST",
  "CTK",
  "EUS",
  "FST",
  "KGX",
  "LBG",
  "LST",
  "MOG",
  "MYB",
  "OLD",
  "PAD",
  "SPX",
  "STP",
  "VIC",
  "WAE",
  "WAT",
  "ZFD",
]);

/** Bidirectional railway mileage link between two stations in integer hundredths of a mile. */
export interface DistanceLink {
  readonly from: string;
  readonly to: string;
  readonly hundredthsOfMile: number;
}

export interface RouteingGuideData {
  readonly stations: readonly RouteingStation[];
  readonly mapLinks: readonly MapLink[];
  readonly permittedRoutes: readonly PermittedRoute[];
  readonly easements: readonly Easement[];
  readonly distanceLinks?: readonly DistanceLink[];
  /** Optional CRS-to-station-name table used for `VIA <NAME>` route checks. */
  readonly stationNames?: ReadonlyMap<string, string>;
}

export interface RouteCheckInput {
  readonly origin: string;
  readonly destination: string;
  /** Ordered CRS stations visited along the journey from origin to destination. */
  readonly stations: readonly string[];
  /** True when the journey uses a single through train from origin to destination. */
  readonly isDirectTrain: boolean;
  readonly date?: IsoDate;
  readonly departureMinutes?: number;
  readonly toc?: string | null;
  readonly ticketCode?: string;
  readonly routeCode?: string;
  readonly routeDescription?: string;
  /** Explicit Maltese Cross (`+`) indicator; when omitted, derived from `routeDescription`. */
  readonly crossLondonMarker?: boolean;
  readonly guide: RouteingGuideData;
}

export type RouteCheckReason =
  | "direct_train"
  | "shortest_route_within_3mi"
  | "map_chain"
  | "via_london_permitted"
  | "positive_easement"
  | "doubleback_prohibited"
  | "missing_maltese_cross"
  | "london_excluded"
  | "london_required"
  | "fare_route_mismatch"
  | "negative_easement"
  | "no_permitted_route";

export interface RouteCheckResult {
  readonly permitted: boolean;
  readonly reason: RouteCheckReason;
  readonly matchedMaps: readonly string[] | null;
  readonly matchedEasementRef: string | null;
  readonly crossLondonTransfer: boolean;
  readonly malteseCrossRequired: boolean;
  readonly journeyDistanceHundredths: number | null;
  readonly shortestDistanceHundredths: number | null;
}

function detectCrossLondonTransfer(stations: readonly string[]): boolean {
  const londonSeen = new Set<string>();
  for (const crs of stations) {
    if (LONDON_TERMINALS.has(crs)) londonSeen.add(crs);
  }
  return londonSeen.size >= 2;
}

function touchesLondon(stations: readonly string[]): boolean {
  return stations.some((crs) => LONDON_TERMINALS.has(crs));
}

function hasStationDoubleback(stations: readonly string[]): string | null {
  const seen = new Set<string>();
  for (const crs of stations) {
    if (seen.has(crs)) return crs;
    seen.add(crs);
  }
  return null;
}

function checkFareRouteVia(
  routeDescription: string,
  stations: readonly string[],
  stationNames: ReadonlyMap<string, string> | undefined,
): boolean {
  const upper = routeDescription.toUpperCase().trim();
  const notViaMatch = /\bNOT\s+VIA\s+([A-Z][A-Z\s-]+)/.exec(upper);
  if (notViaMatch) {
    const excluded = notViaMatch[1]!.trim();
    if (excluded === "LONDON") return !touchesLondon(stations);
    if (stations.includes(excluded)) return false;
    if (stationNames) {
      for (const crs of stations) {
        const name = stationNames.get(crs)?.toUpperCase();
        if (name && (name === excluded || name.includes(excluded))) return false;
      }
    }
    return true;
  }

  const viaMatch = /\bVIA\s+([A-Z][A-Z\s-]+)/.exec(upper);
  if (!viaMatch) return true;
  const target = viaMatch[1]!.trim();
  if (target === "LONDON") return touchesLondon(stations);
  if (stations.includes(target)) return true;
  if (!stationNames) return true;
  for (const crs of stations) {
    const name = stationNames.get(crs)?.toUpperCase();
    if (name && (name === target || name.includes(target))) return true;
  }
  return false;
}

function buildDistanceGraph(links: readonly DistanceLink[]): Map<string, Map<string, number>> {
  const graph = new Map<string, Map<string, number>>();
  const add = (a: string, b: string, dist: number) => {
    let edges = graph.get(a);
    if (!edges) {
      edges = new Map<string, number>();
      graph.set(a, edges);
    }
    const prev = edges.get(b);
    if (prev === undefined || dist < prev) edges.set(b, dist);
  };
  for (const link of links) {
    add(link.from, link.to, link.hundredthsOfMile);
    add(link.to, link.from, link.hundredthsOfMile);
  }
  return graph;
}

function shortestDistance(
  graph: Map<string, Map<string, number>>,
  origin: string,
  destination: string,
): number | null {
  if (origin === destination) return 0;
  const dist = new Map<string, number>([[origin, 0]]);
  const visited = new Set<string>();

  while (true) {
    let current: string | null = null;
    let best = Number.POSITIVE_INFINITY;
    for (const [node, d] of dist) {
      if (!visited.has(node) && d < best) {
        best = d;
        current = node;
      }
    }
    if (current === null) return null;
    if (current === destination) return best;
    visited.add(current);

    const neighbors = graph.get(current);
    if (neighbors) {
      for (const [next, weight] of neighbors) {
        const cand = best + weight;
        if (cand < (dist.get(next) ?? Number.POSITIVE_INFINITY)) {
          dist.set(next, cand);
        }
      }
    }
    // Cross-London transfers count as 0 rail miles per National Routeing Guide.
    if (LONDON_TERMINALS.has(current)) {
      for (const terminal of LONDON_TERMINALS) {
        if (terminal !== current && graph.has(terminal) && best < (dist.get(terminal) ?? Number.POSITIVE_INFINITY)) {
          dist.set(terminal, best);
        }
      }
    }
  }
}

function measureJourneyDistance(
  graph: Map<string, Map<string, number>>,
  stations: readonly string[],
): number | null {
  if (stations.length < 2) return 0;
  let total = 0;
  for (let i = 0; i + 1 < stations.length; i++) {
    const a = stations[i]!;
    const b = stations[i + 1]!;
    if (a === b) continue;
    // Cross-London Tube/walk transfer counts as 0 rail miles per NRG.
    if (LONDON_TERMINALS.has(a) && LONDON_TERMINALS.has(b)) continue;
    const direct = graph.get(a)?.get(b);
    if (direct !== undefined) {
      total += direct;
      continue;
    }
    // Fall back to shortest rail segment between consecutive advertised stops (passing intermediate stations).
    const seg = shortestDistance(graph, a, b);
    if (seg === null) return null;
    total += seg;
  }
  return total;
}

function resolveRouteingPoints(
  crs: string,
  byCrs: ReadonlyMap<string, RouteingStation>,
): readonly string[] {
  if (LONDON_TERMINALS.has(crs)) return [LONDON_GROUP];
  const entry = byCrs.get(crs);
  if (!entry) return [crs];
  if (entry.routeingPoints.length > 0) return entry.routeingPoints;
  return [entry.group ?? entry.crs];
}

function toNode(crs: string, byCrs: ReadonlyMap<string, RouteingStation>): string {
  if (LONDON_TERMINALS.has(crs)) return LONDON_GROUP;
  const entry = byCrs.get(crs);
  return entry?.group ?? crs;
}

/** Collapses consecutive duplicate routeing nodes (e.g. moving between London terminals in G01). */
function collapseNodes(
  stations: readonly string[],
  byCrs: ReadonlyMap<string, RouteingStation>,
): readonly string[] {
  const nodes: string[] = [];
  for (const crs of stations) {
    const node = toNode(crs, byCrs);
    if (nodes[nodes.length - 1] !== node) nodes.push(node);
  }
  return nodes;
}

function buildMapLinkSet(mapLinks: readonly MapLink[]): ReadonlySet<string> {
  const set = new Set<string>();
  for (const l of mapLinks) {
    set.add(`${l.map}|${l.from}|${l.to}`);
  }
  return set;
}

/**
 * RSPS5047 §7.3.5.5 ordered map-chain DP:
 * Every consecutive link `(nodes[i] -> nodes[i+1])` must be allocated to maps in `maps`
 * in non-decreasing map index order, with every map in the sequence used at least once.
 */
function matchesMapSequence(
  nodes: readonly string[],
  maps: readonly string[],
  linkSet: ReadonlySet<string>,
): boolean {
  const edgeCount = nodes.length - 1;
  const mapCount = maps.length;
  if (mapCount === 0) return false;
  if (edgeCount === 0) return false;
  if (edgeCount < mapCount) return false;

  // dp[m] = true if links[0..edgeIdx] can be allocated ending on map index m (having used 0..m).
  let prev = Array.from({ length: mapCount }, () => false);
  const firstFrom = nodes[0]!;
  const firstTo = nodes[1]!;
  if (!linkSet.has(`${maps[0]!}|${firstFrom}|${firstTo}`)) return false;
  prev[0] = true;

  for (let e = 1; e < edgeCount; e++) {
    const from = nodes[e]!;
    const to = nodes[e + 1]!;
    const next = Array.from({ length: mapCount }, () => false);
    for (let m = 0; m < mapCount; m++) {
      if (!linkSet.has(`${maps[m]!}|${from}|${to}`)) continue;
      // Stay on map m, or advance from map m - 1 to map m.
      if (prev[m] || (m > 0 && prev[m - 1])) {
        next[m] = true;
      }
    }
    prev = next;
  }

  return prev[mapCount - 1] === true;
}

/** Looks up permitted map chains between `fromRp` and `toRp` (bidirectional per NRG Step 6). */
function lookupPermittedMaps(
  routes: readonly PermittedRoute[],
  fromRp: string,
  toRp: string,
): readonly (readonly string[])[] {
  const result: (readonly string[])[] = [];
  for (const r of routes) {
    if (r.from === fromRp && r.to === toRp) {
      result.push(r.maps);
    } else if (r.from === toRp && r.to === fromRp) {
      result.push(r.maps.toReversed());
    }
  }
  return result;
}

function findAllMatchingMapChains(
  nodes: readonly string[],
  fromRp: string,
  toRp: string,
  routes: readonly PermittedRoute[],
  linkSet: ReadonlySet<string>,
): readonly (readonly string[])[] {
  if (nodes.length < 2) return [];
  const startIdx = nodes.indexOf(fromRp);
  const endIdx = nodes.lastIndexOf(toRp);
  if (startIdx === -1 || endIdx === -1 || startIdx >= endIdx) return [];
  const subNodes = nodes.slice(startIdx, endIdx + 1);

  const matched: (readonly string[])[] = [];
  for (const maps of lookupPermittedMaps(routes, fromRp, toRp)) {
    if (maps.length === 1 && maps[0] === "LO") continue;
    if (matchesMapSequence(subNodes, maps, linkSet)) matched.push(maps);
  }
  return matched;
}

function findMatchingMapChain(
  nodes: readonly string[],
  fromRp: string,
  toRp: string,
  routes: readonly PermittedRoute[],
  linkSet: ReadonlySet<string>,
): readonly string[] | null {
  return findAllMatchingMapChains(nodes, fromRp, toRp, routes, linkSet)[0] ?? null;
}

function matchEasementDetail(
  detail: Easement["appliesTo"][number],
  input: RouteCheckInput,
): boolean {
  switch (detail.kind) {
    case "toc":
      return input.toc === detail.code;
    case "route":
      return input.routeCode === detail.code;
    case "ticket":
      return input.ticketCode === detail.code;
    case "train":
      return false;
  }
}

function easementApplies(easement: Easement, input: RouteCheckInput): boolean {
  if (input.date) {
    if (!isCurrent(easement, input.date)) return false;
    if (easement.days[weekdayIndex(input.date)] !== "Y") return false;
  }
  if (easement.window && input.departureMinutes !== undefined) {
    const tod = ((input.departureMinutes % 1440) + 1440) % 1440;
    if (tod < easement.window.fromMinutes || tod > easement.window.toMinutes) return false;
  }
  if (easement.appliesTo.length > 0 && !easement.appliesTo.some((d) => matchEasementDetail(d, input))) {
    return false;
  }
  if (easement.except.some((d) => matchEasementDetail(d, input))) {
    return false;
  }

  for (const loc of easement.locations) {
    switch (loc.role) {
      case "origin":
        if (input.origin !== loc.crs) return false;
        break;
      case "destination":
        if (input.destination !== loc.crs) return false;
        break;
      case "via":
      case "applicable":
      case "doubleback":
        if (!input.stations.includes(loc.crs)) return false;
        break;
      case "exclude":
        if (input.stations.includes(loc.crs)) return false;
        break;
    }
  }
  return true;
}

/**
 * Pure Effect v4 National Routeing Guide evaluator.
 */
export const evaluatePermittedRoute = heraFn(
  "RailCore.evaluatePermittedRoute",
  (input: RouteCheckInput): Effect.Effect<RouteCheckResult> =>
    Effect.sync(() => {
      const { origin, destination, stations, isDirectTrain, guide } = input;
  const routeDesc = (input.routeDescription ?? "").trim();
  const crossLondonTransfer = detectCrossLondonTransfer(stations);
  const inLondon = touchesLondon(stations);

  const excludesLondon = /\bNOT\s+(?:VIA\s+)?LONDON\b/i.test(routeDesc);
  const requiresLondon = !excludesLondon && /\bVIA\s+LONDON\b/i.test(routeDesc);
  const hasMalteseCross =
    input.crossLondonMarker ?? (routeDesc.startsWith("+") || requiresLondon);

  const base = {
    matchedMaps: null,
    matchedEasementRef: null,
    crossLondonTransfer,
    malteseCrossRequired: crossLondonTransfer,
    journeyDistanceHundredths: null,
    shortestDistanceHundredths: null,
  } as const;

  if (excludesLondon && inLondon) {
    return { ...base, permitted: false, reason: "london_excluded" } satisfies RouteCheckResult;
  }

  if (requiresLondon && !inLondon) {
    return { ...base, permitted: false, reason: "london_required" } satisfies RouteCheckResult;
  }

  if (crossLondonTransfer && !hasMalteseCross) {
    return {
      ...base,
      permitted: false,
      reason: "missing_maltese_cross",
      malteseCrossRequired: true,
    } satisfies RouteCheckResult;
  }

  if (routeDesc && !checkFareRouteVia(routeDesc, stations, guide.stationNames)) {
    return { ...base, permitted: false, reason: "fare_route_mismatch" } satisfies RouteCheckResult;
  }

  // Negative easements narrow permitted routes even when maps or direct trains otherwise match.
  for (const easement of guide.easements) {
    if (!easement.positive && easementApplies(easement, input)) {
      return {
        ...base,
        permitted: false,
        reason: "negative_easement",
        matchedEasementRef: easement.ref,
      } satisfies RouteCheckResult;
    }
  }

  const doubledStation = hasStationDoubleback(stations);
  const doublebackEasement = doubledStation
    ? guide.easements.find(
        (e) => e.positive && e.category === "doubleback" && easementApplies(e, input),
      ) ?? null
    : null;
  const illegalDoubleback = doubledStation !== null && doublebackEasement === null;

  // Step 1: A direct (through) train between origin and destination is always a permitted route.
  if (isDirectTrain && !illegalDoubleback) {
    return { ...base, permitted: true, reason: "direct_train" } satisfies RouteCheckResult;
  }

  // Step 2: Shortest route + 3.00 miles (300 integer hundredths).
  let journeyDistanceHundredths: number | null = null;
  let shortestDistanceHundredths: number | null = null;
  if (guide.distanceLinks && guide.distanceLinks.length > 0) {
    const graph = buildDistanceGraph(guide.distanceLinks);
    shortestDistanceHundredths = shortestDistance(graph, origin, destination);
    journeyDistanceHundredths = measureJourneyDistance(graph, stations);
    if (
      !illegalDoubleback &&
      shortestDistanceHundredths !== null &&
      journeyDistanceHundredths !== null &&
      journeyDistanceHundredths <= shortestDistanceHundredths + SHORTEST_ROUTE_MARGIN_HUNDREDTHS
    ) {
      return {
        ...base,
        permitted: true,
        reason: "shortest_route_within_3mi",
        journeyDistanceHundredths,
        shortestDistanceHundredths,
      } satisfies RouteCheckResult;
    }
  }

  // Steps 3–7: Routeing Guide map chains (.RGS + .RGR + .RGL) and London (`LO`).
  const byCrs = new Map(guide.stations.map((s) => [s.crs, s]));
  const linkSet = buildMapLinkSet(guide.mapLinks);
  const originRps = resolveRouteingPoints(origin, byCrs);
  const destRps = resolveRouteingPoints(destination, byCrs);
  const nodes = collapseNodes(stations, byCrs);

  if (!illegalDoubleback) {
    for (const orp of originRps) {
      for (const drp of destRps) {
        if (orp === drp) continue;
        const directMaps = findMatchingMapChain(nodes, orp, drp, guide.permittedRoutes, linkSet);
        if (directMaps) {
          return {
            ...base,
            permitted: true,
            reason: "map_chain",
            matchedMaps: directMaps,
            journeyDistanceHundredths,
            shortestDistanceHundredths,
          } satisfies RouteCheckResult;
        }

        // Check special `LO` ("via London") rule: split at London Group `G01` without repeating a map.
        const hasLondonPermitted = lookupPermittedMaps(guide.permittedRoutes, orp, drp).some(
          (maps) => maps.length === 1 && maps[0] === "LO",
        );
        if (hasLondonPermitted) {
          const londonIdx = nodes.indexOf(LONDON_GROUP);
          if (londonIdx !== -1) {
            const firstHalf = nodes.slice(0, londonIdx + 1);
            const secondHalf = nodes.slice(londonIdx);
            const firstCandidates =
              orp === LONDON_GROUP
                ? [[]]
                : findAllMatchingMapChains(firstHalf, orp, LONDON_GROUP, guide.permittedRoutes, linkSet);
            const secondCandidates =
              drp === LONDON_GROUP
                ? [[]]
                : findAllMatchingMapChains(secondHalf, LONDON_GROUP, drp, guide.permittedRoutes, linkSet);

            for (const m1 of firstCandidates) {
              for (const m2 of secondCandidates) {
                const repeated = m1.some((code) => m2.includes(code));
                if (!repeated) {
                  return {
                    ...base,
                    permitted: true,
                    reason: "via_london_permitted",
                    matchedMaps: [...m1, "LO", ...m2],
                    journeyDistanceHundredths,
                    shortestDistanceHundredths,
                  } satisfies RouteCheckResult;
                }
              }
            }
          }
        }
      }
    }
  }

  // Positive easements may permit a route that maps/shortest-route did not cover.
  for (const easement of guide.easements) {
    if (easement.positive && easementApplies(easement, input)) {
      return {
        ...base,
        permitted: true,
        reason: "positive_easement",
        matchedEasementRef: easement.ref,
        journeyDistanceHundredths,
        shortestDistanceHundredths,
      } satisfies RouteCheckResult;
    }
  }

  return {
    ...base,
    permitted: false,
    reason: illegalDoubleback ? "doubleback_prohibited" : "no_permitted_route",
    journeyDistanceHundredths,
    shortestDistanceHundredths,
  } satisfies RouteCheckResult;
    }),
);
