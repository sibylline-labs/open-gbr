/**
 * Journey planning over a `RailDataset` with the connection scan algorithm, including
 * RSPS5046 `.MCA` `AA` join/divide train associations and `.ALF` additional fixed links.
 */
import {
  activeAssociationsOn,
  outgoingFixedLinks,
  resolveFixedLink,
  tripsOn,
  type RailDataset,
  type Trip,
  type TripCall,
} from "./dataset.ts";
import { addDays, type IsoDate } from "./feeds/fixed-width.ts";
import type { FixedLink, FixedLinkMode } from "./feeds/rsps5046.ts";

const MINUTES_PER_DAY = 1440;

/** Optional stay-on-board train portion continuation (`AA` join/divide). */
export interface LegAssociation {
  readonly category: "join" | "divide";
  readonly atCrs: string;
}

/** Times are minutes past midnight of the search date; the next morning is over 1439. */
export interface JourneyLeg {
  readonly uid: string;
  readonly headcode: string | null;
  readonly toc: string | null;
  /** Present on non-rail RSPS5046 `.ALF` fixed links (`TUBE`, `WALK`, `METRO`, `TRANSFER`, ...). */
  readonly mode?: "RAIL" | FixedLinkMode;
  /** Present when this leg continues on an associated portion (`JJ` join / `VV` divide) with 0 changes. */
  readonly association?: LegAssociation;
  readonly from: string;
  readonly to: string;
  readonly departure: number;
  readonly arrival: number;
  readonly calls: readonly {
    readonly crs: string;
    readonly arrival: number | null;
    readonly departure: number | null;
    readonly platform: string | null;
  }[];
}

export interface Journey {
  readonly departure: number;
  readonly arrival: number;
  readonly changes: number;
  readonly legs: readonly JourneyLeg[];
}

/** A Tube, walk or tram between two stations. A rail replacement bus has an operator, so it is not one. */
export const isFixedLink = ({ toc, mode }: JourneyLeg): boolean => toc === null && mode !== undefined && mode !== "RAIL";

/** The legs from the first train to the last, without a fixed link at either end. */
export const trainsOf = ({ legs }: Journey): readonly JourneyLeg[] =>
  legs.slice(
    Math.max(0, legs.findIndex((leg) => !isFixedLink(leg))),
    legs.findLastIndex((leg) => !isFixedLink(leg)) + 1,
  );

export interface JourneySearch {
  readonly from: string;
  readonly to: string;
  readonly date: IsoDate;
  /** Minutes past midnight. */
  readonly departAfter: number;
  readonly limit: number;
}

/** One hop between consecutive calls of a train. */
interface Connection {
  readonly train: number;
  readonly trip: Trip;
  readonly index: number;
  readonly from: TripCall;
  readonly to: TripCall;
  readonly departure: number;
  readonly arrival: number;
}

interface PortionEdge {
  readonly targetTrain: number;
  readonly category: "join" | "divide";
  readonly atCrs: string;
}

interface PortionHandoff {
  readonly at: number;
  readonly atCrs: string;
  readonly category: "join" | "divide";
  readonly prev: RailArrival;
}

interface BoardedTrain {
  readonly boarded: Connection;
  readonly viaAssociation?: {
    readonly category: "join" | "divide";
    readonly atCrs: string;
    readonly prev: RailArrival;
  };
}

interface RailArrival {
  readonly kind: "rail";
  readonly at: number;
  readonly boarded: Connection;
  readonly alighted: Connection;
  readonly viaAssociation?: {
    readonly category: "join" | "divide";
    readonly atCrs: string;
    readonly prev: RailArrival;
  };
}

interface FixedLinkArrival {
  readonly kind: "fixed";
  readonly at: number;
  readonly from: string;
  readonly to: string;
  readonly depart: number;
  readonly link: FixedLink;
  readonly prev: RailArrival | null;
}

type Arrival = RailArrival | FixedLinkArrival;

function shift(call: TripCall, minutes: number): TripCall {
  return {
    ...call,
    arrival: call.arrival === null ? null : call.arrival + minutes,
    departure: call.departure === null ? null : call.departure + minutes,
  };
}

