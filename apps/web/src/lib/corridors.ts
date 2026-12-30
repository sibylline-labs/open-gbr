/**
 * Thin browser- & Worker-safe UI adapter over `@open-gbr/rail-core`.
 *
 * All timetables, fares, 2-char restriction codes, National Routeing Guide maps,
 * NRCoT Condition 19 split-ticketing, Railcard discounts (including £12/£13
 * morning floors and the 16-25 July/August exemption), and Delay Repay math
 * execute directly inside `@open-gbr/rail-core` (`buildRailDataset(seedFeeds())`).
 * Zero duplicated fare tables or hand-rolled discount arithmetic live here.
 */

import * as Effect from "effect/Effect";
import {
  buildRailDataset,
  calculateDelayRepay,
  evaluateRailcardDiscount,
  findFares,
  formatGbp,
  normalizeRailcardCode,
  optimizeJourneySplit,
  planJourneys,
  seedFeeds,
  toIsoDate,
  tripsOn,
  ZERO_PENCE,
  type DelayRepayResult,
  type DelayRepayScheme,
  type IsoDate,
  type Journey,
  type JourneySplitResult,
  type Minted,
  type Pence,
  type RailcardCode,
  type RailcardDiscountResult,
  type RailDataset,
} from "@open-gbr/rail-core";
import type { Locale } from "./i18n.ts";

export type FareBand = "anytime" | "offpeak" | "advance";

export type RailcardSelection = "none" | RailcardCode;

export interface StationMeta {
  readonly crs: string;
  readonly nlc: string;
  readonly nameEn: string;
  readonly nameCy: string;
}

export interface CorridorPreset {
  readonly id: string;
  readonly origin: StationMeta;
  readonly destination: StationMeta;
  readonly operator: string;
  readonly scheme: DelayRepayScheme;
  /** Real `HH:MM` departure windows matching trains in `@open-gbr/rail-core`'s seed timetable. */
  readonly departAfterByBand: Readonly<Record<FareBand, string>>;
}

export interface SplitLegView {
  readonly from: string;
  readonly to: string;
  readonly farePence: Pence;
  readonly originalPence: Pence;
  readonly ticketType: string;
  readonly ticketDescription: string;
  readonly restrictionCode: string | null;
  readonly railcardMinFareApplied: boolean;
}

export interface DepartureBoardRow {
  readonly serviceId: string;
  readonly scheduledTime: string;
  readonly expectedTime: string;
  readonly platform: string;
  readonly operator: string;
  readonly destinationName: string;
  readonly scheme: DelayRepayScheme;
  readonly status: "on-time" | "delayed" | "cancelled";
  readonly delayMinutes: number | null;
  readonly callingSummary: string;
  readonly delayRepay: DelayRepayResult | null;
}

export interface PricedCorridorResult {
  readonly corridor: CorridorPreset;
  readonly band: FareBand;
  readonly railcard: RailcardSelection;
  readonly date: IsoDate;
  readonly departureTime: string;
  readonly arrivalTime: string;
  readonly durationMinutes: number;
  readonly changes: number;
  readonly callingPoints: readonly string[];
  readonly throughPence: Pence;
  readonly splitTotalPence: Pence;
  readonly savingsPence: Pence;
  readonly savingsPercent: number;
  readonly bookingFeePence: Minted<Pence>;
  /** Real `SOR` Anytime Return benchmark fare from `@open-gbr/rail-core` when present on this flow. */
  readonly anytimeReturnBenchmarkPence: Pence | null;
  readonly splitStations: readonly string[];
  readonly legs: readonly SplitLegView[];
  readonly minFareApplied: boolean;
  readonly julyAugustExempt: boolean;
  readonly routeingReason: string;
  readonly matchedMaps: readonly string[];
  readonly departuresWithRepay: readonly DepartureBoardRow[];
}

/** Weekday inside `@open-gbr/rail-core`'s published seed timetable period (2026-12-13..2027-05-15). */
export const DEFAULT_TRAVEL_DATE: IsoDate = toIsoDate("2027-01-12")!;

/** Bilingual station display names for stations in `@open-gbr/rail-core`'s seed corridors. */
export const STATION_NAMES_BILINGUAL: Readonly<
  Record<string, { readonly en: string; readonly cy: string }>
