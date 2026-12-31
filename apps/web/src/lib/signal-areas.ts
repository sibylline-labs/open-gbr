/** Names the signalling areas, which the feed knows only by two characters, after the main line stations in them. */
import { MAIN_LINES, type LiveTrain, type MainLineStop } from "@open-gbr/live-rail";
import { getGbStation, getGbStations } from "@open-gbr/rail-core";
import type { Locale } from "./i18n.ts";
import { stationName } from "./stations.ts";

const stops: ReadonlyMap<string, MainLineStop> = new Map(
  MAIN_LINES.flatMap(({ branches }) => branches.flatMap((branch: readonly MainLineStop[]) => branch.map((stop) => [stop.crs, stop] as const))),
);

/** Every main line station, once. */
export const MAIN_LINE_STOPS: readonly MainLineStop[] = [...stops.values()];

export const areaOf = (crs: string): string | null => stops.get(crs)?.area ?? null;

/** Localized station names for a sequence of stops, deduplicated in the order given. */
export function areaLabel(areaStops: readonly MainLineStop[], locale: Locale): string {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const { crs } of areaStops) {
    if (seen.has(crs)) continue;
    seen.add(crs);
    names.push(stationName(crs, locale));
  }
  return names.join(", ");
}

/** The stations of an area in order from London, or `null` when it is on no main line. */
export function areaName(area: string, locale: Locale): string | null {
  const names = MAIN_LINE_STOPS.filter((stop) => stop.area === area).map(({ crs }) => stationName(crs, locale));
  return names.length > 0 ? names.join(", ") : null;
}

let codes: ReadonlyMap<string, string> | null = null;
let tiplocCrs = (): ReadonlyMap<string, string> => (codes ??= new Map([...getGbStations(), ...MAIN_LINE_STOPS].map((station) => [station.tiploc, station.crs])));

/** The name of a place on the track, or its code when no station has it. */
export function placeName(tiploc: string, locale: Locale): string {
  const crs = tiplocCrs().get(tiploc);
  return crs === undefined ? tiploc : stationName(crs, locale);
}

/** Lowercase search terms for a main line stop across localized name, GB directory aliases, CRS, TIPLOC and area code. */
export function stopSearchText(stop: MainLineStop, locale: Locale): string {
  const station = getGbStation(stop.crs);
  return [
    stationName(stop.crs, locale),
    stop.name,
    stop.crs,
    stop.tiploc,
    stop.area,
    station?.name ?? "",
    ...(station?.aliases ?? []),
  ]
    .join(" ")
    .toLowerCase();
}

export interface AreaPlace {
  readonly label: string;
  readonly search: string;
}

/**
 * Indexes live station places (from active train segment endpoints) by signalling area code
 * so searching by station name also finds non-main-line areas that currently have a train there.
 */
export function livePlacesByArea(trains: readonly LiveTrain[], locale: Locale): ReadonlyMap<string, readonly AreaPlace[]> {
  const map = new Map<string, Map<string, AreaPlace>>();
  const byTiploc = tiplocCrs();

  for (const train of trains) {
    const areas = new Set(train.berths.map((berth) => berth.area));
    const endpoints = [train.segment?.from, train.segment?.to].filter((point) => point != null);
    if (areas.size === 0 || endpoints.length === 0) continue;

    for (const point of endpoints) {
      const crs = point.crs ?? byTiploc.get(point.tiploc) ?? null;
      const station = crs === null ? undefined : getGbStation(crs);
      const label = crs !== null ? stationName(crs, locale) : (point.name ?? point.tiploc);
      const key = crs ?? point.tiploc;
      const search = [label, point.name ?? "", point.crs ?? "", point.tiploc, station?.name ?? "", ...(station?.aliases ?? [])]
        .join(" ")
        .toLowerCase();

      for (const area of areas) {
        let places = map.get(area);
        if (!places) {
          places = new Map();
          map.set(area, places);
        }
        if (!places.has(key)) places.set(key, { label, search });
      }
    }
  }

  return new Map([...map.entries()].map(([area, places]) => [area, [...places.values()]]));
}
