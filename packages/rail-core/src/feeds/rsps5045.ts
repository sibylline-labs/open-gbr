/**
 * RSPS5045 (P-02-04) fares feed. Every amount is integer pence read from digits. Full refreshes
 * only: a changes-only record (`I`/`A`/`D`) is refused rather than read as a complete file.
 */
import { fn as heraFn } from "@sibylline-labs/hera/core";
import type { Pence } from "../money.ts";
import { parseFeed, refuse, type FeedLine, type IsoDate } from "./fixed-width.ts";

export interface Dated {
  readonly from: IsoDate;
  readonly to: IsoDate;
}

export function isCurrent(record: Dated, date: IsoDate): boolean {
  return record.from <= date && date <= record.to;
}

function requireFullRefresh(line: FeedLine): void {
  if (line.slice(1, 1) !== "R") refuse("update marker");
}

const CODE4 = /^[A-Z0-9]{4}$/;
const DAYS = /^[YN]{7}$/;

export interface Flow extends Dated {
  readonly origin: string;
  readonly destination: string;
  readonly routeCode: string;
  readonly statusCode: string;
  readonly reversible: boolean;
  readonly toc: string;
  readonly flowId: string;
  /**
   * RSPS5045 §4.1.2 `CROSS_LONDON_IND`: `0` not via London, `1` via London incl. Underground (`+`),
   * `2` via London excl. Underground, `3` via Thameslink.
   */
  readonly crossLondonIndicator?: "0" | "1" | "2" | "3";
}

export interface FlowFare {
  readonly flowId: string;
  readonly ticketCode: string;
  readonly pence: Pence;
  readonly restrictionCode: string | null;
}

/** `.FFL` */
export const parseFlows = heraFn("RailCore.parseFlows")(function* (text: string, file = "FFL") {
  const flows: Flow[] = [];
  const fares: FlowFare[] = [];
  yield* parseFeed(file, text, (line) => {
    requireFullRefresh(line);
    switch (line.slice(2, 2)) {
      case "F": {
        const crossLondonRaw = line.slice(40, 40);
        const crossLondonIndicator = /^[0123]$/.test(crossLondonRaw)
          ? (crossLondonRaw as "0" | "1" | "2" | "3")
          : "0";
        flows.push({
          origin: line.match("origin code", 3, 6, CODE4),
          destination: line.match("destination code", 7, 10, CODE4),
          routeCode: line.match("route code", 11, 15, /^\d{5}$/),
          statusCode: line.match("status code", 16, 18, /^\d{3}$/),
          reversible: line.match("direction", 20, 20, /^[SR]$/) === "R",
          to: line.date("end date", 21),
          from: line.date("start date", 29),
          toc: line.text(37, 39),
          flowId: line.match("flow id", 43, 49, /^\d{7}$/),
          crossLondonIndicator,
        });
        return;
      }
      case "T":
        fares.push({
          flowId: line.match("flow id", 3, 9, /^\d{7}$/),
          ticketCode: line.match("ticket code", 10, 12, /^[A-Z0-9]{3}$/),
          pence: line.pence("fare", 13, 20),
          restrictionCode: line.text(21, 22) || null,
        });
        return;
      default:
        refuse("record type");
    }
  });
  return { flows, fares };
});

/** RSPS5045 §4.3.2 / §4.4.3 sentinel for "no fare available for this passenger/railcard". */
export const NFO_UNAVAILABLE_FARE = "99999999";

export interface NonDerivableFareOverride extends Dated {
  readonly origin: string;
  readonly destination: string;
  readonly routeCode: string;
  /** 3-char railcard code, or `null` when the override applies without a railcard. */
  readonly railcardCode: string | null;
  readonly ticketCode: string;
  /** `'O'` for override (`.NFO`), `'N'` for legacy `.NDF`. */
  readonly recordType: "N" | "O";
  readonly quoteDate: IsoDate | null;
  readonly suppressed: boolean;
  /** Integer pence, or `null` when the feed specifies `99999999`. */
  readonly adultPence: Pence | null;
  /** Integer pence, or `null` when the feed specifies `99999999`. */
  readonly childPence: Pence | null;
  readonly restrictionCode: string | null;
  /**
   * RSPS5045 §4.4.3 `COMPOSITE_INDICATOR`: only `true` (`Y`) records should be used when
   * calculating fares; `false` (`N`) records duplicate `.FFL`.
   */
  readonly composite: boolean;
  readonly crossLondon: boolean;
  readonly privateSettlement: boolean;
}

function optionalNfoPence(line: FeedLine, field: string, from: number, to: number): Pence | null {
  const digits = line.slice(from, to);
  if (digits === NFO_UNAVAILABLE_FARE) return null;
  return line.pence(field, from, to);
}