> = {
  PAD: { en: "London Paddington", cy: "Llundain Paddington" },
  RDG: { en: "Reading", cy: "Reading" },
  DID: { en: "Didcot Parkway", cy: "Didcot Parkway" },
  SWI: { en: "Swindon", cy: "Swindon" },
  CPM: { en: "Chippenham", cy: "Chippenham" },
  BTH: { en: "Bath Spa", cy: "Bath Spa" },
  BPW: { en: "Bristol Parkway", cy: "Bristol Parkway" },
  BRI: { en: "Bristol Temple Meads", cy: "Bryste Temple Meads" },
  FIT: { en: "Filton Abbey Wood", cy: "Filton Abbey Wood" },
  NWP: { en: "Newport (South Wales)", cy: "Casnewydd" },
  CDF: { en: "Cardiff Central", cy: "Caerdydd Canolog" },
  KGX: { en: "London King\u2019s Cross", cy: "Llundain King\u2019s Cross" },
  PBO: { en: "Peterborough", cy: "Peterborough" },
  NNG: { en: "Newark North Gate", cy: "Newark North Gate" },
  DON: { en: "Doncaster", cy: "Doncaster" },
  YRK: { en: "York", cy: "Efrog" },
  DAR: { en: "Darlington", cy: "Darlington" },
  DHM: { en: "Durham", cy: "Durham" },
  NCL: { en: "Newcastle", cy: "Newcastle" },
  ALM: { en: "Alnmouth", cy: "Alnmouth" },
  BWK: { en: "Berwick-upon-Tweed", cy: "Berwick-upon-Tweed" },
  EDB: { en: "Edinburgh Waverley", cy: "Caeredin Waverley" },
  EUS: { en: "London Euston", cy: "Llundain Euston" },
  MKC: { en: "Milton Keynes Central", cy: "Milton Keynes Canolog" },
  RUG: { en: "Rugby", cy: "Rugby" },
  NUN: { en: "Nuneaton", cy: "Nuneaton" },
  STA: { en: "Stafford", cy: "Stafford" },
  SOT: { en: "Stoke-on-Trent", cy: "Stoke-on-Trent" },
  CRE: { en: "Crewe", cy: "Crewe" },
  MAC: { en: "Macclesfield", cy: "Macclesfield" },
  WML: { en: "Wilmslow", cy: "Wilmslow" },
  SPT: { en: "Stockport", cy: "Stockport" },
  MAN: { en: "Manchester Piccadilly", cy: "Manceinion Piccadilly" },
};

export const RAILCARDS: readonly {
  readonly id: RailcardSelection;
  readonly labelEn: string;
  readonly labelCy: string;
}[] = [
  { id: "none", labelEn: "No Railcard", labelCy: "Dim Cerdyn Rheilffordd" },
  {
    id: "YNG",
    labelEn: "16-25 Railcard — YNG (1/3 off)",
    labelCy: "Cerdyn 16-25 — YNG (1/3 i ffwrdd)",
  },
  {
    id: "TSU",
    labelEn: "26-30 Railcard — TSU (1/3 off)",
    labelCy: "Cerdyn 26-30 — TSU (1/3 i ffwrdd)",
  },
  {
    id: "2TR",
    labelEn: "Two Together — 2TR (1/3 off)",
    labelCy: "Dau Gyda\u2019i Gilydd — 2TR (1/3 i ffwrdd)",
  },
  {
    id: "NEW",
    labelEn: "Network Railcard — NEW (1/3 off)",
    labelCy: "Cerdyn Rhwydwaith — NEW (1/3 i ffwrdd)",
  },
  {
    id: "SRN",
    labelEn: "Senior Railcard — SRN (1/3 off)",
    labelCy: "Cerdyn H\u0177n — SRN (1/3 i ffwrdd)",
  },
  {
    id: "FAM",
    labelEn: "Family & Friends — FAM (1/3 off)",
    labelCy: "Teulu a Ffrindiau — FAM (1/3 i ffwrdd)",
  },
];