interface DayNetwork {
  readonly connections: readonly Connection[];
  /** Outgoing zero-change portion edges keyed by `${sourceTrain}|${crs}`. */
  readonly portionEdges: ReadonlyMap<string, readonly PortionEdge[]>;
}

/**
 * Hops of the day's trains, plus those of the day before that are still running after midnight,
 * paired with active passenger `AA` join/divide portion handoffs.
 */
function networkOn(dataset: RailDataset, date: IsoDate): DayNetwork {
  const prevDate = addDays(date, -1);
  const yesterdayTrips = tripsOn(dataset, prevDate).map((trip) => ({
    dayOffset: -1 as const,
    trip: {
      ...trip,
      calls: trip.calls.map((call) => shift(call, -MINUTES_PER_DAY)),
    },
  }));
  const todayTrips = tripsOn(dataset, date).map((trip) => ({
    dayOffset: 0 as const,
    trip,
  }));

  const allTrips = [...yesterdayTrips, ...todayTrips];
  const trainIndexByDayUid = new Map<string, number>();
  allTrips.forEach(({ dayOffset, trip }, train) => {
    trainIndexByDayUid.set(`${dayOffset}:${trip.uid}`, train);
  });

  const connections: Connection[] = [];
  allTrips.forEach(({ trip }, train) => {
    for (let index = 0; index + 1 < trip.calls.length; index++) {
      const from = trip.calls[index]!;
      const to = trip.calls[index + 1]!;
      const departure = from.departure ?? from.arrival;
      const arrival = to.arrival ?? to.departure;
      if (departure === null || arrival === null || departure < 0) continue;
      connections.push({ train, trip, index, from, to, departure, arrival });
    }
  });

  const portionEdges = new Map<string, PortionEdge[]>();
  const addEdge = (sourceTrain: number, edge: PortionEdge) => {
    const key = `${sourceTrain}|${edge.atCrs}`;
    const list = portionEdges.get(key);
    if (list) list.push(edge);
    else portionEdges.set(key, [edge]);
  };

  for (const [baseDate, baseDay] of [
    [prevDate, -1],
    [date, 0],
  ] as const) {
    for (const assoc of activeAssociationsOn(dataset, baseDate)) {
      const baseTrain = trainIndexByDayUid.get(`${baseDay}:${assoc.baseUid}`);
      const assocTrain = trainIndexByDayUid.get(
        `${baseDay + assoc.assocDayOffset}:${assoc.assocUid}`,
      );
      if (baseTrain === undefined || assocTrain === undefined || baseTrain === assocTrain) continue;
      if (assoc.category === "divide") {
        // Divide (VV): ride base through train into `crs`, stay aboard dividing `assoc` portion.
        addEdge(baseTrain, { targetTrain: assocTrain, category: "divide", atCrs: assoc.crs });
      } else {
        // Join (JJ): ride joining `assoc` portion into `crs`, stay aboard combined `base` train.
        addEdge(assocTrain, { targetTrain: baseTrain, category: "join", atCrs: assoc.crs });
      }
    }
  }

  return {
    connections: connections.toSorted((a, b) => a.departure - b.departure || a.arrival - b.arrival),
    portionEdges,
  };
}

function toRailLeg(arrival: RailArrival): JourneyLeg {
  const { boarded, alighted, viaAssociation } = arrival;
  const { uid, headcode, toc, calls } = boarded.trip;
  return {
    uid,
    headcode,
    toc,
    ...(viaAssociation
      ? { association: { category: viaAssociation.category, atCrs: viaAssociation.atCrs } }
      : {}),
    from: boarded.from.crs,
    to: alighted.to.crs,
    departure: boarded.departure,
    arrival: alighted.arrival,
    calls: calls
      .slice(boarded.index, alighted.index + 2)
      .map(({ crs, arrival: arr, departure: dep, platform }) => ({
        crs,
        arrival: arr,
        departure: dep,
        platform,
      })),
  };
}

