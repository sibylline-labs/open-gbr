/**
 * Pure zero-I/O Welsh (`cy-GB`) station display names and text localisers shared by
 * the concierge Worker and web UI. Lazy-initialised on first lookup.
 */
import { getGbStation, getGbStations } from "./directory.ts";
import { getStationGroup, STATION_GROUPS, stationGroupName } from "./groups.ts";

export type StationLocale = "en-GB" | "cy-GB";

/** Canonical Welsh station display names for stations with established Welsh forms. */
export const WELSH_STATION_NAMES: Readonly<Record<string, string>> = {
  PAD: "Llundain Paddington",
  KGX: "Llundain King\u2019s Cross",
  EUS: "Llundain Euston",
  BPW: "Bryste Parkway",
  BRI: "Bryste Temple Meads",
  CDF: "Caerdydd Canolog",
  CDQ: "Caerdydd Heol y Frenhines",
  NWP: "Casnewydd",
  SWA: "Abertawe",
  NTH: "Castell-nedd",
  BGN: "Pen-y-bont",
  CMN: "Caerfyrddin",
  HHD: "Caergybi",
  WRX: "Wrecsam Cyffredinol",
  LLJ: "Cyffordd Llandudno",
  SHR: "Amwythig",
  CTR: "Caer",
  OXF: "Rhydychen",
  CBG: "Caergrawnt",
  EXD: "Caerwysg St Davids",
  LIV: "Lerpwl Lime Street",
  YRK: "Efrog",
  EDB: "Caeredin Waverley",
  MKC: "Milton Keynes Canolog",
  MAN: "Manceinion Piccadilly",
};

/** Alternate published English station spellings mapped to their CRS code for text localisation. */
const ENGLISH_TEXT_ALIASES: Readonly<Record<string, string>> = {
  "newport (south wales)": "NWP",
  "london king\u2019s cross": "KGX",
  "london kings cross": "KGX",
  "edinburgh waverley": "EDB",
};

/** Display name for a station CRS or city group id in English or Welsh. */
export function stationDisplayName(crs: string, locale: StationLocale = "en-GB"): string {
  const code = crs.trim().toUpperCase();
  const asked = getStationGroup(code);
  if (asked) return stationGroupName(asked, locale);
  if (locale === "cy-GB") {
    const explicit = WELSH_STATION_NAMES[code];
    if (explicit !== undefined) return explicit;
  }
  const name = getGbStation(code)?.name ?? code;
  if (locale === "en-GB") return name;
  const group = STATION_GROUPS.find(({ city, memberCrs }) => memberCrs.includes(code) && name.startsWith(`${city} `));
  return group ? group.cityCy + name.slice(group.city.length) : name;
}

let englishToCrs: ReadonlyMap<string, string> | null = null;

function crsByEnglishText(): ReadonlyMap<string, string> {
  if (englishToCrs !== null) return englishToCrs;
  const map = new Map<string, string>();
  for (const { crs, name } of getGbStations()) map.set(name.toLowerCase(), crs);
  for (const [label, crs] of Object.entries(ENGLISH_TEXT_ALIASES)) map.set(label, crs);
  englishToCrs = map;
  return map;
}

/** Localises a plain-text English station name (for example from a live feed) when it matches a known GB station. */
export function localiseStationText(name: string, locale: StationLocale = "en-GB"): string {
  if (locale === "en-GB") return name;
  const crs = crsByEnglishText().get(name.trim().toLowerCase());
  return crs === undefined ? name : stationDisplayName(crs, locale);
}