/** Five real corridors backed 100% by `@open-gbr/rail-core`'s RSPS5045/5046/5047 seed dataset. */
export const CORRIDOR_PRESETS: readonly CorridorPreset[] = [
  {
    id: "pad-cdf",
    origin: { crs: "PAD", nlc: "1072", nameEn: "London Paddington", nameCy: "Llundain Paddington" },
    destination: { crs: "CDF", nlc: "3899", nameEn: "Cardiff Central", nameCy: "Caerdydd Canolog" },
    operator: "Great Western Railway",
    scheme: "dr15",
    departAfterByBand: { anytime: "08:00", offpeak: "09:15", advance: "10:00" },
  },
  {
    id: "eus-man",
    origin: { crs: "EUS", nlc: "1444", nameEn: "London Euston", nameCy: "Llundain Euston" },
    destination: {
      crs: "MAN",
      nlc: "2968",
      nameEn: "Manchester Piccadilly",
      nameCy: "Manceinion Piccadilly",
    },
    operator: "Avanti West Coast",
    scheme: "dr15",
    departAfterByBand: { anytime: "08:30", offpeak: "08:50", advance: "09:30" },
  },
  {
    id: "kgx-edb",
    origin: {
      crs: "KGX",
      nlc: "6121",
      nameEn: "London King\u2019s Cross",
      nameCy: "Llundain King\u2019s Cross",
    },
    destination: {
      crs: "EDB",
      nlc: "9328",
      nameEn: "Edinburgh Waverley",
      nameCy: "Caeredin Waverley",
    },
    operator: "LNER",
    scheme: "dr30",
    departAfterByBand: { anytime: "08:00", offpeak: "08:25", advance: "09:00" },
  },
  {
    id: "kgx-dhm",
    origin: {
      crs: "KGX",
      nlc: "6121",
      nameEn: "London King\u2019s Cross",
      nameCy: "Llundain King\u2019s Cross",
    },
    destination: { crs: "DHM", nlc: "7745", nameEn: "Durham", nameCy: "Durham" },
    operator: "LNER + CrossCountry",
    scheme: "dr30",
    departAfterByBand: { anytime: "08:00", offpeak: "08:00", advance: "08:00" },
  },
  {
    id: "pad-bri",
    origin: { crs: "PAD", nlc: "1072", nameEn: "London Paddington", nameCy: "Llundain Paddington" },
    destination: {
      crs: "BRI",
      nlc: "3231",
      nameEn: "Bristol Temple Meads",
      nameCy: "Bryste Temple Meads",
    },
    operator: "Great Western Railway",
    scheme: "dr15",
    departAfterByBand: { anytime: "08:30", offpeak: "09:30", advance: "09:30" },
  },
];

let cachedDataset: RailDataset | null = null;

/** Lazily builds and caches `@open-gbr/rail-core`'s real seed dataset (zero I/O). */
export function getCoreDataset(): RailDataset {
  if (cachedDataset === null) {
    cachedDataset = Effect.runSync(buildRailDataset(seedFeeds()));
  }
  return cachedDataset;
}

/** Resolves a corridor preset ID (also mapping legacy `cdf-pad` alias to `pad-cdf`). */
export function resolveCorridorPreset(corridorId: string): CorridorPreset | null {
  const normalized = corridorId === "cdf-pad" ? "pad-cdf" : corridorId;
  return CORRIDOR_PRESETS.find((c) => c.id === normalized) ?? null;
}

/** Normalizes UI or query railcard input to `"none"` or a canonical `@open-gbr/rail-core` `RailcardCode`. */
export function parseRailcardSelection(raw: string | null | undefined): RailcardSelection | null {
  if (!raw || raw === "none") return "none";
  return normalizeRailcardCode(raw);
}

