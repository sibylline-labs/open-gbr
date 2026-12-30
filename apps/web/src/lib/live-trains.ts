/** Sorting, finding and describing the trains on the live map. */
import type { LiveTrain, LiveTrainDetail } from "@open-gbr/live-rail";
import { calculateDelayRepay, type DelayRepayResult, type DelayRepayScheme, type Pence } from "@open-gbr/rail-core";
import { t, type Locale } from "./i18n.ts";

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

export function matchesFilter(train: LiveTrain, { operator, band, text }: TrainFilter): boolean {
  if (operator !== null && train.operator !== operator) return false;
  if (band !== null && bandOf(train) !== band) return false;
  const wanted = text.trim().toLowerCase();
  return wanted === "" || [train.headcode, train.origin, train.destination].some((part) => part?.toLowerCase().includes(wanted));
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
export function delayText({ status, minutesLate, isDelayUnknown }: LiveTrain, locale: Locale): string {
  if (status === "cancelled") return t(locale, "darwin.cancelled");
  if (isDelayUnknown) return t(locale, "darwin.delayed");
  if (minutesLate === null) return t(locale, "map.bandUnknown");
  return minutesLate > 0 ? t(locale, "darwin.late", { minutes: minutesLate }) : t(locale, "darwin.onTime");
}
