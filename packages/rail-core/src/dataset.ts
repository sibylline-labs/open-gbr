/**
 * The queryable snapshot of a set of feed files. The seed pack and a live Rail Data Marketplace
 * refresh both go through `buildRailDataset`, so they cannot differ in meaning.
 */
import * as Effect from "effect/Effect";
import { fn as heraFn } from "@sibylline-labs/hera/core";
import { weekdayIndex, type IsoDate } from "./feeds/fixed-width.ts";
import {
  isCurrent,
  parseClusters,
  parseFlows,
  parseLocations,
  parseRailcardMinimumFares,
  parseRailcards,
  parseRestrictions,
  parseRoutes,
  parseStatusDiscounts,
  parseTicketTypes,
  type Dated,
  type FareLocation,
  type Flow,
  type FlowFare,
  type Railcard,
  type RailcardMinimumFare,
  type Restriction,
  type StatusDiscount,
  type TicketType,
} from "./feeds/rsps5045.ts";
import {
  parseStationNames,
  parseTimetable,
  type Schedule,
  type ScheduleCall,
} from "./feeds/rsps5046.ts";
import {
  parseEasements,
  parseMapLinks,
  parsePermittedRoutes,
  parseRouteingStations,
} from "./feeds/rsps5047.ts";
import type { Pence } from "./money.ts";
import type { RailcardFeedData } from "./railcards.ts";
import type { RestrictionTable } from "./restrictions.ts";
import type { DistanceLink, RouteingGuideData } from "./routeing.ts";

/** Whole feed files as text, keyed by their published extension. */
export interface RailFeeds {
  readonly msn: string;
  readonly mca: string;
  readonly loc: string;
  readonly fsc: string;
  readonly ffl: string;
  readonly tty: string;
  readonly rte: string;
  readonly rst: string;
  /** Optional RSPS5045 railcard definitions (`.RLC`). */
  readonly rlc?: string;
  /** Optional RSPS5045 railcard minimum fares (`.RCM`). */
  readonly rcm?: string;
  /** Optional RSPS5045 status discounts (`.DIS`). */
  readonly dis?: string;
  /** Optional RSPS5047 routeing stations (`.RGS`). */
  readonly rgs?: string;
  /** Optional RSPS5047 routeing map links (`.RGL`). */
  readonly rgl?: string;
  /** Optional RSPS5047 permitted route sequences (`.RGR`). */
  readonly rgr?: string;
  /** Optional RSPS5047 routeing easements (`.RGF`). */
  readonly rgf?: string;
  /** Optional station-to-station mileage links in integer hundredths of a mile. */
  readonly distanceLinks?: readonly DistanceLink[];
}

export interface Station {
  readonly crs: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly changeMinutes: number;
}

/** A public call of a train at a station, in minutes past midnight of the day the train starts. */
export interface TripCall extends Omit<ScheduleCall, "tiploc"> {
  readonly crs: string;
}

export interface Trip {
  readonly uid: string;
  readonly headcode: string | null;
  readonly toc: string | null;
  readonly calls: readonly TripCall[];
}

export interface FareQuote {
  readonly pence: Pence;
  readonly ticket: Pick<TicketType, "code" | "description" | "travelClass" | "kind">;
  readonly route: { readonly code: string; readonly description: string };
  readonly toc: string;
  /** Present when the ticket carries a 2-char restriction code. */
  readonly restriction: Pick<Restriction, "code" | "description" | "outward" | "return"> | null;
}