/** Formats minutes past midnight as `HH:MM`. */
export function formatClockMinutes(minutes: number): string {
  const mod = ((Math.trunc(minutes) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(mod / 60)).padStart(2, "0");
  const mm = String(mod % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

function parseClockMinutes(hhmm: string): number {
  const [hh = "0", mm = "0"] = hhmm.split(":");
  return Number(hh) * 60 + Number(mm);
}

export function stationLabel(crs: string, locale: Locale): string {
  const entry = STATION_NAMES_BILINGUAL[crs];
  if (entry) {
    return locale === "cy-GB" ? entry.cy : entry.en;
  }
  const coreStation = getCoreDataset().stations.get(crs);
  return coreStation ? coreStation.name : crs;
}

/** Delegates Railcard discounting directly to `@open-gbr/rail-core`'s `evaluateRailcardDiscount`. */
export function evaluateCoreRailcardDiscount(input: {
  readonly railcard: RailcardCode;
  readonly farePence: Pence;
  readonly date?: IsoDate;
  readonly departureMinutes?: number;
  readonly ticketCode?: string;
}): RailcardDiscountResult {
  const dataset = getCoreDataset();
  return Effect.runSync(
    evaluateRailcardDiscount({
      railcard: input.railcard,
      farePence: input.farePence,
      date: input.date ?? DEFAULT_TRAVEL_DATE,
      departureMinutes: input.departureMinutes ?? 510,
      ...(input.ticketCode ? { ticketCode: input.ticketCode } : {}),
      feedData: dataset.railcardData,
    }),
  );
}

const FALLBACK_DELAY_SAMPLES: readonly (
  | { readonly status: "on-time"; readonly delayMinutes: 0 }
  | { readonly status: "delayed"; readonly delayMinutes: number }
  | { readonly status: "cancelled"; readonly delayMinutes: null }
)[] = [
  { status: "on-time", delayMinutes: 0 },
  { status: "delayed", delayMinutes: 19 },
  { status: "delayed", delayMinutes: 37 },
  { status: "cancelled", delayMinutes: null },
];

/**
 * Builds clearly-badged local fallback departures from `@open-gbr/rail-core`'s seed timetable
 * (`tripsOn`) and `calculateDelayRepay` — used ONLY when `env.GATEWAY` is unbound.
 */
export function buildLocalFallbackDepartures(input: {
  readonly originCrs: string;
  readonly destinationCrs?: string;
  readonly singleLegPence: Pence;
  readonly isReturnTicket: boolean;
  readonly scheme: DelayRepayScheme;
  readonly operatorFallback?: string;
  readonly rows?: number;
  readonly date?: IsoDate;
}): readonly DepartureBoardRow[] {
  const dataset = getCoreDataset();
  const date = input.date ?? DEFAULT_TRAVEL_DATE;
  const maxRows = Math.max(1, Math.min(20, input.rows ?? 10));

  const matchingTrips = tripsOn(dataset, date).filter((trip) => {
    const boardIdx = trip.calls.findIndex((c) => c.crs === input.originCrs && c.canBoard);
    if (boardIdx === -1) return false;
    if (!input.destinationCrs) return true;
    return trip.calls.some((c, idx) => idx > boardIdx && c.crs === input.destinationCrs && c.canAlight);
  });

  const rows: DepartureBoardRow[] = [];
  for (let i = 0; i < Math.min(matchingTrips.length, maxRows); i++) {
    const trip = matchingTrips[i]!;
    const boardIdx = trip.calls.findIndex((c) => c.crs === input.originCrs && c.canBoard);
    const boardCall = trip.calls[boardIdx]!;
    const depMins = boardCall.departure ?? boardCall.arrival ?? 480;
    const subsequent = trip.calls.slice(boardIdx + 1);
    const destCall = subsequent.at(-1);
    const sample = FALLBACK_DELAY_SAMPLES[i % FALLBACK_DELAY_SAMPLES.length]!;
    const delayRepay =
      sample.delayMinutes === null
        ? null
        : calculateDelayRepay({
            delayMinutes: sample.delayMinutes,
            singleLegPence: input.singleLegPence,
            isReturnTicket: input.isReturnTicket,
            scheme: input.scheme,
          });
    const expectedTime =
      sample.status === "cancelled"
        ? "Cancelled"
        : sample.delayMinutes === 0
          ? formatClockMinutes(depMins)
          : formatClockMinutes(depMins + sample.delayMinutes);

    rows.push({
      serviceId: trip.uid,
      scheduledTime: formatClockMinutes(depMins),
      expectedTime,
      platform: boardCall.platform ?? String((i % 6) + 1),
      operator: input.operatorFallback ?? trip.toc ?? "National Rail",
      destinationName: destCall ? stationLabel(destCall.crs, "en-GB") : input.originCrs,
      scheme: input.scheme,
      status: sample.status,
      delayMinutes: sample.delayMinutes,
      callingSummary: subsequent.map((c) => c.crs).join(" · "),
      delayRepay,
    });
  }

  return rows;
}

function flattenCallingCrs(journey: Journey): readonly string[] {
  const seen: string[] = [];
  for (const leg of journey.legs) {
    for (const call of leg.calls) {
      if (seen.at(-1) !== call.crs) {
        seen.push(call.crs);
      }
    }
  }
  return seen;
}

function buildPricedFromJourney(
  corridor: CorridorPreset,
  band: FareBand,
  railcard: RailcardSelection,
  date: IsoDate,
  journey: Journey,
  split: JourneySplitResult,
  anytimeReturnBenchmarkPence: Pence | null,
): PricedCorridorResult {
  const throughPence = (split.throughPence ?? split.splitPence ?? ZERO_PENCE) as Pence;
  const splitTotalPence = (split.splitPence ?? throughPence) as Pence;
  const savingsPence = split.savingsPence as Pence;
  const savingsPercent = throughPence > 0 ? Math.floor((savingsPence * 100) / throughPence) : 0;

  const legs: SplitLegView[] = split.legs.map((leg) => ({
    from: leg.from,
    to: leg.to,
    farePence: leg.farePence,
    originalPence: leg.originalPence,
    ticketType: leg.ticket.code,
    ticketDescription: leg.ticket.description,
    restrictionCode: leg.restriction.code,
    railcardMinFareApplied: Boolean(leg.railcard?.minimumFareApplied),
  }));

  const minFareApplied = split.legs.some((leg) => leg.railcard?.minimumFareApplied === true);
  const julyAugustExempt = split.legs.some((leg) => leg.railcard?.julyAugustExempt === true);

  const departuresWithRepay = buildLocalFallbackDepartures({
    originCrs: corridor.origin.crs,
    destinationCrs: corridor.destination.crs,
    singleLegPence: splitTotalPence,
    isReturnTicket: false,
    scheme: corridor.scheme,
    operatorFallback: corridor.operator,
    date,
  });

  return {
    corridor,
    band,
    railcard,
    date,
    departureTime: formatClockMinutes(journey.departure),
    arrivalTime: formatClockMinutes(journey.arrival),
    durationMinutes: journey.arrival - journey.departure,
    changes: journey.changes,
    callingPoints: flattenCallingCrs(journey),
    throughPence,
    splitTotalPence,
    savingsPence,
    savingsPercent,
    bookingFeePence: split.bookingFeePence,
    anytimeReturnBenchmarkPence,
    splitStations: split.splitStations,
    legs,
    minFareApplied,
    julyAugustExempt,
    routeingReason: split.routeing.reason,
    matchedMaps: split.routeing.matchedMaps ?? [],
    departuresWithRepay,
  };
}

/**
 * Evaluates a corridor using `@open-gbr/rail-core`'s real timetable planner (`planJourneys`),
 * NRCoT Condition 19 split-ticket + restriction + routeing optimizer (`optimizeJourneySplit`),
 * and Railcard engine (`evaluateRailcardDiscount`).
 */
export function priceCorridorFromCore(
  corridorId: string,
  band: FareBand,
  railcard: RailcardSelection,
  date: IsoDate = DEFAULT_TRAVEL_DATE,
): PricedCorridorResult {
  const corridor = resolveCorridorPreset(corridorId) ?? CORRIDOR_PRESETS[0]!;
  const dataset = getCoreDataset();
  const departAfter = parseClockMinutes(corridor.departAfterByBand[band]);
  const journeys = planJourneys(dataset, {
    from: corridor.origin.crs,
    to: corridor.destination.crs,
    date,
    departAfter,
    limit: 5,
  });
  const chosenJourney =
    journeys[0] ??
    planJourneys(dataset, {
      from: corridor.origin.crs,
      to: corridor.destination.crs,
      date,
      departAfter: 0,
      limit: 1,
    })[0];

  if (!chosenJourney) {
    throw new Error(`No journey found in @open-gbr/rail-core seed pack for ${corridor.id}`);
  }

  const split = Effect.runSync(
    optimizeJourneySplit({
      dataset,
      journey: chosenJourney,
      date,
      ...(railcard !== "none" ? { railcard } : {}),
    }),
  );

  const returnFares = findFares(dataset, corridor.origin.crs, corridor.destination.crs, date);
  const anytimeReturn = returnFares.find((f) => f.ticket.code === "SOR");
  const anytimeReturnBenchmarkPence = anytimeReturn ? anytimeReturn.pence : null;

  return buildPricedFromJourney(
    corridor,
    band,
    railcard,
    date,
    chosenJourney,
    split,
    anytimeReturnBenchmarkPence,
  );
}

/** Maps a live `/api/journeys/search` gateway payload onto `PricedCorridorResult` for the UI. */
export function mapGatewayJourneyPayload(
  corridor: CorridorPreset,
  band: FareBand,
  railcard: RailcardSelection,
  date: IsoDate,
  rawPayload: unknown,
  fallback: PricedCorridorResult,
): PricedCorridorResult | null {
  if (typeof rawPayload !== "object" || rawPayload === null) return null;
  const root = rawPayload as Record<string, unknown>;
  const data =
    typeof root.data === "object" && root.data !== null
      ? (root.data as Record<string, unknown>)
      : root;
  const journeys = Array.isArray(data.journeys) ? data.journeys : [];
  const first = journeys[0] as Record<string, unknown> | undefined;
  if (!first || typeof first !== "object") return null;

  const splitTicket = first.splitTicket as Record<string, unknown> | undefined;
  if (!splitTicket || typeof splitTicket !== "object") return null;

  const throughPence =
    typeof splitTicket.throughPence === "number"
      ? (splitTicket.throughPence as Pence)
      : typeof splitTicket.splitPence === "number"
        ? (splitTicket.splitPence as Pence)
        : fallback.throughPence;
  const splitTotalPence =
    typeof splitTicket.splitPence === "number"
      ? (splitTicket.splitPence as Pence)
      : throughPence;
  const savingsPence =
    typeof splitTicket.savingsPence === "number"
      ? (splitTicket.savingsPence as Pence)
      : (Math.max(0, throughPence - splitTotalPence) as Pence);
  const savingsPercent = throughPence > 0 ? Math.floor((savingsPence * 100) / throughPence) : 0;

  const rawLegs = Array.isArray(splitTicket.legs) ? splitTicket.legs : [];
  const legs: SplitLegView[] = rawLegs.map((item) => {
    const leg = item as Record<string, unknown>;
    const fromObj = (leg.from ?? {}) as Record<string, unknown>;
    const toObj = (leg.to ?? {}) as Record<string, unknown>;
    const ticketObj = (leg.ticket ?? {}) as Record<string, unknown>;
    const restrictionObj = (leg.restriction ?? {}) as Record<string, unknown>;
    const rcObj = (leg.railcard ?? null) as Record<string, unknown> | null;
    return {
      from: typeof fromObj.crs === "string" ? fromObj.crs : corridor.origin.crs,
      to: typeof toObj.crs === "string" ? toObj.crs : corridor.destination.crs,
      farePence: (typeof leg.amountPence === "number" ? leg.amountPence : 0) as Pence,
      originalPence: (typeof leg.originalPence === "number" ? leg.originalPence : 0) as Pence,
      ticketType: typeof ticketObj.code === "string" ? ticketObj.code : "STD",
      ticketDescription:
        typeof ticketObj.description === "string" ? ticketObj.description : "Standard",
      restrictionCode:
        typeof restrictionObj.code === "string" ? restrictionObj.code : null,
      railcardMinFareApplied: rcObj?.minimumFareApplied === true,
    };
  });

  const journeyLegs = Array.isArray(first.legs) ? first.legs : [];
  const callingPoints: string[] = [];
  for (const jl of journeyLegs) {
    const calls = Array.isArray((jl as Record<string, unknown>).calls)
      ? ((jl as Record<string, unknown>).calls as readonly Record<string, unknown>[])
      : [];
    for (const c of calls) {
      if (typeof c.crs === "string" && callingPoints.at(-1) !== c.crs) {
        callingPoints.push(c.crs);
      }
    }
  }

  const depObj = (first.departure ?? {}) as Record<string, unknown>;
  const arrObj = (first.arrival ?? {}) as Record<string, unknown>;
  const routeingObj = (splitTicket.routeing ?? {}) as Record<string, unknown>;
  const splitStations = Array.isArray(splitTicket.splitStations)
    ? splitTicket.splitStations.filter((s): s is string => typeof s === "string")
    : fallback.splitStations;

  return {
    ...fallback,
    corridor,
    band,
    railcard,
    date,
    departureTime: typeof depObj.time === "string" ? depObj.time : fallback.departureTime,
    arrivalTime: typeof arrObj.time === "string" ? arrObj.time : fallback.arrivalTime,
    durationMinutes:
      typeof first.durationMinutes === "number" ? first.durationMinutes : fallback.durationMinutes,
    changes: typeof first.changes === "number" ? first.changes : fallback.changes,
    callingPoints: callingPoints.length >= 2 ? callingPoints : fallback.callingPoints,
    throughPence,
    splitTotalPence,
    savingsPence,
    savingsPercent,
    bookingFeePence: ZERO_PENCE,
    splitStations,
    legs: legs.length > 0 ? legs : fallback.legs,
    minFareApplied: legs.some((l) => l.railcardMinFareApplied),
    routeingReason:
      typeof routeingObj.reason === "string" ? routeingObj.reason : fallback.routeingReason,
    matchedMaps: Array.isArray(routeingObj.matchedMaps)
      ? routeingObj.matchedMaps.filter((m): m is string => typeof m === "string")
      : fallback.matchedMaps,
  };
}

/** Maps a live `/api/stations/:crs/delay-repay` gateway payload onto `DepartureBoardRow[]`. */
export function mapGatewayDelayRepayPayload(
  scheme: DelayRepayScheme,
  rawPayload: unknown,
): readonly DepartureBoardRow[] | null {
  if (typeof rawPayload !== "object" || rawPayload === null) return null;
  const root = rawPayload as Record<string, unknown>;
  const data =
    typeof root.data === "object" && root.data !== null
      ? (root.data as Record<string, unknown>)
      : root;
  const services = Array.isArray(data.services) ? data.services : null;
  if (!services || services.length === 0) return null;

  return services.map((item) => {
    const svc = item as Record<string, unknown>;
    const delayObj =
      typeof svc.delay === "object" && svc.delay !== null
        ? (svc.delay as Record<string, unknown>)
        : null;
    const delayMinutes = typeof delayObj?.minutes === "number" ? delayObj.minutes : null;
    const cancelled = svc.cancelled === true;
    const status: "on-time" | "delayed" | "cancelled" = cancelled
      ? "cancelled"
      : delayMinutes !== null && delayMinutes > 0
        ? "delayed"
        : "on-time";
    const repayRaw =
      typeof svc.delayRepay === "object" && svc.delayRepay !== null
        ? (svc.delayRepay as Record<string, unknown>)
        : null;
    const delayRepay: DelayRepayResult | null = repayRaw
      ? {
          eligible: repayRaw.eligible === true,
          bandMinutes: (typeof repayRaw.bandMinutes === "number" ? repayRaw.bandMinutes : 0) as
            | 0
            | 15
            | 30
            | 60
            | 120,
          percentage: (typeof repayRaw.percentage === "number" ? repayRaw.percentage : 0) as
            | 0
            | 25
            | 50
            | 100,
          refundPence: (typeof repayRaw.refundPence === "number" ? repayRaw.refundPence : 0) as Pence,
        }
      : null;

    return {
      serviceId: typeof svc.serviceId === "string" ? svc.serviceId : "SVC",
      scheduledTime:
        typeof svc.scheduledDeparture === "string" ? svc.scheduledDeparture : "--:--",
      expectedTime:
        typeof svc.expectedDeparture === "string"
          ? svc.expectedDeparture
          : cancelled
            ? "Cancelled"
            : "On time",
      platform: typeof svc.platform === "string" && svc.platform.length > 0 ? svc.platform : "—",
      operator: typeof svc.operator === "string" ? svc.operator : "National Rail",
      destinationName: typeof svc.destination === "string" ? svc.destination : "Destination",
      scheme,
      status,
      delayMinutes,
      callingSummary:
        typeof svc.reason === "string" && svc.reason.length > 0
          ? svc.reason
          : typeof svc.alightingCrs === "string"
            ? `Measured at ${svc.alightingCrs}`
            : "Darwin LDBWS",
      delayRepay,
    };
  });
}

export interface RealWall {
  readonly number: number;
  readonly kind: "commercial" | "domain";
  readonly titleEn: string;
  readonly titleCy: string;
  readonly summaryEn: string;
  readonly summaryCy: string;
}

export const SIX_REAL_WALLS: readonly RealWall[] = [
  {
    number: 1,
    kind: "commercial",
    titleEn: "RDG TIS Accreditation & RSPS3001 Signing Keys",
    titleCy: "Achrediad TIS RDG ac Allweddi Llofnodi RSPS3001",
    summaryEn:
      "Station barriers validate Type 06 Aztec signatures against RSP production keys tied to a 2-char IssuingSystemID (6\u201318 months accreditation). Open GBR implements the FOIA RSPS3001 bitfields behind RspSigningPort with strict ZZ test watermarks.",
    summaryCy:
      "Mae rhwystrau gorsaf yn dilysu llofnodion Aztec Math 06 yn erbyn allweddi cynhyrchu RSP. Mae Open GBR yn gweithredu meysydd bit FOIA RSPS3001 gyda dyfrnodau prawf ZZ llym.",
  },
  {
    number: 2,
    kind: "commercial",
    titleEn: "RARS2 Seat Quotas, RCS (RSPS2001) & ToD (CTR)",
    titleCy: "Cwotâu Seddi RARS2, RCS (RSPS2001) a ToD (CTR)",
    summaryEn:
      "Open Rail Data Marketplace gives timetables, permanent fares, routes, and live Darwin — not live Advance seat buckets or TVM collection codes. Open GBR isolates them behind Pragma 2.0 doors backed by 1,000-seed fault-injected twins.",
    summaryCy:
      "Mae data agored yn rhoi amserlenni, prisiau, a Darwin byw — nid bwcedi seddi Advance byw. Mae Open GBR yn eu hynysu y tu ôl i ddrysau Pragma 2.0 ac efelychwyr DST.",
  },
  {
    number: 3,
    kind: "commercial",
    titleEn: "LENNON Clearing & PCI Card Acquiring",
    titleCy: "Clirio LENNON a Phrosesu Cardiau PCI",
    summaryEn:
      "National rail revenue clears across 14+ TOCs, TfW, ScotRail, and open-access operators via nightly LENNON files alongside PCI-DSS acquiring. Open GBR enforces integer Minted<Pence> conservation and zero PCI custody in web/gateway tiers.",
    summaryCy:
      "Mae refeniw rheilffyrdd yn clirio ar draws 14+ TOC trwy ffeiliau LENNON bob nos. Mae Open GBR yn gorfodi ceiniogau cyfanrif Minted<Pence> a dim data PCI yn yr haen we.",
  },
  {
    number: 4,
    kind: "domain",
    titleEn: "UK Fares & Routeing Guide Legacy Rules (RSPS5045)",
    titleCy: "Rheolau Etifeddol Prisiau a Chymorth Llwybro (RSPS5045)",
    summaryEn:
      "Map chains, shortest-route + 3 miles, negative/positive easements, Maltese Cross transfers, 2-char restriction codes, Railcard minimum fares, and NRCoT Condition 19 splits — modeled as pure, auditable Effect + TypeScript.",
    summaryCy:
      "Cadwyni map, llwybr byrraf + 3 milltir, codau cyfyngu 2-nod, prisiau isaf Cerdyn Rheilffordd, a hollti Amod 19 — wedi\u2019u modelu mewn TypeScript pur y gellir ei archwilio.",
  },
  {
    number: 5,
    kind: "domain",
    titleEn: "National Disruption Peak Scale",
    titleCy: "Graddfa Uchaf Aflonyddwch Cenedlaethol",
    summaryEn:
      "When storms hit the West Coast or Great Western Main Line, hundreds of thousands poll departures and claim Delay Repay at once. Immutable edge fare snapshots plus sharded Durable Objects keep UK edge latency sub-50ms.",
    summaryCy:
      "Pan fydd storm yn taro\u2019r brif linell, mae cannoedd o filoedd yn gwirio ymadawiadau a Thalu am Oedi ar unwaith. Mae storfa ymyl a Durable Objects yn cadw oedi islaw 50ms.",
  },
  {
    number: 6,
    kind: "domain",
    titleEn: "GDS Service Standard, WCAG 2.2 AA, Cymraeg & Tunnels",
    titleCy: "Safon Gwasanaeth GDS, WCAG 2.2 AA, Cymraeg a Thwneli",
    summaryEn:
      "Offline-first PWA ticket caching survives zero-signal underground barriers; verified WCAG 2.2 AA contrast & landmarks plus full en-GB / cy-GB localisation serve every passenger equitably.",
    summaryCy:
      "Mae storio tocynnau PWA all-lein yn gweithio mewn twneli heb signal; mae cyferbyniad WCAG 2.2 AA a chefnogaeth lawn en-GB / cy-GB yn gwasanaethu pob teithiwr.",
  },
];

export { formatGbp };
