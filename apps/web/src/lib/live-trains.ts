/** Sorting, finding and describing the trains on the live map. */
import type { LiveTrain, LiveTrainDetail } from "@open-gbr/live-rail";
import { calculateDelayRepay, getGbStation, type DelayRepayResult, type DelayRepayScheme, type Pence } from "@open-gbr/rail-core";
import { t, type Locale, type TranslationKey } from "./i18n.ts";
import { londonNow } from "./journey-search.ts";
import { operatorName } from "./operators.ts";
import { localiseStationName, stationName } from "./stations.ts";

export const BANDS = ["on-time", "late", "very-late", "cancelled", "unknown"] as const;
/** How a train is running, as the map colours it. */
export type Band = (typeof BANDS)[number];

/** Fewer minutes than this and the railway counts a train as on time. */
const LATE_FROM = 5;
/** Delay Repay starts here with most operators. */
const VERY_LATE_FROM = 15;

export function bandOf({ status, minutesLate }: Pick<LiveTrain, "status" | "minutesLate">): Band {
  if (status === "cancelled") return "cancelled";
  if (minutesLate === null) return "unknown";
  if (minutesLate >= VERY_LATE_FROM) return "very-late";
  return minutesLate >= LATE_FROM ? "late" : "on-time";
}

export interface TrainFilter {
  readonly operator: string | null;
  readonly band: Band | null;
  /** Part of a headcode or of where the train starts or ends. */
  readonly text: string;
}

export const NO_FILTER: TrainFilter = { operator: null, band: null, text: "" };

export function matchesFilter(train: LiveTrain, { operator, band, text }: TrainFilter, locale: Locale = "en-GB"): boolean {
  if (operator !== null && train.operator !== operator) return false;
  if (band !== null && bandOf(train) !== band) return false;
  const wanted = text.trim().toLowerCase();
  if (wanted === "") return true;
  const names = [train.headcode, train.origin, train.destination];
  if (locale !== "en-GB") {
    if (train.origin !== null) names.push(localiseStationName(train.origin, locale));
    if (train.destination !== null) names.push(localiseStationName(train.destination, locale));
  }
  return names.some((part) => part?.toLowerCase().includes(wanted));
}

/** The latest first, then by headcode so the list keeps still. */
export const byDelay = (a: LiveTrain, b: LiveTrain): number =>
  (b.minutesLate ?? 0) - (a.minutesLate ?? 0) || a.headcode.localeCompare(b.headcode) || a.id.localeCompare(b.id);

/** What `?train=` holds, so that a link opens the same train for someone else. */
export const trainRef = (train: LiveTrain): string => train.rid ?? train.id;

/**
 * Every train a link may mean. An id means one. Headcodes repeat around the country, so a headcode
 * can mean several, and then the visitor has to choose.
 */
export function trainsNamed(trains: readonly LiveTrain[], ref: string): readonly LiveTrain[] {
  const exact = trains.find(({ id, rid }) => id === ref || rid === ref);
  return exact ? [exact] : trains.filter(({ headcode }) => headcode === ref.toUpperCase());
}

/** Whether a link gives only a headcode. The feed looks a train up by id alone. */
export const isHeadcode = (ref: string): boolean => /^\d[A-Z]\d\d$/i.test(ref);

export type LiveCall = LiveTrainDetail["calls"][number];

/** Stops a passenger on board can still get off at. A report from a later place puts a stop behind the train, even if none came from the stop itself. */
export function stopsAhead({ calls }: Pick<LiveTrainDetail, "calls">): readonly LiveCall[] {
  const behind = calls.findLastIndex(({ arrival, departure, pass }) => [arrival, departure, pass].some((time) => time?.isActual));
  return calls.slice(behind + 1).filter(({ isPublic, crs, arrival, cancelled }) => isPublic && crs !== null && arrival !== null && !cancelled);
}