function toFixedLinkLeg(arrival: FixedLinkArrival, depart = arrival.depart): JourneyLeg {
  const arrive = depart + arrival.link.minutes;
  return {
    uid: `ALF:${arrival.link.mode}:${arrival.from}-${arrival.to}`,
    headcode: null,
    toc: null,
    mode: arrival.link.mode,
    from: arrival.from,
    to: arrival.to,
    departure: depart,
    arrival: arrive,
    calls: [
      { crs: arrival.from, arrival: null, departure: depart, platform: null },
      { crs: arrival.to, arrival: arrive, departure: null, platform: null },
    ],
  };
}

function dateForMinutes(baseDate: IsoDate, minutes: number): IsoDate {
  const dayOffset = Math.floor(minutes / MINUTES_PER_DAY);
  return dayOffset === 0 ? baseDate : addDays(baseDate, dayOffset);
}

function earliestArrival(
  dataset: RailDataset,
  network: DayNetwork,
  date: IsoDate,
  from: string,
  to: string,
  departAfter: number,
): Journey | null {
  const reached = new Map<string, Arrival>();
  const aboard = new Map<number, BoardedTrain>();
  const portionReady = new Map<number, PortionHandoff>();

  const readyAt = (crs: string): number => {
    if (crs === from) return departAfter;
    const arrival = reached.get(crs);
    if (!arrival) return Number.POSITIVE_INFINITY;
    return arrival.at + (dataset.stations.get(crs)?.changeMinutes ?? 0);
  };

  const relaxFixedLinks = (
    originCrs: string,
    departMinutes: number,
    prev: RailArrival | null,
  ): void => {
    if (dataset.fixedLinks.length === 0) return;
    const linkDate = dateForMinutes(date, departMinutes);
    const links = outgoingFixedLinks(dataset, originCrs, linkDate, departMinutes);
    for (const link of links) {
      if (link.to === from) continue;
      const arriveAt = departMinutes + link.minutes;
      if (arriveAt < (reached.get(link.to)?.at ?? Number.POSITIVE_INFINITY)) {
        reached.set(link.to, {
          kind: "fixed",
          at: arriveAt,
          from: link.from,
          to: link.to,
          depart: departMinutes,
          link,
          prev,
        });
      }
    }
  };

  // Allow starting from `from` via an active fixed link (e.g. Tube to another London terminal).
  relaxFixedLinks(from, departAfter, null);

  for (const hop of network.connections) {
    if (hop.departure >= (reached.get(to)?.at ?? Number.POSITIVE_INFINITY)) break;
    let state = aboard.get(hop.train);
    if (!state) {
      const handoff = portionReady.get(hop.train);
      const canUsePortion =
        handoff !== undefined && handoff.atCrs === hop.from.crs && hop.departure >= handoff.at;
      const normalReady = readyAt(hop.from.crs);
      const canBoardNormally = hop.from.canBoard && hop.departure >= normalReady;

      if (canUsePortion && (!canBoardNormally || handoff.at <= normalReady)) {
        state = {
          boarded: hop,
          viaAssociation: {
            category: handoff.category,
            atCrs: handoff.atCrs,
            prev: handoff.prev,
          },
        };
        aboard.set(hop.train, state);
      } else if (canBoardNormally) {
        state = { boarded: hop };
        aboard.set(hop.train, state);
      } else {
        continue;
      }
    }
    const { crs, canAlight } = hop.to;
    const candidateRailArrival: RailArrival = {
      kind: "rail",
      at: hop.arrival,
      boarded: state.boarded,
      alighted: hop,
      ...(state.viaAssociation ? { viaAssociation: state.viaAssociation } : {}),
    };

    const outgoingPortions = network.portionEdges.get(`${hop.train}|${crs}`);
    if (outgoingPortions) {
      for (const edge of outgoingPortions) {
        const existing = portionReady.get(edge.targetTrain);
        if (!existing || hop.arrival < existing.at) {
          portionReady.set(edge.targetTrain, {
            at: hop.arrival,
            atCrs: edge.atCrs,
            category: edge.category,
            prev: candidateRailArrival,
          });
        }
      }
    }

    if (!canAlight || crs === from) continue;
    if (hop.arrival < (reached.get(crs)?.at ?? Number.POSITIVE_INFINITY)) {
      reached.set(crs, candidateRailArrival);
      // RSPS5046 §5.11.1.3: fixed-link transit time is summated with origin and destination MCTs.
      const linkDepart = hop.arrival + (dataset.stations.get(crs)?.changeMinutes ?? 0);
      relaxFixedLinks(crs, linkDepart, candidateRailArrival);
    }
  }

  const endArrival = reached.get(to);
  if (!endArrival) return null;

  const legs: JourneyLeg[] = [];
  let cursor: Arrival | undefined = endArrival;
  let steps = 0;
  let firstFixedArrival: FixedLinkArrival | null = null;
  while (cursor) {
    if (++steps > 64) return null;
    if (cursor.kind === "fixed") {
      if (cursor.prev === null) firstFixedArrival = cursor;
      legs.unshift(toFixedLinkLeg(cursor));
      if (cursor.prev) {
        cursor = cursor.prev;
      } else {
        if (cursor.from !== from) return null;
        break;
      }
    } else {
      legs.unshift(toRailLeg(cursor));
      if (cursor.viaAssociation) {
        cursor = cursor.viaAssociation.prev;
      } else if (cursor.boarded.from.crs === from) {
        break;
      } else {
        cursor = reached.get(cursor.boarded.from.crs);
        if (!cursor) return null;
      }
    }
  }

  if (legs.length === 0) return null;

  // When a journey begins with a fixed link into a rail leg, tighten the fixed-link departure
  // to the latest valid time that makes the rail connection (with destination station MCT).
  if (firstFixedArrival && legs.length >= 2) {
    const railLeg = legs[1]!;
    const destChange = dataset.stations.get(firstFixedArrival.to)?.changeMinutes ?? 0;
    const latestDepart = railLeg.departure - destChange - firstFixedArrival.link.minutes;
    if (latestDepart > firstFixedArrival.depart) {
      const candidate = Math.max(departAfter, latestDepart);
      const checkLink = resolveFixedLink(
        dataset,
        firstFixedArrival.from,
        firstFixedArrival.to,
        dateForMinutes(date, candidate),
        candidate,
      );
      if (
        checkLink &&
        checkLink.mode === firstFixedArrival.link.mode &&
        checkLink.minutes === firstFixedArrival.link.minutes
      ) {
        legs[0] = toFixedLinkLeg(firstFixedArrival, candidate);
      }
    }
  }

  const railLegs = legs.filter((leg) => !leg.mode || leg.mode === "RAIL");
  const associatedContinuations = railLegs.filter((leg) => leg.association !== undefined).length;
  const changes = Math.max(0, railLegs.length - 1 - associatedContinuations);

  return {
    departure: legs[0]!.departure,
    arrival: legs.at(-1)!.arrival,
    changes,
    legs,
  };
}

/**
 * Up to `limit` journeys in departure order. A journey is left out when another leaves no earlier,
 * arrives no later and needs no more changes.
 */
export function planJourneys(dataset: RailDataset, search: JourneySearch): readonly Journey[] {
  const { from, to, date, departAfter, limit } = search;
  if (from === to) return [];
  const network = networkOn(dataset, date);
  let journeys: Journey[] = [];
  let after = departAfter;
  while (after < MINUTES_PER_DAY) {
    const next = earliestArrival(dataset, network, date, from, to, after);
    if (!next || next.departure >= MINUTES_PER_DAY) break;
    // Arrivals never get earlier, so a journey is settled once a later arrival has been seen.
    journeys = journeys.filter(
      (held) => held.arrival < next.arrival || held.changes < next.changes,
    );
    journeys.push(next);
    const hasRailLeg = next.legs.some((leg) => !leg.mode || leg.mode === "RAIL");
    if (!hasRailLeg) break;
    if (journeys.length > limit && next.arrival > journeys[limit - 1]!.arrival) break;
    after = next.departure + 1;
  }
  return journeys.slice(0, limit);
}