/**
 * `.NFO` (Non-Derivable Fare Overrides, RSPS5045 §4.4.3; also accepts legacy `.NDF` `'N'` rows).
 * Full refreshes only (`R`).
 */
export const parseNonDerivableFareOverrides = heraFn("RailCore.parseNonDerivableFareOverrides")(
  function* (text: string, file = "NFO") {
    const overrides: NonDerivableFareOverride[] = [];
    yield* parseFeed(file, text, (line) => {
      requireFullRefresh(line);
      const quoteRaw = line.text(38, 45);
      overrides.push({
        origin: line.match("origin code", 2, 5, CODE4),
        destination: line.match("destination code", 6, 9, CODE4),
        routeCode: line.match("route code", 10, 14, /^\d{5}$/),
        railcardCode: line.text(15, 17) || null,
        ticketCode: line.match("ticket code", 18, 20, /^[A-Z0-9]{3}$/),
        recordType: line.match("ND record type", 21, 21, /^[ON]$/) as "N" | "O",
        to: line.date("end date", 22),
        from: line.date("start date", 30),
        quoteDate: quoteRaw ? line.date("quote date", 38) : null,
        suppressed: line.match("suppress marker", 46, 46, /^[YN ]$/) === "Y",
        adultPence: optionalNfoPence(line, "adult fare", 47, 54),
        childPence: optionalNfoPence(line, "child fare", 55, 62),
        restrictionCode: line.text(63, 64) || null,
        composite: line.match("composite indicator", 65, 65, /^[YN]$/) === "Y",
        crossLondon: line.match("cross London indicator", 66, 66, /^[YN ]$/) === "Y",
        privateSettlement: line.match("private settlement indicator", 67, 67, /^[YN ]$/) === "Y",
      });
    });
    return overrides;
  },
);

export interface ClusterMember extends Dated {
  readonly clusterId: string;
  readonly nlc: string;
}

/** `.FSC` */
export const parseClusters = heraFn("RailCore.parseClusters")(function* (
  text: string,
  file = "FSC",
) {
  const members: ClusterMember[] = [];
  yield* parseFeed(file, text, (line) => {
    requireFullRefresh(line);
    members.push({
      clusterId: line.match("cluster id", 2, 5, CODE4),
      nlc: line.match("cluster NLC", 6, 9, CODE4),
      to: line.date("end date", 10),
      from: line.date("start date", 18),
    });
  });
  return members;
});

export interface FareLocation extends Dated {
  readonly uic: string;
  readonly nlc: string;
  readonly description: string;
  readonly crs: string | null;
  readonly fareGroup: string | null;
}

export interface GroupMember {
  readonly groupUic: string;
  readonly to: IsoDate;
  readonly memberUic: string;
  readonly memberCrs: string | null;
}

/** `.LOC`. Associated-station, railcard-geography, group-name and synonym rows are not modelled. */
export const parseLocations = heraFn("RailCore.parseLocations")(function* (
  text: string,
  file = "LOC",
) {
  const locations: FareLocation[] = [];
  const groupMembers: GroupMember[] = [];
  yield* parseFeed(file, text, (line) => {
    requireFullRefresh(line);
    switch (line.slice(2, 2)) {
      case "L":
        locations.push({
          uic: line.required("UIC code", 3, 9),
          to: line.date("end date", 10),
          from: line.date("start date", 18),
          nlc: line.text(37, 40),
          description: line.text(41, 56),
          crs: line.text(57, 59) || null,
          fareGroup: line.text(70, 75) || null,
        });
        return;
      case "M":
        groupMembers.push({
          groupUic: line.required("group UIC code", 3, 9),
          to: line.date("end date", 10),
          memberUic: line.required("member UIC code", 18, 24),
          memberCrs: line.text(25, 27) || null,
        });
        return;
      case "A":
      case "G":
      case "R":
      case "S":
        return;
      default:
        refuse("record type");
    }
  });
  return { locations, groupMembers };
});

export interface TicketType extends Dated {
  readonly code: string;
  readonly description: string;
  readonly travelClass: "first" | "standard" | "undefined";
  readonly kind: "single" | "return" | "season";
}

const TRAVEL_CLASS = { "1": "first", "2": "standard", "9": "undefined" } as const;
const TICKET_KIND = { S: "single", R: "return", N: "season" } as const;

/** `.TTY` */
export const parseTicketTypes = heraFn("RailCore.parseTicketTypes")(function* (
  text: string,
  file = "TTY",
) {
  const tickets: TicketType[] = [];
  yield* parseFeed(file, text, (line) => {
    requireFullRefresh(line);
    const travelClass = line.match("ticket class", 44, 44, /^[129]$/) as keyof typeof TRAVEL_CLASS;
    const kind = line.match("ticket type", 45, 45, /^[SRN]$/) as keyof typeof TICKET_KIND;
    tickets.push({
      code: line.match("ticket code", 2, 4, /^[A-Z0-9]{3}$/),
      to: line.date("end date", 5),
      from: line.date("start date", 13),
      description: line.text(29, 43),
      travelClass: TRAVEL_CLASS[travelClass],
      kind: TICKET_KIND[kind],
    });
  });
  return tickets;
});

