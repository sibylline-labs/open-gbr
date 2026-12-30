/** Names the signalling areas, which the feed knows only by two characters, after the main line stations in them. */
import { MAIN_LINES, type MainLineStop } from "@open-gbr/live-rail";
import { getGbStations } from "@open-gbr/rail-core";
import type { Locale } from "./i18n.ts";
import { stationName } from "./stations.ts";

const stops: ReadonlyMap<string, MainLineStop> = new Map(
  MAIN_LINES.flatMap(({ branches }) => branches.flatMap((branch: readonly MainLineStop[]) => branch.map((stop) => [stop.crs, stop] as const))),
);

/** Every main line station, once. */
export const MAIN_LINE_STOPS: readonly MainLineStop[] = [...stops.values()];

export const areaOf = (crs: string): string | null => stops.get(crs)?.area ?? null;

/** The stations of an area in order from London, or `null` when it is on no main line. */
export function areaName(area: string, locale: Locale): string | null {
  const names = MAIN_LINE_STOPS.filter((stop) => stop.area === area).map(({ crs }) => stationName(crs, locale));
  return names.length > 0 ? names.join(", ") : null;
}

let codes: ReadonlyMap<string, string> | null = null;

/** The name of a place on the track, or its code when no station has it. */
export function placeName(tiploc: string, locale: Locale): string {
  codes ??= new Map([...getGbStations(), ...MAIN_LINE_STOPS].map((station) => [station.tiploc, station.crs]));
  const crs = codes.get(tiploc);
  return crs === undefined ? tiploc : stationName(crs, locale);
}
