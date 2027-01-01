/**
 * Great Britain National Rail station directory types and OGL v3.0 data attribution.
 * Pure zero-I/O TypeScript — safe across Cloudflare Workers, Bun, and browsers.
 */

import type { StationGroupId } from "./groups.ts";

/** Official DfT NPTG Great Britain region codes. */
export type GbRegionCode =
  | "L"
  | "SE"
  | "SW"
  | "EA"
  | "EM"
  | "WM"
  | "Y"
  | "NW"
  | "NE"
  | "W"
  | "S";

/** Human-readable Great Britain region names keyed by official DfT NPTG `GbRegionCode`. */
export const GB_REGION_NAMES: Readonly<Record<GbRegionCode, string>> = {
  L: "London",
  SE: "South East",
  SW: "South West",
  EA: "East of England",
  EM: "East Midlands",
  WM: "West Midlands",
  Y: "Yorkshire & Humber",
  NW: "North West",
  NE: "North East",
  W: "Wales",
  S: "Scotland",
};

/** One active Great Britain National Rail station entry in the bundled OGL v3.0 directory. */
export interface GbStation {
  readonly crs: string;
  readonly name: string;
  readonly tiploc: string;
  readonly lat: number;
  readonly lon: number;
  readonly region: GbRegionCode;
  readonly regionName: string;
  readonly tocCodes: readonly string[];
  readonly isHub: boolean;
  readonly londonGroup?: boolean;
  readonly aliases: readonly string[];
  readonly changeMinutes: number;
}

/** A city in a list of stations. `crs` holds its group id, which a search takes wherever it takes a station code. */
export interface GbStationGroupEntry {
  readonly kind: "group";
  readonly crs: StationGroupId;
  readonly name: string;
  readonly nameCy: string;
  /** The stations it stands for, by name. */
  readonly description: string;
  readonly memberCrs: readonly string[];
  readonly aliases: readonly string[];
  /** The longest of its stations' own. */
  readonly changeMinutes: number;
}

export type GbStationMatch = GbStation | GbStationGroupEntry;

/** Open Government Licence v3.0 attribution for the bundled DfT NaPTAN & NPTG directory. */
export const GB_STATION_DATA_ATTRIBUTION =
  "Contains public sector information (DfT NaPTAN & NPTG) licensed under the Open Government Licence v3.0." as const;
