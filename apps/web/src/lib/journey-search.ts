/** The journey a passenger is looking for, as it is held in the address of `/results` and `/checkout`. */
import { isStationGroupId, normalizeRailcardCode, shareAStation, toIsoDate, type RailcardCode } from "@open-gbr/rail-core";

export type TripType = "single" | "return" | "open_return";

export interface JourneySearch {
  /** A station code, or the id of a city. */
  readonly from?: string;
  readonly to?: string;
  readonly date?: string;
  readonly time?: string;
  readonly returnDate?: string;
  readonly returnTime?: string;
  readonly adults?: number;
  readonly children?: number;
  /** `none` says no Railcard even when the passenger has saved a default. */
  readonly railcard?: RailcardCode | "none";
  readonly type?: TripType;
  /** The chosen trains, each as `trainKey` names it, and the fare chosen on each. */
  readonly out?: string;
  readonly fare?: string;
  readonly back?: string;
  readonly backFare?: string;
}

/** A search with everything the planner needs. */
export interface PlannableSearch extends JourneySearch {
  readonly from: string;
  readonly to: string;
  readonly date: string;
  readonly time: string;
  readonly adults: number;
  readonly children: number;
  readonly type: TripType;
}

export const DEFAULT_TIME = "09:00";
export const MAX_PASSENGERS = 9;
const CRS = /^[A-Z]{3}$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
/** A departure time, and after a search for a city the stations too. */
const TRAIN = /^([01]\d|2[0-3]):[0-5]\d(@[A-Z]{3}-[A-Z]{3})?$/;
const FARE = /^[A-Za-z0-9-]{1,16}$/;

const text = (value: unknown, pattern: RegExp): string | undefined =>
  typeof value === "string" && pattern.test(value) ? value : undefined;

const isoDate = (value: unknown): string | undefined =>
  typeof value === "string" ? (toIsoDate(value) ?? undefined) : undefined;

function count(value: unknown, minimum: number): number | undefined {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isInteger(number) && number >= minimum && number <= MAX_PASSENGERS
    ? number
    : undefined;
}

const place = (value: unknown): string | undefined => {
  const code = typeof value === "string" ? value.toUpperCase() : "";
  return CRS.test(code) || isStationGroupId(code) ? code : undefined;
};

const tripType = (value: unknown): TripType | undefined =>
  value === "single" || value === "return" || value === "open_return" ? value : undefined;

/** Reads an address someone may have typed by hand. Anything malformed is dropped, never passed on. */
export function parseJourneySearch(raw: Record<string, unknown>): JourneySearch {
  const parsed = {
    from: place(raw["from"]),
    to: place(raw["to"]),
    date: isoDate(raw["date"]),
    time: text(raw["time"], CLOCK),
    returnDate: isoDate(raw["returnDate"]),
    returnTime: text(raw["returnTime"], CLOCK),
    adults: count(raw["adults"], 1),
    children: count(raw["children"], 0),
    railcard:
      typeof raw["railcard"] === "string"
        ? raw["railcard"] === "none"
          ? ("none" as const)
          : (normalizeRailcardCode(raw["railcard"]) ?? undefined)
        : undefined,
    type: tripType(raw["type"]),
    out: text(raw["out"], TRAIN),
    fare: text(raw["fare"], FARE),
    back: text(raw["back"], TRAIN),
    backFare: text(raw["backFare"], FARE),
  };
  return Object.fromEntries(Object.entries(parsed).filter(([, value]) => value !== undefined));
}

/**
 * What the passenger's saved default Railcard fills in when the address names no Railcard. An address that says `none`
 * keeps it empty, and a card past its last day is not used.
 */
export function withDefaultRailcard<S extends JourneySearch>(search: S, saved: RailcardCode | null): S {
  return search.railcard === undefined && saved !== null ? { ...search, railcard: saved } : search;
}

/** `null` until the address names a date and two places with no station in common. */
export function toPlannable(search: JourneySearch): PlannableSearch | null {
  const { from, to, date } = search;
  if (!from || !to || !date || shareAStation(from, to)) return null;
  const type = search.type ?? (search.returnDate ? "return" : "single");
  if (type === "return" && (!search.returnDate || search.returnDate < date)) return null;
  return {
    ...search,
    from,
    to,
    date,
    type,
    time: search.time ?? DEFAULT_TIME,
    adults: search.adults ?? 1,
    children: search.children ?? 0,
  };
}

/** The query `GET /v1/journeys/search` takes. The chosen trains and fares are not part of it. */
export function toApiQuery(search: PlannableSearch): string {
  const query = new URLSearchParams({
    from: search.from,
    to: search.to,
    date: search.date,
    time: search.time,
    ticketType: search.type,
    adults: String(search.adults),
    children: String(search.children),
  });
  if (search.type === "return" && search.returnDate) {
    query.set("returnDate", search.returnDate);
    query.set("returnTime", search.returnTime ?? DEFAULT_TIME);
  }
  if (search.railcard && search.railcard !== "none") query.set("railcard", search.railcard);
  return query.toString();
}

const londonParts = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export interface LondonNow {
  readonly date: string;
  readonly time: string;
}

/** Railway time, whatever the clock of the device or the Worker says. */
export function londonNow(at = new Date()): LondonNow {
  const part = Object.fromEntries(londonParts.formatToParts(at).map(({ type, value }) => [type, value]));
  return { date: `${part["year"]}-${part["month"]}-${part["day"]}`, time: `${part["hour"]}:${part["minute"]}` };
}

export function addDays(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** Moves a clock time, stopping at the ends of the day. */
export function shiftTime(time: string, minutes: number): string {
  const [hours = "0", mins = "0"] = time.split(":");
  const at = Math.max(0, Math.min(1439, Number(hours) * 60 + Number(mins) + minutes));
  return `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
}