export interface FareRoute extends Dated {
  readonly code: string;
  readonly description: string;
}

/** `.RTE`. Include/exclude location rows (`L`) are not modelled. */
export const parseRoutes = heraFn("RailCore.parseRoutes")(function* (text: string, file = "RTE") {
  const routes: FareRoute[] = [];
  yield* parseFeed(file, text, (line) => {
    requireFullRefresh(line);
    const type = line.slice(2, 2);
    if (type === "L") return;
    if (type !== "R") refuse("record type");
    routes.push({
      code: line.match("route code", 3, 7, /^\d{5}$/),
      to: line.date("end date", 8),
      from: line.date("start date", 16),
      description: line.text(32, 47),
    });
  });
  return routes;
});

/** `C` rows apply in the current period and `F` rows in the future one; see `RestrictionPeriod`. */
export type PeriodMarker = "C" | "F";

export interface RestrictionPeriod extends Dated {
  readonly period: PeriodMarker;
}

export interface Restriction {
  readonly period: PeriodMarker;
  readonly code: string;
  readonly description: string;
  readonly outward: string;
  readonly return: string;
  readonly changesAllowed: boolean;
}

/** Days and `MMDD` dates a header or time restriction applies on. */
export interface RestrictionDateBand {
  readonly period: PeriodMarker;
  readonly code: string;
  readonly fromMmdd: string;
  readonly toMmdd: string;
  /** Seven `Y`/`N` flags, Monday first. */
  readonly days: string;
}

export interface TimeRestriction {
  readonly period: PeriodMarker;
  readonly code: string;
  readonly sequence: string;
  readonly direction: "outward" | "return";
  readonly fromMinutes: number;
  readonly toMinutes: number;
  readonly appliesTo: "arrival" | "departure" | "via";
  readonly crs: string | null;
  /** When set the ticket stays valid but the railcard minimum fare applies. */
  readonly minimumFareOnly: boolean;
}

export interface TimeRestrictionDateBand extends RestrictionDateBand {
  readonly sequence: string;
  readonly direction: "outward" | "return";
}

export interface RailcardRestriction {
  readonly period: PeriodMarker;
  readonly railcardCode: string;
  readonly ticketCode: string | null;
  readonly routeCode: string | null;
  readonly originCrs: string | null;
  readonly restrictionCode: string | null;
  readonly totalBan: boolean;
}

const APPLIES_TO = { A: "arrival", D: "departure", V: "via" } as const;
const OTHER_RESTRICTION_TYPE = /^(HL|HC|HA|T[A-Z]|S[A-Z]|EC|CA)$/;

function direction(line: FeedLine, at: number): "outward" | "return" {
  return line.match("direction", at, at, /^[OR]$/) === "O" ? "outward" : "return";
}

/** `.RST`. Rows outside the header, time and railcard types are counted in `ignored`. */
export const parseRestrictions = heraFn("RailCore.parseRestrictions")(function* (
  text: string,
  file = "RST",
) {
  const periods: RestrictionPeriod[] = [];
  const restrictions: Restriction[] = [];
  const dateBands: RestrictionDateBand[] = [];
  const times: TimeRestriction[] = [];
  const timeDateBands: TimeRestrictionDateBand[] = [];
  const railcards: RailcardRestriction[] = [];
  const ignored: Record<string, number> = {};

  yield* parseFeed(file, text, (line) => {
    requireFullRefresh(line);
    const type = line.slice(2, 3);
    const period = line.match("period marker", 4, 4, /^[CF]$/) as PeriodMarker;
    const code = () => line.match("restriction code", 5, 6, /^[A-Z0-9]{2}$/);
    switch (type) {
      case "RD":
        periods.push({ period, from: line.date("start date", 5), to: line.date("end date", 13) });
        return;
      case "RH":
        restrictions.push({
          period,
          code: code(),
          description: line.text(7, 36),
          outward: line.text(37, 86),
          return: line.text(87, 136),
          changesAllowed: line.match("change indicator", 139, 139, /^[YN]$/) === "Y",
        });
        return;
      case "HD":
        dateBands.push({
          period,
          code: code(),
          fromMmdd: line.match("date from", 7, 10, /^\d{4}$/),
          toMmdd: line.match("date to", 11, 14, /^\d{4}$/),
          days: line.match("days", 15, 21, DAYS),
        });
        return;
      case "TR": {
        const applies = line.match("arrive/depart/via", 20, 20, /^[ADV]$/) as keyof typeof APPLIES_TO;
        times.push({
          period,
          code: code(),
          sequence: line.match("sequence", 7, 10, /^\d{4}$/),
          direction: direction(line, 11),
          fromMinutes: line.minutes("time from", 12),
          toMinutes: line.minutes("time to", 16),
          appliesTo: APPLIES_TO[applies],
          crs: line.text(21, 23) || null,
          minimumFareOnly: line.match("minimum fare flag", 26, 26, /^[YN]$/) === "Y",
        });
        return;
      }
      case "TD":
        timeDateBands.push({
          period,
          code: code(),
          sequence: line.match("sequence", 7, 10, /^\d{4}$/),
          direction: direction(line, 11),
          fromMmdd: line.match("date from", 12, 15, /^\d{4}$/),
          toMmdd: line.match("date to", 16, 19, /^\d{4}$/),
          days: line.match("days", 20, 26, DAYS),
        });
        return;
      case "RR":
        railcards.push({
          period,
          railcardCode: line.required("railcard code", 5, 7),
          ticketCode: line.text(12, 14) || null,
          routeCode: line.text(15, 19) || null,
          originCrs: line.text(20, 22) || null,
          restrictionCode: line.text(23, 24) || null,
          totalBan: line.slice(25, 25) === "Y",
        });
        return;
      default:
        if (!OTHER_RESTRICTION_TYPE.test(type)) refuse("record type");
        ignored[type] = (ignored[type] ?? 0) + 1;
    }
  });
  return { periods, restrictions, dateBands, times, timeDateBands, railcards, ignored };
});

