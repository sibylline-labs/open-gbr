/**
 * Pure zero-I/O Great Britain National Rail station directory (~2,630 active CRS stations)
 * with `<5ms` prefix/CRS/hub/alias autocomplete. Lazy-initialised on first access
 * (zero work at module load; `NFR-FAILCLOSED-6`).
 */
import * as Effect from "effect/Effect";
import { fn as heraFn } from "@sibylline-labs/hera/core";
import {
  GB_HUB_METADATA,
  GB_STATIONS_COMPACT,
  defaultTocsForStation,
} from "./gb-data.ts";
import { STATION_GROUPS, stationGroupName, type StationGroup } from "./groups.ts";
import { GB_REGION_NAMES, type GbRegionCode, type GbStation, type GbStationGroupEntry, type GbStationMatch } from "./types.ts";

const DEFAULT_STATION_LIMIT = 15;
const MAX_STATION_LIMIT = 50;
const NON_HUB_RANK = 9999;
const DEFAULT_CHANGE_MINUTES = 5;

interface IndexedStation {
  readonly station: GbStation;
  readonly hubRank: number;
  readonly normName: string;
  readonly normAliases: readonly string[];
  readonly words: readonly string[];
}

interface StationIndex {
  readonly list: readonly GbStation[];
  readonly byCrs: ReadonlyMap<string, GbStation>;
  readonly indexed: readonly IndexedStation[];
  readonly topHubs: readonly GbStation[];
}

