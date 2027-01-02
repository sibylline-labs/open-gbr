/**
 * Pure zero-I/O Welsh (`cy-GB`) station display names and text localisers shared by
 * the concierge Worker and web UI. Lazy-initialised on first lookup.
 */
import { getGbStation, getGbStations } from "./directory.ts";
import { getStationGroup, STATION_GROUPS, stationGroupName } from "./groups.ts";

export type StationLocale = "en-GB" | "cy-GB";

/** Canonical Welsh station display names for stations with established Welsh forms. */
export const WELSH_STATION_NAMES: Readonly<Record<string, string>> = {
  // Welsh stations (region = W) — sourced from Transport for Wales bilingual map and Wikipedia.
  ABA: "Aberd\u00e2r",
  AGL: "Abergele a Phensarn",
  AGV: "Y Fenni",
  AMF: "Rhydaman",
  AVY: "Aberdyfi",
  BCG: "Llwynbedw",
  BCK: "Bwcle",
  BGN: "Pen-y-bont",
  BHR: "Heol Llanfair-ym-Muallt",
  BNF: "Llansawel",
  BNG: "Bangor",
  BRH: "Y Borth",
  BRM: "Y Bermo",
  BRY: "Y Barri",
  BYD: "Dociau\u2019r Barri",
  BYI: "Ynys y Barri",
  CAD: "Tregatwg",
  CCC: "Cricieth",
  CDB: "Bae Caerdydd",
  CDF: "Caerdydd Canolog",
  CDQ: "Caerdydd Heol y Frenhines",
  CDT: "Cil-y-coed",
  CMH: "Cwm-bach",
  CMN: "Caerfyrddin",
  CPH: "Caerffili",
  CPW: "Cas-gwent",
  CRK: "Y Waun",
  CWB: "Bae Colwyn",
  CWM: "Cwmbr\u00e2n",
  DGL: "Heol Dingle",
  DVY: "Cyffordd Dyfi",
  EBB: "Tref Glynebwy",
  EBV: "Parcffordd Glynebwy",
  ECP: "Eneu\u2019r-glyn a Pharc Churchill",
  FFA: "Ffair-fach",
  FGH: "Porthladd Abergwaun",
  FGW: "Abergwaun ac Wdig",
  FLN: "Y Fflint",
  FRW: "Y Tyllgoed",
  FYS: "Glanyfferi",
  GMG: "Garth (Pen-y-bont)",
  GTN: "Grangetown (Caerdydd)",
  GWN: "Treg\u0175yr",
  HHD: "Caergybi",
  HHL: "Lefel Uchel y Mynydd Bychan",
  HLL: "Lefel Isel y Mynydd Bychan",
  HPE: "Yr H\u00f4b",
  HVF: "Hwlffordd",
  HWB: "Pont Penarl\u00e2g",
  HWD: "Penarl\u00e2g",
  KGT: "Cilgeti",
  KNU: "Cnwclas",
  KWL: "Cydweli",
  LAM: "Llandyf\u00e1i",
  LLI: "Llandyb\u00efe",
  LLJ: "Cyffordd Llandudno",
  LLS: "Llanisien",
  LLT: "Heol Llanbister",
  LLV: "Llanymddyfri",
  LTH: "Llanhiledd",
  LVT: "Llys-faen a\u2019r Ddraenen",
  LWM: "Llanilltud Fawr",
  MER: "Merthyr Tudful",
  MEV: "Ynysowen",
  MEW: "Maesteg (Heol Ewenni)",
  MFH: "Aberdaugleddau",
  MRB: "Maenorb\u0177r",
  MTA: "Aberpennar",
  NAR: "Arberth",
  NBE: "Trecelyn",
  NLR: "Gogledd Llanrwst",
  NNP: "Parc Ninian",
  NTH: "Castell-nedd",
  NWP: "Casnewydd",
  NWT: "Y Drenewydd",
  PBY: "Pen-bre a Phorth Tywyn",
  PLT: "Pontlotyn",
  PMB: "Penfro",
  PMD: "Doc Penfro",
  PNA: "Penalun",
  PNF: "Pen-y-ffordd",
  POR: "Y Porth",
  PPL: "Pont-y-p\u0175l a New Inn",
  PTA: "Parcffordd Port Talbot",
  PYC: "Pont-y-clun",
  PYL: "Y P\u00eel",
  QYD: "Mynwent y Crynwyr",
  RCA: "Rhisga a Phontymister",
  RDR: "Radur",
  RHI: "Rhiwbeina",
  RHL: "Y Rhyl",
  RHY: "Rhymni",
  RIA: "Y Rhws",
  RMB: "Pont Rufeinig",
  ROR: "T\u0177-du",
  RUA: "Rhiwabon",
  SKE: "Sgiwen",
  STJ: "Cyffordd Twnnel Hafren",
  SUG: "Dinas y Bwlch",
  SWA: "Abertawe",
  TAF: "Ffynnon Taf",
  TEN: "Dinbych-y-pysgod",
  TGS: "T\u0177 Glas",
  TPN: "Tonpentre",
  TRE: "Ystad Trefforest",
  TRY: "Treorci",
  TYC: "T\u0177-croes",
  VAL: "Y Fali",
  WHT: "Yr Eglwys Newydd",
  WLP: "Y Trallwng",
  WMI: "Melin Wyllt",
  WNG: "Parc Waun-gron",
  WRX: "Wrecsam Cyffredinol",
  WTL: "Hendy-gwyn ar Daf",
  WXC: "Wrecsam Canolog",
  YNW: "Ynys-wen",
  // Stations outside Wales with established Welsh names.
  PAD: "Llundain Paddington",
  KGX: "Llundain King\u2019s Cross",
  EUS: "Llundain Euston",
  BPW: "Bryste Parkway",
  BRI: "Bryste Temple Meads",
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