export interface Railcard extends Dated {
  /** Empty for the feed's "no railcard" row, which carries the undiscounted status codes. */
  readonly code: string;
  readonly holder: "adult" | "child";
  readonly description: string;
  readonly minPassengers: number;
  readonly maxPassengers: number;
  readonly pricePence: Pence;
  readonly adultStatus: string;
  readonly childStatus: string;
}

/** `.RLC`. This file carries no update marker. */
export const parseRailcards = heraFn("RailCore.parseRailcards")(function* (
  text: string,
  file = "RLC",
) {
  const railcards: Railcard[] = [];
  yield* parseFeed(file, text, (line) => {
    railcards.push({
      code: line.text(1, 3),
      to: line.date("end date", 4),
      from: line.date("start date", 12),
      holder: line.match("holder type", 28, 28, /^[AC]$/) === "A" ? "adult" : "child",
      description: line.text(29, 48),
      maxPassengers: line.integer("max passengers", 57, 59),
      minPassengers: line.integer("min passengers", 60, 62),
      pricePence: line.pence("price", 87, 94),
      adultStatus: line.text(119, 121),
      childStatus: line.text(122, 124),
    });
  });
  return railcards;
});

export interface RailcardMinimumFare extends Dated {
  readonly railcardCode: string;
  readonly ticketCode: string;
  readonly pence: Pence;
}

/** `.RCM`. This file carries no update marker. */
export const parseRailcardMinimumFares = heraFn("RailCore.parseRailcardMinimumFares")(function* (
  text: string,
  file = "RCM",
) {
  const minimums: RailcardMinimumFare[] = [];
  yield* parseFeed(file, text, (line) => {
    minimums.push({
      railcardCode: line.required("railcard code", 1, 3),
      ticketCode: line.required("ticket code", 4, 6),
      to: line.date("end date", 7),
      from: line.date("start date", 15),
      pence: line.pence("minimum fare", 23, 30),
    });
  });
  return minimums;
});

export interface StatusDiscount {
  readonly statusCode: string;
  readonly to: IsoDate;
  readonly category: number;
  /** How to apply it: `0` percentage, `F` flat, `M` capped, `H`/`L` floored, `X`/`N` none. */
  readonly indicator: "0" | "F" | "M" | "H" | "L" | "X" | "N";
  /** Tenths of a percent, so 334 is 33.4%. */
  readonly permille: number;
}

/** `.DIS` discount rows; the status (`S`) rows' flat and minimum amounts are not modelled. */
export const parseStatusDiscounts = heraFn("RailCore.parseStatusDiscounts")(function* (
  text: string,
  file = "DIS",
) {
  const discounts: StatusDiscount[] = [];
  yield* parseFeed(file, text, (line) => {
    const type = line.slice(1, 1);
    if (type === "S") return;
    if (type !== "D") refuse("record type");
    discounts.push({
      statusCode: line.match("status code", 2, 4, /^[A-Z0-9]{3}$/),
      to: line.date("end date", 5),
      category: line.integer("discount category", 13, 14),
      indicator: line.match("discount indicator", 15, 15, /^[0FMHLXN]$/) as StatusDiscount["indicator"],
      permille: line.integer("discount percentage", 16, 18),
    });
  });
  return discounts;
});