export interface RailDataset {
  readonly stations: ReadonlyMap<string, Station>;
  readonly schedules: readonly Schedule[];
  readonly validFrom: IsoDate | null;
  readonly validTo: IsoDate | null;
  readonly crsByTiploc: ReadonlyMap<string, string>;
  readonly locationsByCrs: ReadonlyMap<string, readonly FareLocation[]>;
  readonly groupsByMember: ReadonlyMap<string, readonly (Pick<Dated, "to"> & { nlc: string })[]>;
  readonly clustersByNlc: ReadonlyMap<string, readonly (Dated & { nlc: string })[]>;
  readonly flowsByPair: ReadonlyMap<string, readonly Flow[]>;
  readonly faresByFlow: ReadonlyMap<string, readonly FlowFare[]>;
  readonly tickets: ReadonlyMap<string, readonly TicketType[]>;
  readonly routes: ReadonlyMap<string, readonly (Dated & { description: string })[]>;
  readonly restrictions: ReadonlyMap<string, readonly (Dated & { detail: Restriction })[]>;
  /** Full parsed RSPS5045 restriction table (`RD`, `RH`, `HD`, `TR`, `TD`, `RR`). */
  readonly restrictionTable: RestrictionTable;
  /** Parsed RSPS5045 railcard, minimum-fare, status-discount, and railcard-restriction records. */
  readonly railcardData: RailcardFeedData;
  /** Parsed RSPS5047 Routeing Guide data (`RGS`, `RGL`, `RGR`, `RGF`) and mileage links. */
  readonly routeingGuide: RouteingGuideData;
}

const SUBSIDIARY_TIMING_POINT = 9;

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const existing = map.get(key);
  if (existing) existing.push(value);
  else map.set(key, [value]);
}

/** A UIC code is `70`, the 4-character NLC, and a check digit. */
function nlcOfUic(uic: string): string {
  return uic.slice(2, 6);
}

export const buildRailDataset = heraFn("RailCore.buildRailDataset")(function* (feeds: RailFeeds) {
  const {
    names,
    timetable,
    places,
    clusters,
    prices,
    tickets,
    routes,
    rules,
    railcards,
    minimumFares,
    statusDiscounts,
    routeingStations,
    mapLinks,
    permittedRoutes,
    easements,
  } = yield* Effect.all({
    names: parseStationNames(feeds.msn),
    timetable: parseTimetable(feeds.mca),
    places: parseLocations(feeds.loc),
    clusters: parseClusters(feeds.fsc),
    prices: parseFlows(feeds.ffl),
    tickets: parseTicketTypes(feeds.tty),
    routes: parseRoutes(feeds.rte),
    rules: parseRestrictions(feeds.rst),
    railcards: feeds.rlc ? parseRailcards(feeds.rlc) : Effect.succeed([] as readonly Railcard[]),
    minimumFares: feeds.rcm
      ? parseRailcardMinimumFares(feeds.rcm)
      : Effect.succeed([] as readonly RailcardMinimumFare[]),
    statusDiscounts: feeds.dis
      ? parseStatusDiscounts(feeds.dis)
      : Effect.succeed([] as readonly StatusDiscount[]),
    routeingStations: feeds.rgs
      ? parseRouteingStations(feeds.rgs)
      : Effect.succeed([] as readonly import("./feeds/rsps5047.ts").RouteingStation[]),
    mapLinks: feeds.rgl
      ? parseMapLinks(feeds.rgl)
      : Effect.succeed([] as readonly import("./feeds/rsps5047.ts").MapLink[]),
    permittedRoutes: feeds.rgr
      ? parsePermittedRoutes(feeds.rgr)
      : Effect.succeed([] as readonly import("./feeds/rsps5047.ts").PermittedRoute[]),
    easements: feeds.rgf
      ? parseEasements(feeds.rgf)
      : Effect.succeed([] as readonly import("./feeds/rsps5047.ts").Easement[]),
  });

  const aliases = new Map<string, string[]>();
  for (const { name, alias } of names.aliases) append(aliases, name, alias);
  const stations = new Map<string, Station>();
  const crsByTiploc = new Map<string, string>();
  for (const { tiploc, crs } of timetable.tiplocs) if (crs) crsByTiploc.set(tiploc, crs);
  for (const row of names.stations) {
    crsByTiploc.set(row.tiploc, row.crs);
    if (stations.has(row.crs) && row.interchange === SUBSIDIARY_TIMING_POINT) continue;
    stations.set(row.crs, {
      crs: row.crs,
      name: row.name,
      aliases: aliases.get(row.name) ?? [],
      changeMinutes: row.changeMinutes,
    });
  }

  const locationsByCrs = new Map<string, FareLocation[]>();
  for (const place of places.locations) if (place.crs) append(locationsByCrs, place.crs, place);
  const groupsByMember = new Map<string, { nlc: string; to: IsoDate }[]>();
  for (const { memberUic, groupUic, to } of places.groupMembers) {
    append(groupsByMember, memberUic, { nlc: nlcOfUic(groupUic), to });
  }
  const clustersByNlc = new Map<string, (Dated & { nlc: string })[]>();
  for (const { clusterId, nlc, from, to } of clusters) {
    append(clustersByNlc, nlc, { nlc: clusterId, from, to });
  }

  const flowsByPair = new Map<string, Flow[]>();
  for (const flow of prices.flows) {
    append(flowsByPair, `${flow.origin}>${flow.destination}`, flow);
    if (flow.reversible) append(flowsByPair, `${flow.destination}>${flow.origin}`, flow);
  }
  const faresByFlow = new Map<string, FlowFare[]>();
  for (const fare of prices.fares) append(faresByFlow, fare.flowId, fare);
  const ticketsByCode = new Map<string, TicketType[]>();
  for (const ticket of tickets) append(ticketsByCode, ticket.code, ticket);
  const routesByCode = new Map<string, (Dated & { description: string })[]>();
  for (const { code, ...route } of routes) append(routesByCode, code, route);
  const restrictions = new Map<string, (Dated & { detail: Restriction })[]>();
  for (const detail of rules.restrictions) {
    for (const { period, from, to } of rules.periods) {
      if (period === detail.period) append(restrictions, detail.code, { from, to, detail });
    }
  }

  let validFrom: IsoDate | null = null;
  let validTo: IsoDate | null = null;
  for (const { runsFrom, runsTo } of timetable.schedules) {
    if (validFrom === null || runsFrom < validFrom) validFrom = runsFrom;
    if (validTo === null || runsTo > validTo) validTo = runsTo;
  }

  const stationNames = new Map<string, string>();
  for (const [crs, station] of stations) stationNames.set(crs, station.name);

  const restrictionTable: RestrictionTable = {
    periods: rules.periods,
    restrictions: rules.restrictions,
    dateBands: rules.dateBands,
    times: rules.times,
    timeDateBands: rules.timeDateBands,
    railcards: rules.railcards,
  };

  const railcardData: RailcardFeedData = {
    railcards,
    minimumFares,
    statusDiscounts,
    railcardRestrictions: rules.railcards,
  };

  const routeingGuide: RouteingGuideData = {
    stations: routeingStations,
    mapLinks,
    permittedRoutes,
    easements,
    stationNames,
    ...(feeds.distanceLinks ? { distanceLinks: feeds.distanceLinks } : {}),
  };

  return {
    stations,
    schedules: timetable.schedules,
    validFrom,
    validTo,
    crsByTiploc,
    locationsByCrs,
    groupsByMember,
    clustersByNlc,
    flowsByPair,
    faresByFlow,
    tickets: ticketsByCode,
    routes: routesByCode,
    restrictions,
    restrictionTable,
    railcardData,
    routeingGuide,
  } satisfies RailDataset;
});