/** Minutes late at a stop ahead: what is forecast there, else how late the train is now. `null` when nobody has said. */
export function minutesLateAt(train: LiveTrainDetail, stop: LiveCall): number | null {
  if (train.status === "cancelled" || train.isDelayUnknown) return null;
  return stop.arrival?.minutesLate ?? train.minutesLate;
}

export interface Refund {
  readonly scheme: DelayRepayScheme;
  /** What is due if the train arrives this late. */
  readonly due: DelayRepayResult;
  /** The delay at which this scheme starts to pay, and what it then pays. */
  readonly from: { readonly minutes: number; readonly refundPence: Pence };
}

const SCHEMES = [
  { scheme: "dr15", minutes: 15 },
  { scheme: "dr30", minutes: 30 },
] as const;

/** What each scheme pays on one leg. `singleLegPence` is a single, or half of a return. */
export const refundsFor = (delayMinutes: number, singleLegPence: Pence, isReturnTicket: boolean): readonly Refund[] =>
  SCHEMES.map(({ scheme, minutes }) => {
    const pay = (delay: number) => calculateDelayRepay({ delayMinutes: delay, singleLegPence, isReturnTicket, scheme });
    return { scheme, due: pay(delayMinutes), from: { minutes, refundPence: pay(minutes).refundPence } };
  });

/** How a train is running, in the words the departure board uses. */
export function delayText(
  { status, minutesLate, isDelayUnknown }: Pick<LiveTrain, "status" | "minutesLate" | "isDelayUnknown">,
  locale: Locale,
): string {
  if (status === "cancelled") return t(locale, "darwin.cancelled");
  if (isDelayUnknown) return t(locale, "darwin.delayed");
  if (minutesLate === null) return t(locale, "map.bandUnknown");
  return minutesLate > 0 ? t(locale, "darwin.late", { minutes: minutesLate }) : t(locale, "darwin.onTime");
}

const DELAY_REASON_KEYS: Readonly<Record<string, TranslationKey>> = {
  "this train has been delayed by a fault with the signalling system": "reason.signallingFault",
  "this train has been delayed by a late running train being in front of this one": "reason.lateTrainAhead",
  "this train has been delayed by a shortage of train crew": "reason.crewShortage",
  "this train has been delayed by a speed restriction because of high track temperatures": "reason.speedRestrictionHeat",
  "this train has been cancelled because of a fault on this train": "reason.trainFaultCancelled",
};

/** Translates known live-feed delay reasons into the chosen language, leaving unknown external wording verbatim. */
export function localiseDelayReason(reason: string, locale: Locale): string {
  if (locale === "en-GB") return reason;
  const key = DELAY_REASON_KEYS[reason.trim().replace(/\.+$/, "").toLowerCase()];
  return key === undefined ? reason : t(locale, key);
}

export type LookupDirection = "departure" | "arrival";

/** Shape of one service returned by `GET /api/stations/:crs/departures`. */
export interface LookupDepartureService {
  readonly serviceId: string;
  readonly operator?: string | null;
  readonly operatorCode?: string | null;
  readonly origin?: string | null;
  readonly destination?: string | null;
  readonly alightingCrs?: string | null;
  readonly callingCrs?: readonly string[];
  readonly platform?: string | null;
  readonly scheduledDeparture: string;
  readonly expectedDeparture?: string | null;
  readonly cancelled?: boolean;
  readonly delay?: { readonly minutes: number; readonly basis: "arrival" | "departure" } | null;
  readonly reason?: string | null;
  readonly headcode?: string | null;
}

export interface LookupDepartureBoard {
  readonly source?: string;
  readonly crs?: string;
  readonly stationName?: string;
  readonly services: readonly LookupDepartureService[];
}

export interface TrainLookupMatch {
  readonly key: string;
  readonly scheduledTime: string | null;
  readonly origin: string | null;
  readonly destination: string | null;
  readonly platform: string | null;
  readonly operator: string | null;
  readonly headcode: string | null;
  readonly cancelled: boolean;
  readonly minutesLate: number | null;
  readonly isDelayUnknown: boolean;
  readonly train: LiveTrain | null;
  /** Circular minute distance from the requested time, or `null` when unconstrained or unknown. */
  readonly timeDiff: number | null;
  /** Query text to populate the GB-wide filter when the train is not currently on the map. */
  readonly searchHint: string | null;
}

