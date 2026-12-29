/** RSPS5047 (P-02-04) National Routeing Guide feed: comma-separated records. */
import { fn as heraFn } from "@sibylline-labs/hera/core";
import {
  parseDdmmyyyy,
  parseFeed,
  parseHhmm,
  refuse,
  type FeedLine,
  type IsoDate,
} from "./fixed-width.ts";

/** A CRS code or a routeing guide station group such as `G02`. */
const NODE = /^[A-Z0-9]{3}$/;
const MAP = /^[A-Z0-9]{2}$/;

function fields(line: FeedLine): readonly string[] {
  return line.raw.trimEnd().split(",");
}

function check(field: string, value: string | undefined, pattern: RegExp): string {
  return value !== undefined && pattern.test(value) ? value : refuse(field);
}

export interface RouteingStation {
  readonly crs: string;
  /** Empty when the station, or its group, is itself a routeing point. */
  readonly routeingPoints: readonly string[];
  readonly group: string | null;
}

/** `.RGS` */
export const parseRouteingStations = heraFn("RailCore.parseRouteingStations")(function* (
  text: string,
  file = "RGS",
) {
  const stations: RouteingStation[] = [];
  yield* parseFeed(file, text, (line) => {
    const row = fields(line);
    if (row.length !== 6) refuse("field count");
    stations.push({
      crs: check("station", row[0], NODE),
      routeingPoints: row.slice(1, 5).filter(Boolean).map((p) => check("routeing point", p, NODE)),
      group: row[5] ? check("station group", row[5], NODE) : null,
    });
  });
  return stations;
});

export interface MapLink {
  readonly from: string;
  readonly to: string;
  readonly map: string;
}

/** `.RGL`. Links are directional; the feed lists each direction. */
export const parseMapLinks = heraFn("RailCore.parseMapLinks")(function* (
  text: string,
  file = "RGL",
) {
  const links: MapLink[] = [];
  yield* parseFeed(file, text, (line) => {
    const row = fields(line);
    if (row.length !== 3) refuse("field count");
    links.push({
      from: check("start node", row[0], NODE),
      to: check("end node", row[1], NODE),
      map: check("map code", row[2], MAP),
    });
  });
  return links;
});

export interface PermittedRoute {
  readonly from: string;
  readonly to: string;
  /** Maps in travel order. The single map `LO` stands for "via London". */
  readonly maps: readonly string[];
}

/** `.RGR` */
export const parsePermittedRoutes = heraFn("RailCore.parsePermittedRoutes")(function* (
  text: string,
  file = "RGR",
) {
  const routes: PermittedRoute[] = [];
  yield* parseFeed(file, text, (line) => {
    const row = fields(line);
    if (row.length < 3) refuse("field count");
    routes.push({
      from: check("start routeing point", row[0], NODE),
      to: check("end routeing point", row[1], NODE),
      maps: row.slice(2).map((map) => check("map code", map, MAP)),
    });
  });
  return routes;
});

const EASEMENT_CATEGORY = {
  "1": "local",
  "2": "map",
  "3": "routeing-point",
  "4": "doubleback",
  "5": "fare-route",
  "6": "manual",
  "7": "circuitous-route",
} as const;

const LOCATION_ROLE = {
  "1": "applicable",
  "2": "origin",
  "3": "destination",
  "4": "via",
  "5": "exclude",
  "6": "doubleback",
} as const;

const DETAIL_KIND = { "1": "train", "2": "toc", "3": "route", "4": "ticket" } as const;

export interface EasementDetail {
  readonly kind: (typeof DETAIL_KIND)[keyof typeof DETAIL_KIND];
  readonly code: string;
}

export interface Easement {
  readonly ref: string;
  readonly from: IsoDate;
  readonly to: IsoDate;
  readonly textRef: string;
  /** A positive easement permits a journey the maps do not; a negative one forbids it. */
  readonly positive: boolean;
  readonly category: (typeof EASEMENT_CATEGORY)[keyof typeof EASEMENT_CATEGORY];
  /** Seven `Y`/`N` flags, Monday first. */
  readonly days: string;
  readonly window: { readonly fromMinutes: number; readonly toMinutes: number } | null;
  readonly locations: readonly {
    readonly crs: string;
    readonly role: (typeof LOCATION_ROLE)[keyof typeof LOCATION_ROLE];
  }[];
  readonly appliesTo: readonly EasementDetail[];
  readonly except: readonly EasementDetail[];
}

type Building = Omit<Easement, "locations" | "appliesTo" | "except"> & {
  readonly locations: Easement["locations"][number][];
  readonly appliesTo: EasementDetail[];
  readonly except: EasementDetail[];
};

function easementWindow(from: string | undefined, to: string | undefined): Easement["window"] {
  if (!from && !to) return null;
  return {
    fromMinutes: parseHhmm(from ?? "") ?? refuse("start time"),
    toMinutes: parseHhmm(to ?? "") ?? refuse("end time"),
  };
}

/** `.RGF`. Location, detail and exception rows may come before or after their easement. */
export const parseEasements = heraFn("RailCore.parseEasements")(function* (
  text: string,
  file = "RGF",
) {
  const easements = new Map<string, Building>();
  const attach: (() => void)[] = [];
  const owner = (ref: string) => easements.get(ref) ?? refuse("easement reference");

  yield* parseFeed(
    file,
    text,
    (line) => {
      const row = fields(line);
      const ref = check("easement reference", row[1], /^\d{6}$/);
      const detail = (field: string): EasementDetail => ({
        kind: DETAIL_KIND[check(field, row[2], /^[1-4]$/) as keyof typeof DETAIL_KIND],
        code: check("detail code", row[3], /^[A-Z0-9]{1,8}$/),
      });
      switch (row[0]) {
        case "E": {
          const category = check("category", row[7], /^[1-7]$/) as keyof typeof EASEMENT_CATEGORY;
          easements.set(ref, {
            ref,
            from: parseDdmmyyyy(row[2] ?? "") ?? refuse("start date"),
            to: parseDdmmyyyy(row[3] ?? "") ?? refuse("end date"),
            textRef: row[4] ?? "",
            positive: check("easement class", row[6], /^[12]$/) === "1",
            category: EASEMENT_CATEGORY[category],
            days: check("valid days", row[8], /^[YN]{7}$/),
            window: easementWindow(row[9], row[10]),
            locations: [],
            appliesTo: [],
            except: [],
          });
          return;
        }
        case "L": {
          const crs = check("location", row[2], NODE);
          const role = check("location modifier", row[3], /^[1-6]$/) as keyof typeof LOCATION_ROLE;
          attach.push(() => owner(ref).locations.push({ crs, role: LOCATION_ROLE[role] }));
          return;
        }
        case "D": {
          const entry = detail("detail type");
          attach.push(() => owner(ref).appliesTo.push(entry));
          return;
        }
        case "X": {
          const entry = detail("exception type");
          attach.push(() => owner(ref).except.push(entry));
          return;
        }
        default:
          refuse("record type");
      }
    },
    () => attach.forEach((run) => run()),
  );
  return [...easements.values()] satisfies readonly Easement[];
});