/**
 * The trains starting on `date`. Where several schedules of one train cover the day the lowest STP
 * indicator wins (`C`, `N`, `O`, `P`), and a winning `C` means the train does not run.
 */
export function tripsOn(dataset: RailDataset, date: IsoDate): readonly Trip[] {
  const weekday = weekdayIndex(date);
  const winners = new Map<string, Schedule>();
  for (const schedule of dataset.schedules) {
    if (schedule.daysRun[weekday] !== "1") continue;
    if (date < schedule.runsFrom || date > schedule.runsTo) continue;
    const winner = winners.get(schedule.uid);
    if (!winner || schedule.stp < winner.stp) winners.set(schedule.uid, schedule);
  }

  const trips: Trip[] = [];
  for (const { stp, uid, headcode, toc, calls } of winners.values()) {
    if (stp === "C") continue;
    const publicCalls: TripCall[] = [];
    for (const { tiploc, ...call } of calls) {
      const crs = dataset.crsByTiploc.get(tiploc);
      if (crs && (call.canBoard || call.canAlight)) publicCalls.push({ crs, ...call });
    }
    if (publicCalls.length > 1) trips.push({ uid, headcode, toc, calls: publicCalls });
  }
  return trips;
}

/** Exact code first, then names starting with the text, then names containing it. */
export function searchStations(
  dataset: RailDataset,
  query: string,
  limit: number,
): readonly Station[] {
  const text = query.trim().toUpperCase();
  const ranked: { readonly rank: number; readonly station: Station }[] = [];
  for (const station of dataset.stations.values()) {
    const names = [station.name, ...station.aliases];
    if (station.crs === text) ranked.push({ rank: 0, station });
    else if (names.some((name) => name.startsWith(text))) ranked.push({ rank: 1, station });
    else if (names.some((name) => name.includes(text))) ranked.push({ rank: 2, station });
  }
  return ranked
    .toSorted((a, b) => a.rank - b.rank || a.station.name.localeCompare(b.station.name))
    .slice(0, limit)
    .map(({ station }) => station);
}