function normalizeSearchText(text: string): string {
  return text
    .trim()
    .toUpperCase()
    .replace(/['’.\-()]/g, "")
    .replace(/\s+/g, " ");
}

function splitWords(normalized: string): readonly string[] {
  return normalized.length === 0 ? [] : normalized.split(" ");
}

let cachedIndex: StationIndex | null = null;

function buildIndex(): StationIndex {
  const list: GbStation[] = [];
  const byCrs = new Map<string, GbStation>();
  const indexed: IndexedStation[] = [];
  const hubs: { readonly rank: number; readonly station: GbStation }[] = [];

  for (const line of GB_STATIONS_COMPACT.split("\n")) {
    if (line.length === 0) continue;
    const parts = line.split("|");
    const crs = parts[0]!;
    const name = parts[1]!;
    const tiploc = parts[2]!;
    const lat = Number(parts[3]!) / 10000;
    const lon = Number(parts[4]!) / 10000;
    const region = parts[5]! as GbRegionCode;
    const hub = GB_HUB_METADATA[crs];
    const tocCodes = hub ? hub.tocCodes : defaultTocsForStation(region, lat, lon);
    const aliases = hub?.aliases ?? [];
    const station: GbStation = {
      crs,
      name,
      tiploc,
      lat,
      lon,
      region,
      regionName: GB_REGION_NAMES[region],
      tocCodes,
      isHub: hub !== undefined,
      ...(hub?.londonGroup ? { londonGroup: true } : {}),
      aliases,
      changeMinutes: hub?.changeMinutes ?? DEFAULT_CHANGE_MINUTES,
    };

    const normName = normalizeSearchText(name);
    const normAliases = aliases.map(normalizeSearchText);
    const wordSet = new Set<string>(splitWords(normName));
    for (const alias of normAliases) {
      for (const word of splitWords(alias)) wordSet.add(word);
    }

    list.push(station);
    byCrs.set(crs, station);
    indexed.push({
      station,
      hubRank: hub?.hubRank ?? NON_HUB_RANK,
      normName,
      normAliases,
      words: [...wordSet],
    });
    if (hub !== undefined) {
      hubs.push({ rank: hub.hubRank, station });
    }
  }

  hubs.sort((a, b) => a.rank - b.rank || a.station.name.localeCompare(b.station.name));
  return {
    list,
    byCrs,
    indexed,
    topHubs: hubs.map((h) => h.station),
  };
}

function getIndex(): StationIndex {
  if (cachedIndex === null) {
    cachedIndex = buildIndex();
  }
  return cachedIndex;
}

/** Total number of active Great Britain National Rail stations in the bundled OGL v3.0 directory. */
export const GB_STATION_COUNT = 2632 as const;

/** Returns all active Great Britain stations in deterministic CRS order. */
export function getGbStations(): readonly GbStation[] {
  return getIndex().list;
}

/** Looks up one Great Britain station by 3-letter CRS code (case-insensitive). */
export function getGbStation(crs: string): GbStation | undefined {
  return getIndex().byCrs.get(crs.trim().toUpperCase());
}

/** True when `crs` is an active Great Britain National Rail 3-letter CRS code. */
export function isValidGbCrs(crs: string): boolean {
  return getIndex().byCrs.has(crs.trim().toUpperCase());
}

/** Returns the top UK hub stations ordered by national prominence. */
export function getTopUkHubs(limit = DEFAULT_STATION_LIMIT): readonly GbStation[] {
  const bounded = Math.max(1, Math.min(MAX_STATION_LIMIT, Math.trunc(limit)));
  return getIndex().topHubs.slice(0, bounded);
}

function groupEntry(group: StationGroup): GbStationGroupEntry {
  const members = group.memberCrs.flatMap((crs) => getGbStation(crs) ?? []);
  return {
    kind: "group",
    crs: group.id,
    name: stationGroupName(group),
    nameCy: stationGroupName(group, "cy-GB"),
    description: members.map(({ name }) => name).join(", "),
    memberCrs: group.memberCrs,
    aliases: [...new Set([group.city, group.cityCy])],
    changeMinutes: Math.max(...members.map(({ changeMinutes }) => changeMinutes)),
  };
}

/** The cities whose name, in English or Welsh, starts with the query, or whose id it is. Nothing for an empty query. */
export function searchStationGroups(query: string): readonly GbStationGroupEntry[] {
  const typed = normalizeSearchText(query);
  if (typed.length === 0) return [];
  return STATION_GROUPS.filter(
    (group) =>
      group.id === typed ||
      [stationGroupName(group), stationGroupName(group, "cy-GB")].some((name) => normalizeSearchText(name).startsWith(typed)),
  ).map(groupEntry);
}

/**
 * Pure `<5ms` prefix/CRS/hub/alias autocomplete across all ~2,632 Great Britain stations.
 * A city comes before its stations, and after a station whose code was typed in full.
 * Empty queries return the top UK hub stations for instant combobox suggestions.
 */
export function searchGbStations(
  query: string,
  limit = DEFAULT_STATION_LIMIT,
): readonly GbStationMatch[] {
  const bounded = Math.max(1, Math.min(MAX_STATION_LIMIT, Math.trunc(limit)));
  const index = getIndex();
  const qRaw = query.trim().toUpperCase();
  const qNorm = normalizeSearchText(query);
  if (qNorm.length === 0) {
    return index.topHubs.slice(0, bounded);
  }

  const matches: { readonly rank: number; readonly hubRank: number; readonly station: GbStation }[] = [];

  for (let i = 0; i < index.indexed.length; i++) {
    const entry = index.indexed[i]!;
    const { station, hubRank, normName, normAliases, words } = entry;
    let rank = -1;

    if (station.crs === qRaw) {
      rank = 0;
    } else if (normName === qNorm || normAliases.some((a) => a === qNorm)) {
      rank = 1;
    } else if (normName.startsWith(qNorm) || normAliases.some((a) => a.startsWith(qNorm))) {
      rank = station.isHub ? 2 : 3;
    } else if (words.some((w) => w.startsWith(qNorm))) {
      rank = station.isHub ? 4 : 5;
    } else if (
      station.crs.startsWith(qRaw) ||
      normName.includes(qNorm) ||
      normAliases.some((a) => a.includes(qNorm))
    ) {
      rank = station.isHub ? 6 : 7;
    }

    if (rank !== -1) {
      matches.push({ rank, hubRank, station });
    }
  }

  matches.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.hubRank - b.hubRank ||
      a.station.name.localeCompare(b.station.name),
  );
  const exact = matches[0]?.rank === 0 ? 1 : 0;
  const stations = matches.slice(0, bounded).map((m) => m.station);
  return [...stations.slice(0, exact), ...searchStationGroups(query), ...stations.slice(exact)].slice(0, bounded);
}

/** Effect v4 Hera operation resolving a single Great Britain station by CRS code. */
export const lookupGbStation = heraFn(
  "RailCore.lookupGbStation",
  (crs: string): Effect.Effect<GbStation | null> => Effect.sync(() => getGbStation(crs) ?? null),
);

/** Effect v4 Hera operation running fast prefix/CRS/hub autocomplete across all GB stations. */
export const autocompleteGbStations = heraFn(
  "RailCore.autocompleteGbStations",
  (input: { readonly query: string; readonly limit?: number }): Effect.Effect<readonly GbStationMatch[]> =>
    Effect.sync(() => searchGbStations(input.query, input.limit ?? DEFAULT_STATION_LIMIT)),
);