export interface LookupTrainsOptions {
  readonly stationCrs: string;
  readonly direction: LookupDirection;
  readonly time: string;
  readonly trains: readonly LiveTrain[];
  readonly departures?: readonly LookupDepartureService[];
}

/** Matches services within this many minutes of a requested scheduled time. */
export const LOOKUP_WINDOW_MINUTES = 30;

const CLOCK_RE = /^(\d{1,2}):(\d{2})$/;

/** Parse `HH:MM` (24-hour clock) into minutes since midnight, or `null` when blank or malformed. */
export function parseClockMinutes(raw: string): number | null {
  const match = CLOCK_RE.exec(raw.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return null;
  }
  return hours * 60 + minutes;
}

function minuteDiff(a: number, b: number): number {
  const raw = Math.abs(a - b) % 1440;
  return Math.min(raw, 1440 - raw);
}

const normalizePlace = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[\u2018\u2019'`]/g, "'")
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

function stationNamesFor(crs: string): ReadonlySet<string> {
  const names = new Set<string>([normalizePlace(crs)]);
  const add = (value: string | null | undefined): void => {
    if (!value) return;
    const normalized = normalizePlace(value);
    if (normalized !== "") names.add(normalized);
  };
  add(stationName(crs, "en-GB"));
  add(stationName(crs, "cy-GB"));
  const station = getGbStation(crs);
  if (station) {
    add(station.name);
    for (const alias of station.aliases) add(alias);
  }
  return names;
}

function matchesStation(place: string | null, names: ReadonlySet<string>, crs: string): boolean {
  if (!place) return false;
  if (place.trim().toUpperCase() === crs.toUpperCase()) return true;
  return names.has(normalizePlace(place));
}

function scheduledTimeFromWaypoint(atMs: number, minutesLate: number | null): string {
  return londonNow(new Date(atMs - (minutesLate ?? 0) * 60_000)).time;
}

function operatorsMatch(service: LookupDepartureService, train: LiveTrain): "match" | "mismatch" | "unknown" {
  const hasServiceOp = Boolean(service.operatorCode || service.operator);
  if (!hasServiceOp || !train.operator) return "unknown";
  const trainOpCode = train.operator.toUpperCase();
  const trainOpName = normalizePlace(operatorName(train.operator));
  const rawTrainOp = normalizePlace(train.operator);
  if (service.operatorCode && service.operatorCode.toUpperCase() === trainOpCode) return "match";
  if (service.operator) {
    const svcOpNorm = normalizePlace(service.operator);
    if (svcOpNorm !== "" && (svcOpNorm === trainOpName || svcOpNorm === rawTrainOp)) return "match";
  }
  return "mismatch";
}

function scoreHeuristicCandidate(
  service: LookupDepartureService,
  stationCrs: string,
  train: LiveTrain,
): number {
  if (!service.destination || !train.destination) return -1;
  if (normalizePlace(service.destination) !== normalizePlace(train.destination)) return -1;

  const op = operatorsMatch(service, train);
  if (op === "mismatch") return -1;

  let score = op === "match" ? 4 : 0;
  if (service.origin && train.origin && normalizePlace(service.origin) === normalizePlace(train.origin)) {
    score += 2;
  }

  const depMins = parseClockMinutes(service.scheduledDeparture);
  if (depMins !== null && train.segment?.from.crs === stationCrs) {
    const trainDepMins = parseClockMinutes(scheduledTimeFromWaypoint(train.segment.from.at, train.minutesLate));
    if (trainDepMins !== null) {
      const diff = minuteDiff(trainDepMins, depMins);
      if (diff > 60) return -1;
      if (diff <= LOOKUP_WINDOW_MINUTES) score += 3;
      if (diff <= 5) score += 2;
    }
  } else if (depMins !== null && train.segment?.to?.crs === stationCrs) {
    const trainArrMins = parseClockMinutes(scheduledTimeFromWaypoint(train.segment.to.at, train.minutesLate));
    if (trainArrMins !== null && minuteDiff(trainArrMins, depMins) <= 60) {
      score += 2;
    }
  }

  if (service.cancelled && train.status === "cancelled") {
    score += 2;
  } else if (service.delay && train.minutesLate !== null) {
    if (Math.abs(service.delay.minutes - train.minutesLate) <= 2) score += 2;
  }

  return score;
}

/** Match one scheduled departure row to the best live train, avoiding already-claimed trains when possible. */
export function matchLiveTrainForService(
  service: LookupDepartureService,
  stationCrs: string,
  trains: readonly LiveTrain[],
  usedIds: ReadonlySet<string> = new Set(),
): LiveTrain | null {
  const pool = trains.filter((train) => !usedIds.has(train.id));

  // 1. Exact identifier match (uid, rid, or live id).
  const byId = pool.find(
    (train) => train.id === service.serviceId || train.uid === service.serviceId || train.rid === service.serviceId,
  );
  if (byId) return byId;

  // 2. Headcode match (explicit field or headcode-shaped serviceId).
  const candidateHeadcode = service.headcode ?? (isHeadcode(service.serviceId) ? service.serviceId : null);
  if (candidateHeadcode) {
    const upper = candidateHeadcode.toUpperCase();
    const byHeadcode = pool.filter((train) => train.headcode.toUpperCase() === upper);
    if (byHeadcode.length === 1) return byHeadcode[0]!;
    if (byHeadcode.length > 1) {
      const scored = byHeadcode
        .map((train) => ({ train, score: scoreHeuristicCandidate(service, stationCrs, train) }))
        .toSorted((a, b) => b.score - a.score || a.train.id.localeCompare(b.train.id));
      return scored[0]!.train;
    }
  }

  // 3. Route + operator + delay / waypoint time match.
  let best: { readonly train: LiveTrain; readonly score: number } | null = null;
  for (const train of pool) {
    const score = scoreHeuristicCandidate(service, stationCrs, train);
    if (score >= 4 && (best === null || score > best.score)) {
      best = { train, score };
    }
  }
  return best?.train ?? null;
}

/**
 * Reverse-lookup trains by station, direction, and optional scheduled time (`HH:MM`).
 * Cross-matches scheduled `/departures` rows against live `trains`, and scans live `trains`
 * directly for arrivals or departures when a station has no board row for that direction.
 */
export function lookupTrainsByStationTime({
  stationCrs,
  direction,
  time,
  trains,
  departures = [],
}: LookupTrainsOptions): readonly TrainLookupMatch[] {
  const crs = stationCrs.trim().toUpperCase();
  const targetMinutes = parseClockMinutes(time);
  const names = stationNamesFor(crs);
  const usedIds = new Set<string>();
  const boardMatches: TrainLookupMatch[] = [];

  if (direction === "departure" && departures.length > 0) {
    const filtered = departures
      .map((service, index) => {
        const depMins = parseClockMinutes(service.scheduledDeparture);
        const diff = targetMinutes !== null && depMins !== null ? minuteDiff(depMins, targetMinutes) : null;
        return { service, index, depMins, diff };
      })
      .filter(({ diff }) => targetMinutes === null || (diff !== null && diff <= LOOKUP_WINDOW_MINUTES))
      .toSorted((a, b) => {
        if (targetMinutes !== null) {
          return (a.diff ?? 9999) - (b.diff ?? 9999) || (a.depMins ?? 9999) - (b.depMins ?? 9999) || a.index - b.index;
        }
        return a.index - b.index;
      });

    for (const { service, diff } of filtered) {
      const train = matchLiveTrainForService(service, crs, trains, usedIds);
      if (train) usedIds.add(train.id);
      const headcode =
        train?.headcode ??
        (service.headcode ? service.headcode.toUpperCase() : isHeadcode(service.serviceId) ? service.serviceId.toUpperCase() : null);
      const searchHint =
        train?.headcode ??
        headcode ??
        service.destination ??
        stationName(crs, "en-GB");

      boardMatches.push({
        key: `dep-${service.serviceId}-${service.scheduledDeparture}`,
        scheduledTime: service.scheduledDeparture,
        origin: service.origin ?? train?.origin ?? null,
        destination: service.destination ?? train?.destination ?? null,
        platform: service.platform ?? null,
        operator: service.operator ?? service.operatorCode ?? train?.operator ?? null,
        headcode,
        cancelled: Boolean(service.cancelled || train?.status === "cancelled"),
        minutesLate: train ? train.minutesLate : (service.delay?.minutes ?? null),
        isDelayUnknown: train ? train.isDelayUnknown : service.expectedDeparture === "Delayed",
        train,
        timeDiff: diff,
        searchHint,
      });
    }
  }

  const liveMatches: TrainLookupMatch[] = [];
  for (const train of trains) {
    if (usedIds.has(train.id)) continue;

    let scheduledTime: string | null = null;
    if (direction === "arrival") {
      const headingHere = train.segment?.to?.crs === crs;
      const destHere = matchesStation(train.destination, names, crs);
      if (!headingHere && !destHere) continue;
      if (headingHere && train.segment?.to) {
        scheduledTime = scheduledTimeFromWaypoint(train.segment.to.at, train.minutesLate);
      }
    } else {
      const leavingHere = train.segment?.from.crs === crs;
      const originHere = matchesStation(train.origin, names, crs);
      if (!leavingHere && !originHere) continue;
      if (leavingHere && train.segment) {
        scheduledTime = scheduledTimeFromWaypoint(train.segment.from.at, train.minutesLate);
      }
    }

    const schedMins = scheduledTime !== null ? parseClockMinutes(scheduledTime) : null;
    const diff = targetMinutes !== null && schedMins !== null ? minuteDiff(schedMins, targetMinutes) : null;
    if (targetMinutes !== null && diff !== null && diff > LOOKUP_WINDOW_MINUTES) continue;

    liveMatches.push({
      key: `live-${direction}-${train.id}`,
      scheduledTime,
      origin: train.origin,
      destination: train.destination,
      platform: null,
      operator: train.operator,
      headcode: train.headcode,
      cancelled: train.status === "cancelled",
      minutesLate: train.minutesLate,
      isDelayUnknown: train.isDelayUnknown,
      train,
      timeDiff: diff,
      searchHint: train.headcode,
    });
  }

  const combined = [...boardMatches, ...liveMatches];
  if (targetMinutes !== null) {
    return combined.toSorted((a, b) => {
      const aHasTime = a.timeDiff !== null;
      const bHasTime = b.timeDiff !== null;
      if (aHasTime !== bHasTime) return aHasTime ? -1 : 1;
      if (aHasTime && bHasTime && a.timeDiff !== b.timeDiff) return a.timeDiff! - b.timeDiff!;
      if ((a.train !== null) !== (b.train !== null)) return a.train !== null ? -1 : 1;
      const aMins = a.scheduledTime !== null ? (parseClockMinutes(a.scheduledTime) ?? 9999) : 9999;
      const bMins = b.scheduledTime !== null ? (parseClockMinutes(b.scheduledTime) ?? 9999) : 9999;
      return aMins - bMins || (a.headcode ?? "").localeCompare(b.headcode ?? "");
    });
  }

  if (direction === "arrival") {
    return combined.toSorted((a, b) => {
      const aMins = a.scheduledTime !== null ? (parseClockMinutes(a.scheduledTime) ?? 9999) : 9999;
      const bMins = b.scheduledTime !== null ? (parseClockMinutes(b.scheduledTime) ?? 9999) : 9999;
      return aMins - bMins || (b.minutesLate ?? 0) - (a.minutesLate ?? 0) || (a.headcode ?? "").localeCompare(b.headcode ?? "");
    });
  }

  return combined;
}