/** The codes a station's fares may be filed under: itself (0), its groups (1), its clusters (2). */
function fareCodes(dataset: RailDataset, crs: string, date: IsoDate): ReadonlyMap<string, number> {
  const codes = new Map<string, number>();
  const add = (nlc: string, rank: number) => {
    if (nlc && !codes.has(nlc)) codes.set(nlc, rank);
  };
  const places = (dataset.locationsByCrs.get(crs) ?? []).filter((place) => isCurrent(place, date));
  for (const { nlc } of places) add(nlc, 0);
  for (const { uic, fareGroup } of places) {
    if (fareGroup) add(fareGroup, 1);
    for (const { nlc, to } of dataset.groupsByMember.get(uic) ?? []) if (date <= to) add(nlc, 1);
  }
  const direct = Array.from(codes.keys());
  for (const code of direct) {
    for (const cluster of dataset.clustersByNlc.get(code) ?? []) {
      if (isCurrent(cluster, date)) add(cluster.nlc, 2);
    }
  }
  return codes;
}

const ADULT_STATUS = "000";

/**
 * Adult walk-up fares between two stations on `date`, cheapest first. For one route and ticket the
 * most specific flow wins, so a station's own fare replaces its group's or cluster's.
 */
export function findFares(
  dataset: RailDataset,
  from: string,
  to: string,
  date: IsoDate,
): readonly FareQuote[] {
  const best = new Map<string, { readonly rank: number; readonly quote: FareQuote }>();
  const destinations = fareCodes(dataset, to, date);
  for (const [origin, originRank] of fareCodes(dataset, from, date)) {
    for (const [destination, destinationRank] of destinations) {
      const rank = originRank + destinationRank;
      for (const flow of dataset.flowsByPair.get(`${origin}>${destination}`) ?? []) {
        if (flow.statusCode !== ADULT_STATUS || !isCurrent(flow, date)) continue;
        for (const fare of dataset.faresByFlow.get(flow.flowId) ?? []) {
          const key = `${flow.routeCode}/${fare.ticketCode}`;
          const held = best.get(key);
          if (held && held.rank <= rank) continue;
          const quote = quoteFare(dataset, flow, fare, date);
          if (quote) best.set(key, { rank, quote });
        }
      }
    }
  }
  return [...best.values()].map(({ quote }) => quote).toSorted((a, b) => a.pence - b.pence);
}

function quoteFare(
  dataset: RailDataset,
  flow: Flow,
  fare: FlowFare,
  date: IsoDate,
): FareQuote | null {
  const ticket = dataset.tickets.get(fare.ticketCode)?.find((type) => isCurrent(type, date));
  if (!ticket) return null;
  const route = dataset.routes.get(flow.routeCode)?.find((entry) => isCurrent(entry, date));
  const { code, description, travelClass, kind } = ticket;
  return {
    pence: fare.pence,
    ticket: { code, description, travelClass, kind },
    route: { code: flow.routeCode, description: route?.description ?? "" },
    toc: flow.toc,
    restriction: fare.restrictionCode
      ? describeRestriction(dataset, fare.restrictionCode, date)
      : null,
  };
}

/** A code with no current header still comes back, so a restricted fare never looks unrestricted. */
function describeRestriction(
  dataset: RailDataset,
  code: string,
  date: IsoDate,
): NonNullable<FareQuote["restriction"]> {
  const detail = dataset.restrictions.get(code)?.find((entry) => isCurrent(entry, date))?.detail;
  return {
    code,
    description: detail?.description ?? "",
    outward: detail?.outward ?? "",
    return: detail?.return ?? "",
  };
}
