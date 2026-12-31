import { type CrsCode, pence } from "@open-gbr/rail-core";
import {
  assessDelayRepay,
  type DarwinDelayEvent,
  type Delay,
  type DepartureBoard,
  type DepartureService,
  type FeedSource,
} from "./contract.ts";
import type { LdbwsBoard, LdbwsCallingPoint, LdbwsService } from "./ldbws.ts";

const DAY_MINUTES = 1440;
const HALF_DAY_MINUTES = 720;
const ATTRIBUTION = "Powered by National Rail Enquiries";
const FIXTURE_ATTRIBUTION = "Offline fixture: invented services, not live train times";
export const FUSED_ATTRIBUTION =
  "Published National Rail timetable with live Network Rail train movements (Network Rail Open Data)";
export const PUBLISHED_ATTRIBUTION = "Published National Rail timetable: scheduled times, no live running information";

/** Minutes after midnight for `HH:MM`, or `HH:MM*` where Darwin marks the time uncertain. */
function clockMinutes(text: string | null | undefined): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)\*?$/.exec(text ?? "");
  return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
}

/** Shortest signed gap between two clock times, so 23:55 to 00:10 is +15. */
function clockGap(from: number, to: number): number {
  const gap = to - from;
  if (gap < -HALF_DAY_MINUTES) return gap + DAY_MINUTES;
  return gap > HALF_DAY_MINUTES ? gap - DAY_MINUTES : gap;
}

/** `null` means Darwin gave no estimate ("Delayed", "No report"), which is not the same as on time. */
function minutesLate(scheduled: string | null | undefined, reported: string | null | undefined): number | null {
  if (reported?.toLowerCase() === "on time") return 0;
  const due = clockMinutes(scheduled);
  const now = clockMinutes(reported);
  return due === null || now === null ? null : Math.max(0, clockGap(due, now));
}

function alightingPoint(service: LdbwsService, to: string | undefined): LdbwsCallingPoint | undefined {
  const lists = (service.subsequentCallingPoints ?? []).map((list) => list.callingPoint ?? []);
  // The first list is the through train; the others are portions that divide from it.
  return to === undefined ? lists[0]?.at(-1) : lists.flat().find((point) => point.crs === to);
}

function serviceDelay(service: LdbwsService, alighting: LdbwsCallingPoint | undefined): Delay | null {
  const arrival = minutesLate(alighting?.st, alighting?.at ?? alighting?.et);
  if (arrival !== null) return { minutes: arrival, basis: "arrival" };
  const departure = minutesLate(service.std, service.etd);
  return departure === null ? null : { minutes: departure, basis: "departure" };
}

function callingCrsList(service: LdbwsService): ReadonlyArray<string> {
  const seen = new Set<string>();
  for (const list of service.subsequentCallingPoints ?? []) {
    for (const point of list.callingPoint ?? []) {
      if (point.isCancelled === true) continue;
      if (typeof point.crs === "string" && /^[A-Z]{3}$/.test(point.crs)) {
        seen.add(point.crs);
      }
    }
  }
  return [...seen];
}

function toService(service: LdbwsService, to: string | undefined): DepartureService | null {
  if (!service.serviceID || !service.std) return null;
  const alighting = alightingPoint(service, to);
  const callingCrs = callingCrsList(service);
  const cancelled =
    service.isCancelled === true || service.filterLocationCancelled === true || alighting?.isCancelled === true;
  return {
    serviceId: service.serviceID,
    operator: service.operator ?? null,
    operatorCode: service.operatorCode ?? null,
    origin: service.origin?.[0]?.locationName ?? null,
    destination: service.destination?.[0]?.locationName ?? null,
    alightingCrs: alighting?.crs ?? null,
    ...(callingCrs.length > 0 ? { callingCrs } : {}),
    platform: service.platform ?? null,
    scheduledDeparture: service.std,
    expectedDeparture: service.etd ?? null,
    cancelled,
    delay: cancelled ? null : serviceDelay(service, alighting),
    reason: (cancelled ? service.cancelReason : service.delayReason) ?? null,
  };
}

/** Turns an LDBWS reply into the public board shape. */
export function toDepartureBoard(
  raw: LdbwsBoard,
  source: FeedSource,
  to?: string,
  attribution: string = source === "fixture" ? FIXTURE_ATTRIBUTION : ATTRIBUTION,
): DepartureBoard {
  return {
    source,
    attribution,
    generatedAt: raw.generatedAt,
    crs: raw.crs,
    stationName: raw.locationName,
    services: (raw.trainServices ?? []).flatMap((service) => toService(service, to) ?? []),
  };
}

/** Local date the service was due to leave, which differs from the board's date around midnight. */
function departureDate(generatedAt: string, scheduledDeparture: string): string {
  const boardDate = generatedAt.slice(0, 10);
  const now = clockMinutes(generatedAt.slice(11, 16));
  const due = clockMinutes(scheduledDeparture);
  if (now === null || due === null) return boardDate;
  const daysAway = due - now > HALF_DAY_MINUTES ? -1 : due - now < -HALF_DAY_MINUTES ? 1 : 0;
  const date = new Date(`${boardDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + daysAway);
  return date.toISOString().slice(0, 10);
}

/** Only the band is read from this ticket, so the fare is arbitrary. */
const BAND_PROBE = { singleLegPence: pence(100), isReturnTicket: false, scheme: "dr15" } as const;

/** One event per service whose delay reaches the 15-minute band. */
export function toDelayEvents(board: DepartureBoard): ReadonlyArray<DarwinDelayEvent> {
  return board.services.flatMap((service) => {
    if (service.delay === null) return [];
    const { eligible, bandMinutes } = assessDelayRepay(service.delay, BAND_PROBE);
    if (!eligible) return [];
    const date = departureDate(board.generatedAt, service.scheduledDeparture);
    return [
      {
        type: "darwin.delay",
        version: 1,
        eventId: [board.source, date, board.crs, service.serviceId, bandMinutes].join("/"),
        source: board.source,
        observedAt: board.generatedAt,
        serviceId: service.serviceId,
        operatorCode: service.operatorCode,
        boardingCrs: board.crs as CrsCode,
        alightingCrs: service.alightingCrs as CrsCode | null,
        ...(service.callingCrs && service.callingCrs.length > 0
          ? { callingCrs: service.callingCrs as ReadonlyArray<CrsCode> }
          : {}),
        scheduledDeparture: service.scheduledDeparture,
        delay: service.delay,
      } satisfies DarwinDelayEvent,
    ];
  });
}
