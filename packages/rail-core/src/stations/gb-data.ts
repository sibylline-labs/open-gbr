/**
 * Compact OGL v3.0 Great Britain National Rail station directory (~2,630 active CRS stations).
 *
 * Source: UK Department for Transport NaPTAN (ATCO 910) & NPTG (Open Government Licence v3.0).
 * Each line encodes: `CRS|Name|TIPLOC|latE4|lonE4|RegionCode` where `lat = latE4 / 10000`
 * and `lon = lonE4 / 10000` (WGS84, 4 decimal places ~= 11 m precision).
 * Pure zero-I/O static data — safe across Cloudflare Workers, Bun, and browsers.
 */
import type { GbRegionCode } from "./types.ts";

export interface GbHubMetadata {
  readonly tocCodes: readonly string[];
  readonly changeMinutes: number;
  readonly hubRank: number;
  readonly londonGroup?: boolean;
  readonly aliases?: readonly string[];
}

/** Curated metadata for major Great Britain rail hubs, London Group termini, and airport interchanges. */
export const GB_HUB_METADATA: Readonly<Record<string, GbHubMetadata>> = {
  // London Group terminals (RSPS5047 G01)
  PAD: { tocCodes: ["GW", "XR", "HX"], changeMinutes: 15, hubRank: 1, londonGroup: true, aliases: ["Paddington", "London Paddington", "LONDON PADDINGTON", "Llundain Paddington"] },
  KGX: { tocCodes: ["GR", "TL", "GN", "HT", "GC", "LD"], changeMinutes: 15, hubRank: 2, londonGroup: true, aliases: ["Kings Cross", "King's Cross", "London Kings Cross", "LONDON KINGS CROSS", "Llundain Kings Cross"] },
  EUS: { tocCodes: ["VT", "LN", "LO", "CS"], changeMinutes: 15, hubRank: 3, londonGroup: true, aliases: ["Euston", "London Euston", "LONDON EUSTON", "Llundain Euston"] },
  VIC: { tocCodes: ["SN", "SE", "GX"], changeMinutes: 15, hubRank: 4, londonGroup: true, aliases: ["Victoria", "London Victoria"] },
  WAT: { tocCodes: ["SW"], changeMinutes: 15, hubRank: 5, londonGroup: true, aliases: ["Waterloo", "London Waterloo"] },
  LST: { tocCodes: ["LE", "XR", "LO", "CC"], changeMinutes: 15, hubRank: 6, londonGroup: true, aliases: ["Liverpool Street", "London Liverpool Street"] },
  STP: { tocCodes: ["EM", "TL", "SE"], changeMinutes: 15, hubRank: 7, londonGroup: true, aliases: ["St Pancras", "St Pancras International", "London St Pancras"] },
  LBG: { tocCodes: ["SE", "SN", "TL"], changeMinutes: 15, hubRank: 8, londonGroup: true, aliases: ["London Bridge"] },
  MYB: { tocCodes: ["CH"], changeMinutes: 10, hubRank: 9, londonGroup: true, aliases: ["Marylebone", "London Marylebone"] },
  CHX: { tocCodes: ["SE"], changeMinutes: 10, hubRank: 10, londonGroup: true, aliases: ["Charing Cross", "London Charing Cross"] },
  CST: { tocCodes: ["SE"], changeMinutes: 10, hubRank: 11, londonGroup: true, aliases: ["Cannon Street", "London Cannon Street"] },
  BFR: { tocCodes: ["TL", "SE"], changeMinutes: 10, hubRank: 12, londonGroup: true, aliases: ["Blackfriars", "London Blackfriars"] },
  FST: { tocCodes: ["CC"], changeMinutes: 10, hubRank: 13, londonGroup: true, aliases: ["Fenchurch Street", "London Fenchurch Street"] },
  ZFD: { tocCodes: ["TL", "XR"], changeMinutes: 10, hubRank: 14, londonGroup: true, aliases: ["Farringdon", "London Farringdon"] },
  WAE: { tocCodes: ["SE"], changeMinutes: 10, hubRank: 15, londonGroup: true, aliases: ["Waterloo East", "London Waterloo East"] },
  CTK: { tocCodes: ["TL"], changeMinutes: 8, hubRank: 16, londonGroup: true, aliases: ["City Thameslink"] },
  MOG: { tocCodes: ["GN"], changeMinutes: 10, hubRank: 17, londonGroup: true, aliases: ["Moorgate"] },
  OLD: { tocCodes: ["GN"], changeMinutes: 8, hubRank: 18, londonGroup: true, aliases: ["Old Street"] },
  CLJ: { tocCodes: ["SW", "SN", "LO"], changeMinutes: 10, hubRank: 19, aliases: ["Clapham Junction", "Clapham"] },
  SRA: { tocCodes: ["LE", "XR", "LO", "CC"], changeMinutes: 10, hubRank: 20, aliases: ["Stratford", "Stratford London"] },
  ECR: { tocCodes: ["SN", "TL", "LO"], changeMinutes: 8, hubRank: 21, aliases: ["East Croydon", "Croydon"] },

  // Major UK national city & interchange hubs
  MAN: { tocCodes: ["VT", "TP", "NT", "XC", "AW", "EM"], changeMinutes: 10, hubRank: 22, aliases: ["Manchester", "Piccadilly", "MANCHESTER PICCADILLY"] },
  BHM: { tocCodes: ["VT", "XC", "LN", "WM", "AW"], changeMinutes: 12, hubRank: 23, aliases: ["Birmingham", "New Street", "Birmingham New Street"] },
  EDB: { tocCodes: ["GR", "SR", "XC", "VT", "TP", "LD", "CS"], changeMinutes: 10, hubRank: 24, aliases: ["Edinburgh", "Edinburgh Waverley", "Waverley", "EDINBURGH"] },
  GLC: { tocCodes: ["SR", "VT", "TP", "XC", "CS"], changeMinutes: 10, hubRank: 25, aliases: ["Glasgow", "Glasgow Central"] },
  GLQ: { tocCodes: ["SR"], changeMinutes: 10, hubRank: 26, aliases: ["Glasgow Queen Street", "Queen Street"] },
  LDS: { tocCodes: ["GR", "TP", "NT", "XC"], changeMinutes: 10, hubRank: 27, aliases: ["Leeds"] },
  BRI: { tocCodes: ["GW", "XC"], changeMinutes: 10, hubRank: 28, aliases: ["Bristol", "Temple Meads", "BRISTOL TEMPLE MEADS", "Bryste"] },
  CDF: { tocCodes: ["GW", "AW", "XC"], changeMinutes: 7, hubRank: 29, aliases: ["Cardiff", "CARDIFF CENTRAL", "Caerdydd", "Gaerdydd", "Caerdydd Canolog", "Cardiff Central"] },
  NCL: { tocCodes: ["GR", "XC", "TP", "NT", "LD"], changeMinutes: 8, hubRank: 30, aliases: ["Newcastle", "Newcastle Central", "NEWCASTLE"] },
  YRK: { tocCodes: ["GR", "XC", "TP", "NT", "GC"], changeMinutes: 8, hubRank: 31, aliases: ["York", "YORK"] },
  LIV: { tocCodes: ["VT", "TP", "NT", "LN", "EM", "AW"], changeMinutes: 10, hubRank: 32, aliases: ["Liverpool", "Lime Street"] },
  SHF: { tocCodes: ["EM", "XC", "NT", "TP"], changeMinutes: 8, hubRank: 33, aliases: ["Sheffield"] },
  BTN: { tocCodes: ["SN", "TL", "GX", "GW"], changeMinutes: 8, hubRank: 34, aliases: ["Brighton"] },
  RDG: { tocCodes: ["GW", "XC", "SW", "XR"], changeMinutes: 7, hubRank: 35, aliases: ["Reading", "READING"] },
  EXD: { tocCodes: ["GW", "XC", "SW"], changeMinutes: 7, hubRank: 36, aliases: ["Exeter", "Exeter St Davids", "St Davids"] },
  SWA: { tocCodes: ["GW", "AW"], changeMinutes: 7, hubRank: 37, aliases: ["Swansea", "Abertawe"] },
  INV: { tocCodes: ["SR", "GR", "CS"], changeMinutes: 7, hubRank: 38, aliases: ["Inverness"] },
  ABD: { tocCodes: ["SR", "GR", "XC", "CS"], changeMinutes: 7, hubRank: 39, aliases: ["Aberdeen"] },
  NOT: { tocCodes: ["EM", "XC", "NT"], changeMinutes: 8, hubRank: 40, aliases: ["Nottingham"] },
  LEI: { tocCodes: ["EM", "XC"], changeMinutes: 7, hubRank: 41, aliases: ["Leicester"] },
  DBY: { tocCodes: ["EM", "XC"], changeMinutes: 7, hubRank: 42, aliases: ["Derby"] },
  CBG: { tocCodes: ["LE", "GN", "TL", "XC"], changeMinutes: 7, hubRank: 43, aliases: ["Cambridge"] },
  OXF: { tocCodes: ["GW", "XC", "CH"], changeMinutes: 7, hubRank: 44, aliases: ["Oxford"] },
  SOU: { tocCodes: ["SW", "XC", "SN", "GW"], changeMinutes: 7, hubRank: 45, aliases: ["Southampton", "Southampton Central"] },
  NRW: { tocCodes: ["LE", "EM"], changeMinutes: 7, hubRank: 46, aliases: ["Norwich"] },
  PLY: { tocCodes: ["GW", "XC"], changeMinutes: 7, hubRank: 47, aliases: ["Plymouth"] },
  PNZ: { tocCodes: ["GW", "XC"], changeMinutes: 7, hubRank: 48, aliases: ["Penzance"] },
  CRE: { tocCodes: ["VT", "LN", "AW", "NT", "EM"], changeMinutes: 10, hubRank: 49, aliases: ["Crewe", "CREWE"] },
  PBO: { tocCodes: ["GR", "TL", "GN", "XC", "EM", "LE"], changeMinutes: 8, hubRank: 50, aliases: ["Peterborough", "PETERBOROUGH"] },
  DON: { tocCodes: ["GR", "XC", "NT", "TP", "HT", "GC"], changeMinutes: 7, hubRank: 51, aliases: ["Doncaster", "DONCASTER"] },
  PRE: { tocCodes: ["VT", "NT", "TP"], changeMinutes: 8, hubRank: 52, aliases: ["Preston"] },
  CAR: { tocCodes: ["VT", "NT", "SR", "TP"], changeMinutes: 8, hubRank: 53, aliases: ["Carlisle"] },
  BPW: { tocCodes: ["GW", "XC"], changeMinutes: 7, hubRank: 54, aliases: ["Bristol Parkway", "BRISTOL PARKWAY"] },
  BTH: { tocCodes: ["GW", "SW"], changeMinutes: 7, hubRank: 55, aliases: ["Bath", "Bath Spa", "BATH SPA"] },
  SWI: { tocCodes: ["GW"], changeMinutes: 5, hubRank: 56, aliases: ["Swindon", "SWINDON"] },
  NWP: { tocCodes: ["GW", "AW", "XC"], changeMinutes: 5, hubRank: 57, aliases: ["Newport", "Newport South Wales", "NEWPORT (S WALES)", "Casnewydd"] },
  COV: { tocCodes: ["VT", "LN", "XC", "WM"], changeMinutes: 7, hubRank: 58, aliases: ["Coventry"] },
  WVH: { tocCodes: ["VT", "LN", "XC", "WM", "AW"], changeMinutes: 7, hubRank: 59, aliases: ["Wolverhampton"] },
  MKC: { tocCodes: ["VT", "LN"], changeMinutes: 5, hubRank: 60, aliases: ["Milton Keynes", "MILTON KEYNES CENTRAL"] },
  SPT: { tocCodes: ["VT", "XC", "TP", "NT", "EM", "AW"], changeMinutes: 5, hubRank: 61, aliases: ["Stockport", "STOCKPORT"] },
  DAR: { tocCodes: ["GR", "XC", "TP", "NT"], changeMinutes: 7, hubRank: 62, aliases: ["Darlington", "DARLINGTON"] },
  DHM: { tocCodes: ["GR", "XC", "TP"], changeMinutes: 5, hubRank: 63, aliases: ["Durham", "DURHAM"] },
  CTR: { tocCodes: ["AW", "VT", "NT", "ME"], changeMinutes: 7, hubRank: 64, aliases: ["Chester"] },
  SHR: { tocCodes: ["AW", "WM"], changeMinutes: 7, hubRank: 65, aliases: ["Shrewsbury"] },
  HUL: { tocCodes: ["NT", "TP", "HT"], changeMinutes: 7, hubRank: 66, aliases: ["Hull", "Hull Paragon"] },
  BMH: { tocCodes: ["SW", "XC"], changeMinutes: 6, hubRank: 67, aliases: ["Bournemouth"] },
  PMH: { tocCodes: ["SW", "SN", "GW"], changeMinutes: 7, hubRank: 68, aliases: ["Portsmouth", "Portsmouth Harbour"] },
  IPS: { tocCodes: ["LE"], changeMinutes: 6, hubRank: 69, aliases: ["Ipswich"] },
  ELY: { tocCodes: ["LE", "XC", "EM", "GN"], changeMinutes: 6, hubRank: 70, aliases: ["Ely"] },
  KLN: { tocCodes: ["GN"], changeMinutes: 5, hubRank: 71, aliases: ["Kings Lynn", "King's Lynn"] },
  DEE: { tocCodes: ["SR", "GR", "XC"], changeMinutes: 6, hubRank: 72, aliases: ["Dundee"] },
  PTH: { tocCodes: ["SR", "GR", "CS"], changeMinutes: 6, hubRank: 73, aliases: ["Perth"] },
  STG: { tocCodes: ["SR", "GR"], changeMinutes: 6, hubRank: 74, aliases: ["Stirling"] },
  CNM: { tocCodes: ["XC", "GW", "AW"], changeMinutes: 6, hubRank: 75, aliases: ["Cheltenham", "Cheltenham Spa"] },
  GCR: { tocCodes: ["GW", "AW", "XC"], changeMinutes: 6, hubRank: 76, aliases: ["Gloucester"] },
  TAU: { tocCodes: ["GW", "XC"], changeMinutes: 6, hubRank: 77, aliases: ["Taunton"] },
  TRU: { tocCodes: ["GW", "XC"], changeMinutes: 5, hubRank: 78, aliases: ["Truro"] },
  SAL: { tocCodes: ["SW", "GW"], changeMinutes: 6, hubRank: 79, aliases: ["Salisbury"] },
  BSK: { tocCodes: ["SW", "XC", "GW"], changeMinutes: 6, hubRank: 80, aliases: ["Basingstoke"] },
  WIN: { tocCodes: ["SW", "XC"], changeMinutes: 5, hubRank: 81, aliases: ["Winchester"] },
  GLD: { tocCodes: ["SW", "GW", "SN"], changeMinutes: 6, hubRank: 82, aliases: ["Guildford"] },
  WOK: { tocCodes: ["SW"], changeMinutes: 6, hubRank: 83, aliases: ["Woking"] },
  AFK: { tocCodes: ["SE", "SN"], changeMinutes: 7, hubRank: 84, aliases: ["Ashford", "Ashford International"] },
  DVP: { tocCodes: ["SE"], changeMinutes: 6, hubRank: 85, aliases: ["Dover", "Dover Priory"] },
  CBW: { tocCodes: ["SE"], changeMinutes: 5, hubRank: 86, aliases: ["Canterbury", "Canterbury West"] },
  TON: { tocCodes: ["SE", "SN"], changeMinutes: 6, hubRank: 87, aliases: ["Tonbridge"] },
  EBD: { tocCodes: ["SE"], changeMinutes: 6, hubRank: 88, aliases: ["Ebbsfleet", "Ebbsfleet International"] },
  GTW: { tocCodes: ["GX", "SN", "TL", "GW"], changeMinutes: 8, hubRank: 89, aliases: ["Gatwick", "Gatwick Airport"] },
  HXX: { tocCodes: ["HX", "XR"], changeMinutes: 10, hubRank: 90, aliases: ["Heathrow", "Heathrow Airport"] },
  SSD: { tocCodes: ["LE", "XC"], changeMinutes: 8, hubRank: 91, aliases: ["Stansted", "Stansted Airport"] },
  LTN: { tocCodes: ["EM", "TL"], changeMinutes: 7, hubRank: 92, aliases: ["Luton", "Luton Airport Parkway"] },
  MIA: { tocCodes: ["TP", "NT", "AW"], changeMinutes: 7, hubRank: 93, aliases: ["Manchester Airport"] },
  BHI: { tocCodes: ["VT", "LN", "XC", "WM", "AW"], changeMinutes: 7, hubRank: 94, aliases: ["Birmingham Airport", "Birmingham International"] },
  MCV: { tocCodes: ["NT", "TP"], changeMinutes: 8, hubRank: 95, aliases: ["Manchester Victoria"] },
  MCO: { tocCodes: ["NT", "TP", "EM", "AW"], changeMinutes: 6, hubRank: 96, aliases: ["Manchester Oxford Road"] },
  BMO: { tocCodes: ["CH", "WM"], changeMinutes: 7, hubRank: 97, aliases: ["Birmingham Moor Street"] },
  BSW: { tocCodes: ["WM", "CH"], changeMinutes: 7, hubRank: 98, aliases: ["Birmingham Snow Hill"] },
  CDQ: { tocCodes: ["AW"], changeMinutes: 5, hubRank: 99, aliases: ["Cardiff Queen Street"] },
  EXC: { tocCodes: ["SW", "GW"], changeMinutes: 5, hubRank: 100, aliases: ["Exeter Central"] },
  DID: { tocCodes: ["GW"], changeMinutes: 5, hubRank: 101, aliases: ["Didcot", "DIDCOT PARKWAY"] },
  SLO: { tocCodes: ["GW", "XR"], changeMinutes: 5, hubRank: 102, aliases: ["Slough"] },
  SVG: { tocCodes: ["GR", "TL", "GN"], changeMinutes: 6, hubRank: 103, aliases: ["Stevenage"] },
  BDM: { tocCodes: ["EM", "TL"], changeMinutes: 6, hubRank: 104, aliases: ["Bedford"] },
  KET: { tocCodes: ["EM"], changeMinutes: 5, hubRank: 105, aliases: ["Kettering"] },
  RUG: { tocCodes: ["VT", "LN"], changeMinutes: 5, hubRank: 106, aliases: ["Rugby", "RUGBY"] },
  NUN: { tocCodes: ["VT", "LN", "XC"], changeMinutes: 5, hubRank: 107, aliases: ["Nuneaton", "NUNEATON"] },
  STA: { tocCodes: ["VT", "LN", "XC"], changeMinutes: 5, hubRank: 108, aliases: ["Stafford", "STAFFORD"] },
  SOT: { tocCodes: ["VT", "XC", "LN", "NT"], changeMinutes: 5, hubRank: 109, aliases: ["Stoke", "Stoke-on-Trent", "STOKE-ON-TRENT"] },
  WBQ: { tocCodes: ["VT", "AW", "NT"], changeMinutes: 6, hubRank: 110, aliases: ["Warrington", "Warrington Bank Quay"] },
  WGN: { tocCodes: ["VT", "NT"], changeMinutes: 6, hubRank: 111, aliases: ["Wigan", "Wigan North Western"] },
  LAN: { tocCodes: ["VT", "NT", "TP"], changeMinutes: 6, hubRank: 112, aliases: ["Lancaster"] },
  WKF: { tocCodes: ["GR", "XC", "NT"], changeMinutes: 6, hubRank: 113, aliases: ["Wakefield", "Wakefield Westgate"] },
  HUD: { tocCodes: ["TP", "NT"], changeMinutes: 6, hubRank: 114, aliases: ["Huddersfield"] },
  SCA: { tocCodes: ["TP", "NT"], changeMinutes: 5, hubRank: 115, aliases: ["Scarborough"] },
  MBR: { tocCodes: ["NT", "TP"], changeMinutes: 5, hubRank: 116, aliases: ["Middlesbrough"] },
  SUN: { tocCodes: ["NT", "GC"], changeMinutes: 5, hubRank: 117, aliases: ["Sunderland"] },
  BDI: { tocCodes: ["NT", "GC"], changeMinutes: 6, hubRank: 118, aliases: ["Bradford", "Bradford Interchange"] },
  COL: { tocCodes: ["LE"], changeMinutes: 6, hubRank: 119, aliases: ["Colchester"] },
  CHM: { tocCodes: ["LE"], changeMinutes: 5, hubRank: 120, aliases: ["Chelmsford"] },
  SOV: { tocCodes: ["LE"], changeMinutes: 5, hubRank: 121, aliases: ["Southend Victoria"] },
  HHE: { tocCodes: ["SN", "TL"], changeMinutes: 5, hubRank: 122, aliases: ["Haywards Heath"] },
  LWS: { tocCodes: ["SN"], changeMinutes: 5, hubRank: 123, aliases: ["Lewes"] },
  EBN: { tocCodes: ["SN"], changeMinutes: 5, hubRank: 124, aliases: ["Eastbourne"] },
  HGS: { tocCodes: ["SE", "SN"], changeMinutes: 5, hubRank: 125, aliases: ["Hastings"] },
  CCH: { tocCodes: ["SN"], changeMinutes: 5, hubRank: 126, aliases: ["Chichester"] },
  BAN: { tocCodes: ["CH", "XC", "GW"], changeMinutes: 5, hubRank: 127, aliases: ["Banbury"] },
  WOS: { tocCodes: ["GW", "WM"], changeMinutes: 5, hubRank: 128, aliases: ["Worcester", "Worcester Shrub Hill"] },
  HFD: { tocCodes: ["AW", "GW", "WM"], changeMinutes: 5, hubRank: 129, aliases: ["Hereford"] },
  CMN: { tocCodes: ["AW", "GW"], changeMinutes: 5, hubRank: 130, aliases: ["Carmarthen"] },
  BNG: { tocCodes: ["AW", "VT"], changeMinutes: 5, hubRank: 131, aliases: ["Bangor", "Bangor Gwynedd"] },
  HHD: { tocCodes: ["AW", "VT"], changeMinutes: 5, hubRank: 132, aliases: ["Holyhead"] },
  AYW: { tocCodes: ["AW"], changeMinutes: 5, hubRank: 133, aliases: ["Aberystwyth"] },
  AYR: { tocCodes: ["SR"], changeMinutes: 5, hubRank: 134, aliases: ["Ayr"] },
  FTW: { tocCodes: ["SR", "CS"], changeMinutes: 5, hubRank: 135, aliases: ["Fort William"] },
  OBN: { tocCodes: ["SR"], changeMinutes: 5, hubRank: 136, aliases: ["Oban"] },
  WCK: { tocCodes: ["SR"], changeMinutes: 5, hubRank: 137, aliases: ["Wick"] },
  THS: { tocCodes: ["SR"], changeMinutes: 5, hubRank: 138, aliases: ["Thurso"] },
  KYL: { tocCodes: ["SR"], changeMinutes: 5, hubRank: 139, aliases: ["Kyle of Lochalsh"] },
  HYM: { tocCodes: ["SR", "GR", "TP", "XC"], changeMinutes: 6, hubRank: 140, aliases: ["Haymarket", "Edinburgh Haymarket"] },
  AVM: { tocCodes: ["SR", "GR", "CS"], changeMinutes: 5, hubRank: 141, aliases: ["Aviemore"] },
  NNG: { tocCodes: ["GR", "EM"], changeMinutes: 7, hubRank: 142, aliases: ["Newark", "NEWARK NORTH GATE"] },
  GRA: { tocCodes: ["GR", "EM"], changeMinutes: 6, hubRank: 143, aliases: ["Grantham"] },
  WFJ: { tocCodes: ["LN", "VT", "LO", "SN"], changeMinutes: 6, hubRank: 144, aliases: ["Watford Junction", "Watford"] },
  POO: { tocCodes: ["SW"], changeMinutes: 5, hubRank: 145, aliases: ["Poole"] },
  WEY: { tocCodes: ["SW", "GW"], changeMinutes: 5, hubRank: 146, aliases: ["Weymouth"] },
  WSM: { tocCodes: ["GW"], changeMinutes: 5, hubRank: 147, aliases: ["Weston-super-Mare"] },
  RAM: { tocCodes: ["SE"], changeMinutes: 5, hubRank: 148, aliases: ["Ramsgate"] },
  SEV: { tocCodes: ["SE", "TL"], changeMinutes: 5, hubRank: 149, aliases: ["Sevenoaks"] },
  FIT: { tocCodes: ["GW"], changeMinutes: 5, hubRank: 150, aliases: ["Filton Abbey Wood", "FILTON ABBEY WOOD"] },
  CPM: { tocCodes: ["GW"], changeMinutes: 5, hubRank: 151, aliases: ["Chippenham", "CHIPPENHAM"] },
  ALM: { tocCodes: ["GR", "XC"], changeMinutes: 5, hubRank: 152, aliases: ["Alnmouth", "ALNMOUTH"] },
  BWK: { tocCodes: ["GR", "XC", "TP"], changeMinutes: 5, hubRank: 153, aliases: ["Berwick", "BERWICK-UPON-TWEED"] },
  MAC: { tocCodes: ["VT", "XC", "NT"], changeMinutes: 5, hubRank: 154, aliases: ["Macclesfield", "MACCLESFIELD"] },
  WML: { tocCodes: ["VT", "NT", "AW"], changeMinutes: 5, hubRank: 155, aliases: ["Wilmslow", "WILMSLOW"] },
};

/** Default regional TOCs when a non-hub station has no explicit hub override. */
export function defaultTocsForStation(region: GbRegionCode, lat: number, lon: number): readonly string[] {
  switch (region) {
    case "S":
      return ["SR"];
    case "W":
      return lat < 51.75 ? ["AW", "GW"] : ["AW"];
    case "EA":
      return lon < 0.25 && lat > 52.0 ? ["GN", "LE"] : ["LE"];
    case "EM":
      return ["EM"];
    case "WM":
      return ["WM"];
    case "Y":
      return ["NT"];
    case "NE":
      return ["NT"];
    case "NW":
      return lat >= 53.25 && lat <= 53.65 && lon <= -2.8 ? ["ME", "NT"] : ["NT"];
    case "SW":
      return lon > -2.35 && lat < 51.1 ? ["SW"] : ["GW"];
    case "SE":
      if (lon >= 0.15) return ["SE"];
      if (lat < 51.25 && lon >= -0.95) return ["SN"];
      if (lat < 51.35 && lon < -0.95) return ["SW"];
      if (lat >= 51.6 && lon >= -0.55) return ["TL"];
      return ["GW", "SW"];
    case "L":
      if (lon < -0.22 && lat > 51.48) return ["GW", "XR"];
      if (lon < -0.15 && lat <= 51.48) return ["SW"];
      if (lon >= 0.02 && lat > 51.51) return ["LE", "LO"];
      if (lon >= 0.0 && lat <= 51.51) return ["SE"];
      if (lat <= 51.49) return ["SN", "TL"];
      return ["TL", "LO"];
  }
}

/**
 * Compact OGL v3.0 Great Britain National Rail station rows (`CRS|Name|TIPLOC|latE4|lonE4|Region`).
 * Total entries: 2632 active GB stations.
 */
export const GB_STATIONS_COMPACT = `AAP|Alexandra Palace|ALEXNDP|515979|-1202|L
AAT|Achanalt|ACHANLT|576096|-49139|S
ABA|Aberdare|ABDARE|517151|-34431|W
ABC|Altnabreac|ALTNBRC|583881|-37063|S
ABD|Aberdeen|ABRDEEN|571437|-20987|S
ABE|Aber|ABER|515750|-32298|W
ABH|Abererch|ABRE|528986|-43742|W
ABW|Abbey Wood (London)|ABWD|514911|1214|L
ABX|Abbey Wood (Elizabeth line)|ABWDXR|514912|1214|L
ABY|Ashburys|ASHBRYS|534716|-21944|NW
ACB|Acton Bridge|ACBG|532665|-26031|NW
ACC|Acton Central|ACTNCTL|515087|-2630|L
ACG|Acocks Green|ACOCKSG|524493|-18190|WM
ACH|Achnashellach|ACHHSHL|574821|-53331|S
ACK|Acklington|ACKLNGT|553071|-16518|NE
ACL|Acle|ACLE|526347|15439|EA
ACN|Achnasheen|ACHNSHN|575793|-50723|S
ACR|Accrington|ACRNGTN|537530|-23695|NW
ACT|Ascot|ASCOT|514062|-6758|SE
ACY|Abercynon|ABRCYNS|516434|-33286|W
ADC|Adlington (Cheshire)|ADLC|533196|-21336|NW
ADD|Adderley Park|ADERLYP|524831|-18559|WM
ADK|Ardwick|ARDWICK|534715|-22143|NW
ADL|Adlington (Lancs)|ADNL|536132|-26031|NW
ADM|Adisham|ADISHAM|512412|11991|SE
ADN|Ardrossan Town|ARDRSTN|556397|-48127|S
ADR|Airdrie|AIRDRIE|558640|-39829|S
ADS|Ardrossan Harbour|ARDRSHB|556399|-48211|S
ADV|Andover|ANDOVER|512115|-14922|SW
ADW|Addiewell|ADIEWEL|558434|-36065|S
AFK|Ashford International|ASHFKY|511437|8762|SE
AFS|Ashford (Surrey)|ASFDMSX|514365|-4681|SE
AFV|Ansdell & Fairhaven|ANSDELL|537415|-29930|NW
AGL|Abergele & Pensarn|ABGLELE|532946|-35826|W
AGS|Argyle Street|ARGYLST|558573|-42507|S
AGT|Aldrington|ALDTON|508364|-1838|SE
AGV|Abergavenny|ABRGVNY|518167|-30096|W
AHD|Ashtead|ASHD|513179|-3076|SE
AHN|Ashton-under-Lyne|ASHONUL|534913|-20943|NW
AHS|Ashurst (Kent)|ASHURST|511287|1527|SE
AHT|Aldershot|ALDRSHT|512464|-7599|SW
AHV|Ash Vale|ASHVALE|512722|-7216|SE
AIG|Aigburth|AIGBURT|533646|-29272|NW
AIN|Aintree|AINTREE|534739|-29563|NW
AIR|Airbles|AIRBLES|557828|-39942|S
ALB|Albrighton|ALBRGHT|526379|-22689|WM
ALD|Alderley Edge|ALDEDGE|533038|-22368|NW
ALF|Alfreton|ALFRETN|531004|-13697|EM
ALK|Aslockton|ASLCKTN|529515|-8981|EM
ALM|Alnmouth|ALNMOTH|553928|-16366|NE
ALN|Althorne|ALTHORN|516479|7525|SE
ALO|Alloa|ALLOA|561178|-37901|S
ALP|Althorpe|ALTPE|535855|-7332|EM
ALR|Alresford (Essex)|ALRESFD|518540|9974|SE
ALT|Altrincham|ALTRNHM|533877|-23469|NW
ALV|Alvechurch|ALVCHRC|523461|-19677|WM
ALW|Allens West|ALLENSW|545246|-13611|NE
ALX|Alexandria|ALXANDR|559851|-45775|S
AMB|Ambergate|AMBERGT|530605|-14807|EM
AMF|Ammanford|AMMANFD|517960|-39967|W
AML|Acton Main Line|ACTONML|515172|-2668|L
AMR|Amersham|AMERSHM|516742|-6076|SE
AMT|Aldermaston|ALDMSTN|514020|-11374|SE
AMY|Amberley|AMLY|508967|-5420|SE
ANC|Ancaster|ANCASTR|529877|-5356|EM
AND|Anderston|ANDRSTN|558599|-42710|S
ANF|Ashurst New Forest|LYNDHRD|508899|-15266|SW
ANG|Angmering|ANGMRNG|508166|-4894|SE
ANL|Anniesland|ANSL|558894|-43220|S
ANN|Annan|ANNAN|549838|-32626|S
ANS|Ainsdale|AINSDAL|536020|-30427|NW
ANZ|Anerley|ANERLEY|514122|-659|L
AON|Alton|ALTON|511520|-9669|SW
APB|Appley Bridge|APLYBDG|535787|-27193|NW
APD|Appledore (Kent)|APDR|510332|8163|SE
APF|Appleford|APPLEFD|516396|-12421|SE
APG|Aspley Guise|ASPLEYG|520212|-6323|SE
APP|Appleby|APBY|545803|-24867|NW
APS|Apsley|APSLEY|517325|-4629|SE
APY|Apperley Bridge|APERLYB|538417|-17058|Y
ARB|Arbroath|ARBROTH|565596|-25889|S
ARD|Ardgay|ARDGAY|578815|-43621|S
ARG|Arisaig|ARISAIG|569125|-58391|S
ARL|Arlesey|ARLSEY|520260|-2663|SE
ARM|Armadale (W Lothian)|ARMDALE|558857|-36954|S
ARN|Arnside|ARNSIDE|542027|-28282|NW
ARR|Arram|ARRAM|538843|-4266|Y
ART|Arrochar & Tarbet|ARCHRAT|562040|-47228|S
ARU|Arundel|ARUNDEL|508482|-5462|SE
ASB|Ardrossan South Beach|ARDRSSB|556414|-48012|S
ASC|Ashchurch for Tewkesbury|ASHCHRC|519989|-21088|SW
ASD|Ashley Down|ASHYDN|514788|-25767|SW
ASF|Ashfield|ASFIELD|558889|-42492|S
ASG|Alsager|ALSAGER|530930|-22991|NW
ASH|Ash|ASHH|512496|-7128|SE
ASK|Askam|ASKAM|541889|-32045|NW
ASL|Ashington|ASHGTN|551822|-15728|NE
ASN|Addlestone|ADLESTN|513730|-4845|SE
ASP|Aspatria|ASPTRIA|547590|-33319|NW
ASS|Alness|ALNESS|576944|-42497|S
AST|Aston|ASTON|525042|-18719|WM
ASY|Ashley|ASHLEY|533557|-23415|NW
ATB|Attenborough|ATNBRO|529062|-12314|EM
ATH|Atherstone|ATHRSTN|525790|-15528|WM
ATL|Attleborough|ATTLBON|525145|10223|EA
ATN|Atherton|ATHERTN|535291|-24790|NW
ATT|Attadale|ATADALE|573950|-54556|S
AUD|Audley End|AUDLEYE|520044|2073|SE
AUG|Aughton Park|AGHTNPH|535542|-28952|NW
AUI|Ardlui|ARDLUI|563020|-47217|S
AUK|Auchinleck|ACHILCK|554703|-42953|S
AUR|Aberdour|ABDO|560546|-33006|S
AUW|Ascott-under-Wychwood|ASCTUWD|518673|-15641|SE
AVF|Avoncliff|AVNCLFF|513397|-22813|SW
AVM|Aviemore|AVIEMRE|571885|-38289|S
AVN|Avonmouth|AVONMTH|515004|-26995|SW
AVP|Aylesbury Vale Parkway|AYLSPWY|518312|-8602|SE
AVY|Aberdovey|ABDVY|525440|-40571|W
AWK|Adwick|ADWICK|535723|-11804|Y
AWM|Ashwell & Morden|ASHWELC|520308|-1098|EA
AWT|Armathwaite|ARMTHWT|548095|-27721|NW
AXM|Axminster|AXMNSTR|507793|-30047|SW
AXP|Alexandra Parade|ALXPD|558632|-42106|S
AYH|Aylesham|ALSHAM|512273|12095|SE
AYL|Aylesford|AYLESFD|513013|4662|SE
AYP|Albany Park|ALBNYPK|514355|1257|L
AYR|Ayr|AYRR|554581|-46259|S
AYS|Aylesbury|AYLSBRY|518139|-8151|SE
AYW|Aberystwyth|ABRYSTH|524140|-40819|W
BAA|Barnham|BRHM|508309|-6397|SE
BAB|Balcombe|BALCOMB|510555|-1369|SE
BAC|Bache|BACHE|532088|-28917|NW
BAD|Banstead|BANSTED|513293|-2132|SE
BAG|Bagshot|BAGSHOT|513644|-6887|SE
BAH|Bank Hall|BNKHALL|534375|-29875|NW
BAI|Blairhill|BLAIRHL|558665|-40433|S
BAJ|Baglan|BGLAN|516155|-38111|W
BAK|Battersea Park|BATRSPK|514770|-1475|L
BAL|Balham|BALHAM|514432|-1524|L
BAM|Bamford|BAMFORD|533390|-16891|EM
BAN|Banbury|BNBR|520603|-13281|SE
BAR|Bare Lane|BARELA|540745|-28353|NW
BAS|Bere Alston|BEREALS|504856|-42004|SW
BAT|Battle|BATTLE|509129|4947|SE
BAU|Barton-on-Humber|BRTHMBR|536889|-4434|EM
BAV|Barrow Haven|BARWHVN|536974|-3930|EM
BAW|Blackwater|BCKWATR|513316|-7767|SW
BAY|Bayford|BAYFORD|517577|-956|SE
BBG|Bishopbriggs|BSHB|559039|-42249|S
BBK|Bilbrook|BILBROK|526237|-21861|WM
BBL|Bat & Ball|BATABAL|512898|1942|SE
BBN|Blackburn|BLKB|537465|-24791|NW
BBS|Bordesley|BRDS|524719|-18778|WM
BBW|Berry Brow|BERRYB|536210|-17934|Y
BBZ|Bristol Brabazon|NRHFILT|515176|-25804|SW
BCB|Burscough Bridge|BRSCGHB|536053|-28409|NW
BCC|Beccles|BECCLES|524585|15695|EA
BCE|Bracknell|BRACKNL|514131|-7517|SE
BCF|Beaconsfield|BCNSFLD|516113|-6438|SE
BCG|Birchgrove|BCHGRV|515216|-32019|W
BCH|Birchington-on-Sea|BCNGNOS|513775|13014|SE
BCJ|Burscough Junction|BRSCGHJ|535975|-28406|NW
BCK|Buckley|BCKY|531630|-30559|W
BCN|Branchton|BRNCHTN|559406|-48035|S
BCS|Bicester North|BCSTN|519035|-11504|SE
BCU|Brockenhurst|BKNHRST|508168|-15735|SW
BCV|Bruce Grove|BRUCGRV|515940|-699|L
BCY|Brockley|BROCKLY|514646|-375|L
BCZ|Brent Cross West|BRENTX|515684|-2255|L
BDA|Brundall|BRUNDAL|526195|14393|EA
BDB|Broadbottom|BRBM|534410|-20165|NW
BDG|Bridgeton|BRIDGTN|558490|-42261|S
BDH|Bedhampton|BDHMPTN|508540|-9958|SW
BDI|Bradford Interchange|BRADIN|537911|-17496|Y
BDK|Baldock|BALDOCK|519929|-1876|SE
BDL|Birkdale|BKDLE|536340|-30144|NW
BDM|Bedford|BEDFDM|521362|-4794|SE
BDN|Brading|BRDING|506784|-11387|SW
BDQ|Bradford Forster Square|BRADFS|537969|-17530|Y
BDS|Bond Street|BONDST|515139|-1472|L
BDT|Bridlington|BRDLNGT|540841|-1987|Y
BDW|Bedwyn|BEDYN|513796|-15988|SW
BDY|Bredbury|BREDBRY|534232|-21105|NW
BEA|Bridge of Allan|BGOALAN|561566|-39572|S
BEB|Bebington|BEBNGTN|533577|-30036|NW
BEC|Beckenham Hill|BCKNHMH|514246|-160|L
BEE|Beeston|BESTON|529208|-12077|EM
BEF|Benfleet|BENFLET|515439|5617|SE
BEG|Beltring|BLTRNAB|512047|4035|SE
BEH|Bedworth|BEDWRTH|524793|-14674|WM
BEJ|Bedlington|BDLNTN|551405|-15687|NE
BEL|Beauly|BEAULY|574783|-44699|S
BEM|Bempton|BEMPTON|541277|-1805|Y
BEN|Bentham|BNTHAM|541155|-25107|Y
BEP|Bermuda Park|BERMPRK|525014|-14722|WM
BER|Bearley|BEARLEY|522444|-17503|WM
BES|Bescar Lane|BESCRLA|536239|-29146|NW
BET|Bethnal Green|BTHNLGR|515239|-596|L
BEU|Beaulieu Road|BLIEURD|508550|-15047|SW
BEV|Beverley|BEVERLY|538423|-4230|Y
BEX|Bexhill|BEXHILL|508410|4770|SE
BEY|Ben Rhydding|BNRHYDN|539257|-17974|Y
BFD|Brentford|BNTFORD|514875|-3097|L
BFE|Bere Ferrers|BEREFRS|504513|-41814|SW
BFF|Blaenau Ffestiniog|BLAENAU|529945|-39386|W
BFN|Byfleet & New Haw|BYFLANH|513498|-4814|SE
BFR|London Blackfriars|BLFR|515118|-1033|L
BGA|Brundall Gardens|BRUNDLG|526234|14184|EA
BGD|Bargoed|BARGOED|516923|-32297|W
BGE|Broad Green|BROADGR|534065|-28935|NW
BGG|Brigg|BRGG|535491|-4861|EM
BGH|Brighouse|BRHOUSE|536982|-17794|Y
BGI|Bargeddie|BRGDDIE|558513|-40738|S
BGL|Bugle|BUGLE|504003|-47921|SW
BGM|Bellingham|BELNGHM|514329|-193|L
BGN|Bridgend|BRGEND|515070|-35753|W
BGS|Bogston|BOGSTON|559370|-47114|S
BGV|Barking Riverside|BARKRIV|515198|1165|L
BGY|Balgray|BLGRY|557873|-43813|S
BHC|Balloch|BALLOCH|560029|-45835|S
BHD|Brithdir|BRITHDR|517103|-32287|W
BHG|Bathgate|BTHGATE|558972|-36361|S
BHI|Birmingham International|BHAMINT|524508|-17259|WM
BHK|Bush Hill Park|BHILLPK|516415|-692|L
BHM|Birmingham New Street|BHAMNWS|524778|-19002|WM
BHO|Blackhorse Road|BLCHSRD|515866|-412|L
BHR|Builth Road|BUILTHR|521693|-34270|W
BHS|Brockholes|BKHLS|535970|-17697|Y
BIA|Bishop Auckland|BSAUKLD|546572|-16777|NE
BIB|Bishop's Lydeard|BSPSLYD|510546|-31943|SW
BIC|Billericay|BILERCY|516289|4186|SE
BID|Bidston|BDSTON|534091|-30786|NW
BIF|Barrow-in-Furness|BAROW|541190|-32261|NW
BIG|Billingshurst|BILSHST|510152|-4503|SE
BIK|Birkbeck|BIRKBCK|514039|-557|L
BIL|Billingham|BLNGHM|546056|-12797|NE
BIN|Bingham|BINGHAM|529542|-9515|EM
BIO|Baillieston|BALISTN|558445|-41137|S
BIP|Bishopstone|BSSN|507801|828|SE
BIS|Bishops Stortford|BSHPSFD|518667|1649|SE
BIT|Bicester Village|BCSTRTN|518930|-11488|SE
BIW|Biggleswade|BIGLSWD|520847|-2612|SE
BIY|Bingley|BNGY|538486|-18373|Y
BKA|Bookham|BOOKHAM|512887|-3840|SE
BKC|Birkenhead Central|BRKNHDC|533883|-30208|NW
BKD|Blakedown|BLAKEDN|524064|-21769|WM
BKG|Barking|BARKING|515395|809|L
BKH|Blackheath|BLKHTH|514658|89|L
BKJ|Beckenham Junction|BCKNHMJ|514110|-258|L
BKL|Bickley|BICKLEY|514001|452|L
BKM|Berkhamsted|BERKHMD|517631|-5620|SE
BKN|Birkenhead North|BRKNHDN|534044|-30575|NW
BKO|Brookwood|BRKWOOD|513038|-6357|SE
BKP|Birkenhead Park|BRKNHDP|533974|-30391|NW
BKQ|Birkenhead Hamilton Square|HAMTSQ|533947|-30137|NW
BKR|Blackridge|BLKRDGE|558843|-37508|S
BKS|Bekesbourne|BEKSBRN|512614|11367|SE
BKT|Blake Street|BLKST|526049|-18449|WM
BKW|Berkswell|BKSWELL|523959|-16428|WM
BLA|Blair Atholl|BLARATH|567655|-38502|S
BLB|Battlesbridge|BTLSBDG|516248|5653|SE
BLD|Baildon|BAILDON|538502|-17536|Y
BLE|Bramley (West Yorks)|BRMLYSR|538053|-16372|Y
BLG|Bellgrove|BLGRVE|558567|-42244|S
BLH|Bellshill|BLSHL|558171|-40245|S
BLI|Blyth Bebside|BYBEB|551249|-15571|NE
BLK|Blackrod|BLRD|535915|-25695|NW
BLL|Bardon Mill|BRDNML|549745|-23465|NE
BLM|Belmont|BELM|513438|-1989|L
BLN|Blundellsands & Crosby|BLNDLAC|534877|-30399|NW
BLO|Blaydon|BLAYDON|549658|-17126|NE
BLP|Belper|BELPER|530238|-14825|EM
BLT|Blantyre|BLANTYR|557973|-40870|S
BLV|Belle Vue|BLLVUE|534624|-21805|NW
BLW|Bulwell|BULWELL|529997|-11962|EM
BLX|Bloxwich|BLOXWCH|526182|-20115|WM
BLY|Bletchley|BLTCHLY|519953|-7363|SE
BMB|Bamber Bridge|BMBRBDG|537269|-26608|NW
BMC|Bromley Cross|BRMCRSS|536140|-24109|NW
BMD|Brimsdown|BRIMSDN|516556|-308|L
BME|Broome|BROOME|524228|-28852|WM
BMF|Broomfleet|BRFT|537402|-6718|Y
BMG|Barming|BARMING|512849|4790|SE
BMH|Bournemouth|BOMO|507273|-18645|SW
BML|Bramhall|BMHL|533606|-21636|NW
BMN|Bromley North|BROMLYN|514083|170|L
BMO|Birmingham Moor Street|BHAMMRS|524791|-18925|WM
BMP|Brampton (Cumbria)|BRMPTNC|549324|-27029|NW
BMR|Bromborough Rake|BRMBRK|533299|-29895|NW
BMS|Bromley South|BROMLYS|514000|173|L
BMT|Bedminster|BDMNSTR|514401|-25941|SW
BMV|Bromsgrove|BRMSGRV|523206|-20498|WM
BMY|Bramley (Hants)|BMLY|513303|-10610|SW
BNA|Burnage|BAGE|534212|-22157|NW
BNC|Burnley Central|BURNLYC|537935|-22450|NW
BND|Brandon|BNDON|524540|6247|EA
BNE|Bourne End|BORNEND|515771|-7105|SE
BNF|Briton Ferry|BRITFRY|516379|-38193|W
BNG|Bangor (Gwynedd)|BANGOR|532223|-41359|W
BNH|Barnehurst|BRNHRST|514650|1596|L
BNI|Barnes Bridge|BNSBDGE|514720|-2526|L
BNL|Barnhill|BNHL|558775|-42230|S
BNM|Burnham (Berks)|BNHAM|515235|-6464|SE
BNP|Barnstaple|BRNSTPL|510740|-40631|SW
BNR|Brockley Whins|BRWHINS|549595|-14614|NE
BNS|Barnes|BARNES|514671|-2422|L
BNT|Brinnington|BRNGTN|534321|-21351|NW
BNV|Banavie|BANAVIE|568433|-50954|S
BNW|Bootle New Strand|BOOTLNS|534534|-29947|NW
BNY|Barnsley|BNSLY|535543|-14772|Y
BOA|Bradford-on-Avon|BRDFDOA|513449|-22523|SW
BOC|Bootle (Cumbria)|BOOTLE|542913|-33939|NW
BOD|Bodmin Parkway|BODMNPW|504459|-46629|SW
BOE|Botley|BOTLEY|509165|-12592|SW
BOG|Bognor Regis|BOGNORR|507866|-6762|SE
BOH|Bosham|BOSHAM|508427|-8474|SE
BOM|Bromborough|BRMB|533218|-29869|NW
BON|Bolton|BOLTON|535741|-24258|NW
BOP|Bowes Park|BOWESPK|516070|-1206|L
BOR|Bodorgan|BODORGN|532043|-44180|W
BOT|Bootle Oriel Road|BOOTLOR|534466|-29957|NW
BOW|Bow Street|BOWSTRT|524399|-40304|W
BPA|Beaulieu Park|BEULYPK|517581|5183|SW
BPB|Blackpool Pleasure Beach|BLCKPB|537880|-30539|NW
BPK|Brookmans Park|BRKMNPK|517211|-2045|SE
BPN|Blackpool North|BLCKPLN|538219|-30493|NW
BPS|Blackpool South|BLCKS|537987|-30489|NW
BPT|Bishopton|BISHPTN|559023|-45005|S
BPW|Bristol Parkway|BRSTPWY|515138|-25422|SW
BRA|Brora|BRORA|580130|-38523|S
BRC|Breich|BREICH|558273|-36681|S
BRE|Brentwood|BRTWOOD|516136|2996|SE
BRF|Brierfield|BRIERFL|538240|-22365|NW
BRG|Borough Green & Wrotham|BORWGAW|512932|3062|SE
BRH|Borth|BORTH|524910|-40502|W
BRI|Bristol Temple Meads|BRSTLTM|514491|-25813|SW
BRK|Berwick (Sussex)|BERWICK|508404|1660|SE
BRL|Barrhill|BRRHL|550970|-47818|S
BRM|Barmouth|BRMOUTH|527229|-40566|W
BRN|Bearsden|BSDN|559171|-43320|S
BRO|Bridge of Orchy|BOORCHY|565159|-47630|S
BRP|Brampton (Suffolk)|BRAMPTN|523954|15438|EA
BRR|Barrhead|BRHD|558038|-43973|S
BRS|Berrylands|BRLANDS|513990|-2807|L
BRT|Barlaston|BARLSTN|529429|-21681|WM
BRU|Bruton|BRUTON|511116|-24471|SW
BRV|Bournville|BOURNVL|524270|-19264|WM
BRW|Brunswick|BNWK|533832|-29761|NW
BRX|Brixton|BRIXTON|514633|-1142|L
BRY|Barry|BARRY|513968|-32850|W
BSB|Bleasby|BLEASBY|530414|-9437|EM
BSC|Bescot Stadium|BSCTSTA|525631|-19911|WM
BSD|Bearsted|BSTD|512758|5776|SE
BSE|Bury St Edmunds|BSTEDMS|522538|7133|EA
BSH|Bushey|BUSHEY|516456|-3847|SE
BSI|Balmossie|BALMOSS|564746|-28390|S
BSJ|Bedford St Johns|BESJOHN|521295|-4675|SE
BSK|Basingstoke|BSNGSTK|512684|-10873|SW
BSL|Beasdale|BEASDAL|568996|-57638|S
BSM|Branksome|BRANKSM|507270|-19198|SW
BSN|Boston|BOSTON|529781|-310|EM
BSO|Basildon|BASILDN|515681|4568|SE
BSP|Brondesbury Park|BRBYPK|515407|-2101|L
BSR|Broadstairs|BRSR|513607|14336|SE
BSS|Barassie|BARASIE|555611|-46511|S
BSU|Brunstane|BRUSTAN|559425|-31010|S
BSV|Buckshaw Parkway|CHORBUK|536733|-26608|NW
BSW|Birmingham Snow Hill|BHAMSNH|524834|-18991|WM
BSY|Brondesbury|BRBY|515452|-2023|L
BTB|Barnetby|BNTBY|535751|-4097|EM
BTD|Bolton-Upon-Dearne|BLTNODR|535189|-13115|Y
BTE|Bitterne|BITERNE|509182|-13770|SW
BTF|Bottesford|BOTESFD|529446|-7948|EM
BTG|Barnt Green|BGRN|523611|-19925|WM
BTH|Bath Spa|BATHSPA|513777|-23570|SW
BTL|Batley|BATLEY|537099|-16230|Y
BTN|Brighton|BRGHTN|508290|-1413|SE
BTO|Betchworth|BTCHWTH|512482|-2670|SE
BTP|Braintree Freeport|BRAINFP|518694|5684|SE
BTR|Braintree|BRAINTR|518754|5567|SE
BTS|Burntisland|BISLND|560571|-32332|S
BTT|Battersby|BTRSBY|544577|-10930|Y
BTY|Bentley (Hants)|BNTEY|511812|-8681|SW
BUB|Burnley Barracks|BURNLYB|537909|-22581|NW
BUC|Buckenham|BUCKNHM|525977|14703|EA
BUD|Burneside (Cumbria)|BNSD|543550|-27667|NW
BUE|Bures|BURES|519712|7691|SE
BUG|Burgess Hill|BURGESH|509537|-1274|SE
BUH|Brough|BROUGH|537270|-5787|Y
BUI|Burnside (Strathclyde)|BRSDE|558169|-42024|S
BUJ|Burton Joyce|BRTJYC|529834|-10409|EM
BUK|Bucknell|BKNELL|523574|-29474|WM
BUL|Butlers Lane|BTLRSLA|525925|-18380|WM
BUN|Butetown|BUTETWN|514730|-31707|W
BUO|Bursledon|BURSLDN|508837|-13050|SW
BUS|Busby|BUSBY|557803|-42622|S
BUT|Burton-on-Trent|BURTNOT|528058|-16425|WM
BUU|Burnham-on-Crouch|BRNMONC|516337|8140|SE
BUW|Burley-in-Wharfedale|BURLYIW|539082|-17534|Y
BUX|Buxton|BUXTON|532607|-19129|EM
BUY|Burley Park|BRLEYPK|538120|-15778|Y
BVD|Belvedere|BELVEDR|514921|1523|L
BWB|Bow Brickhill|BOWBRKH|520043|-6961|SE
BWD|Birchwood|BIRCHWD|534127|-25253|NW
BWG|Bowling|BOWLING|559311|-44938|S
BWK|Berwick-upon-Tweed|BRWCKUT|557743|-20110|NE
BWN|Bloxwich North|BLOXN|526254|-20177|WM
BWO|Bricket Wood|BCWD|517054|-3591|SE
BWS|Barrow upon Soar|BAROWOS|527493|-11448|EM
BWT|Bridgwater|BRDGWTR|511279|-29904|SW
BXB|Broxbourne|BROXBRN|517469|-111|SE
BXD|Buxted|BXTD|509900|1314|SE
BXH|Bexleyheath|BXLYHTH|514635|1337|L
BXW|Box Hill & Westhumble|BOXHAWH|512540|-3285|SE
BXY|Bexley|BEXLEY|514402|1479|L
BYA|Berney Arms|BRNYARM|525898|16304|EA
BYB|Blythe Bridge|BLYBDGE|529681|-20670|WM
BYC|Betws-y-Coed|BETSYCD|530921|-38009|W
BYD|Barry Docks|BARRYDK|514024|-32607|W
BYE|Bynea|BYNEA|516720|-40989|W
BYF|Broughty Ferry|BRFRY|564672|-28732|S
BYI|Barry Island|BARRYIS|513924|-32734|W
BYK|Bentley (S Yorks)|BTLYSY|535439|-11509|Y
BYL|Barry Links|BRRYLNK|564931|-27454|S
BYM|Burnley Manchester Road|BURNMR|537850|-22489|NW
BYN|Bryn|BRYN|534999|-26472|NW
BYS|Braystones|BRYSTNS|544394|-35418|NW
CAA|Coventry Arena|COVAREN|524477|-14941|WM
CAC|Caldercruix|CLDRCRX|558879|-38877|S
CAD|Cadoxton|CADOXTN|514123|-32489|W
CAG|Carrbridge|CARRBDG|572795|-38282|S
CAK|Cark|CARK|541780|-29741|NW
CAM|Camberley|CMBLEY|513363|-7443|SE
CAN|Carnoustie|CNST|565006|-27066|S
CAO|Cannock|CNCK|526862|-20221|WM
CAR|Carlisle|CARLILE|548907|-29332|NW
CAS|Castleton (Manchester)|CSTL|535918|-21782|NW
CAT|Caterham|CATERHM|512821|-783|SE
CAU|Causeland|CAUSLND|504057|-44664|SW
CAY|Carntyne|CNTY|558549|-41786|S
CBB|Carbis Bay|CARBISB|501970|-54633|SW
CBC|Coatbridge Central|COATBDC|558625|-40319|S
CBD|Conon Bridge|CONONBR|575618|-44404|S
CBE|Canterbury East|CNTBE|512743|10760|SE
CBG|Cambridge|CAMBDGE|521941|1375|EA
CBH|Cambridge Heath (London)|CAMHTH|515320|-573|L
CBK|Cranbrook|CBRK|507501|-34204|SW
CBL|Cambuslang|CMBSLNG|558196|-41730|S
CBN|Camborne|CBORNE|502104|-52974|SW
CBP|Castle Bar Park|CBARPAR|515229|-3315|L
CBR|Cooksbridge|COKSBDG|509038|-92|SE
CBS|Coatbridge Sunnyside|COATBDS|558668|-40283|S
CBW|Canterbury West|CNTBW|512843|10753|SE
CBX|Cameron Bridge|CMRNBDG|561903|-30473|S
CBY|Charlbury|CHBURY|518724|-14897|SE
CCC|Criccieth|CRICCTH|529184|-42375|W
CCH|Chichester|CHCHSTR|508321|-7817|SE
CCT|Cathcart|CCRT|558177|-42605|S
CDB|Cardiff Bay|CARDFBR|514671|-31664|W
CDD|Cardenden|CDND|561413|-32616|S
CDF|Cardiff Central|CRDFCEN|514760|-31793|W
CDI|Crediton|CREDITN|507833|-36468|SW
CDN|Coulsdon Town|COLSTWN|513220|-1345|L
CDO|Cardonald|CDNL|558526|-43407|S
CDQ|Cardiff Queen Street|CARDFQS|514820|-31702|W
CDR|Cardross|CDRS|559604|-46531|S
CDS|Coulsdon South|COLSDNS|513158|-1379|L
CDT|Caldicot|CDCOT|515848|-27606|W
CDU|Cam & Dursley|DURSLEY|517176|-23591|SW
CDY|Cartsdyke|CRTSDYK|559422|-47316|S
CEA|Cleland|CLELAND|558046|-39102|S
CED|Cheddington|CHDNGTN|518579|-6622|SE
CEF|Chapel-en-le-Frith|CHEF|533122|-19188|EM
CEH|Coleshill Parkway|COLESHL|525165|-17082|WM
CEL|Chelford|CHELFD|532703|-22806|NW
CES|Cressing|CRESING|518523|5780|SE
CET|Colchester Town|CLCHRTN|518865|9048|SE
CEY|Cononley|CONONLY|539176|-20121|Y
CFB|Catford Bridge|CATFBDG|514447|-248|L
CFD|Castleford|CASTLFD|537241|-13547|Y
CFF|Croftfoot|CFFT|558183|-42283|S
CFH|Chafford Hundred|CHADHDD|514856|2874|SE
CFL|Crossflatts|CFLATTS|538585|-18449|Y
CFN|Clifton Down|CLFDOWN|514645|-26117|SW
CFO|Chalfont & Latimer|CHLFNAL|516681|-5605|SE
CFR|Chandlers Ford|CSFD|509837|-13852|SW
CFT|Crofton Park|CFPK|514552|-365|L
CGD|Craigendoran|CRGDRN|559948|-47112|S
CGM|Cottingham|CTTGHM|537816|-4064|Y
CGN|Cogan|COGAN|514460|-31891|W
CGW|Caergwrle|CAERGWL|531079|-30329|W
CHC|Charing Cross (Glasgow)|CHRNGXG|558647|-42698|S
CHD|Chesterfield|CHFD|532382|-14201|EM
CHE|Cheam|CHEAM|513555|-2142|L
CHF|Church Fenton|CHFN|538266|-12276|Y
CHG|Charing (Kent)|CRNG|512081|7903|SE
CHH|Christs Hospital|CHRSTSH|510507|-3636|SE
CHI|Chingford|CHINGFD|516331|99|L
CHK|Chiswick|CHISWCK|514811|-2678|L
CHL|Chilworth|CHLWTH|512152|-5248|SE
CHM|Chelmsford|CHLMSFD|517364|4686|SE
CHN|Cheshunt|CHESHNT|517029|-240|SE
CHO|Cholsey|CHOLSEY|515702|-11580|SE
CHP|Chipstead|CHSD|513093|-1695|SE
CHR|Christchurch|CHRISTC|507382|-17845|SW
CHT|Chathill|CHHL|555367|-17064|NE
CHU|Cheadle Hulme|CHDH|533759|-21883|NW
CHW|Chalkwell|CHLKWEL|515387|6706|SE
CHX|London Charing Cross|CHRX|515080|-1248|L
CHY|Chertsey|CHTSEY|513871|-5093|SE
CIL|Chilham|CLMN|512446|9759|SE
CIM|Cilmeri|CILMERY|521505|-34565|W
CIR|Caledonian Road & Barnsbury|CLDNNRB|515430|-1167|L
CIT|Chislehurst|CHSLHRS|514056|574|L
CKH|Corkerhill|CKHL|558375|-43343|S
CKL|Corkickle|CRCK|545417|-35822|NW
CKN|Crewkerne|CRKRN|508735|-27785|SW
CKS|Clarkston|CLRKSTN|557893|-42756|S
CKT|Crookston|CROKSTN|558423|-43647|S
CKY|Crosskeys|CRSKEYS|516209|-31262|W
CLA|Clandon|CLANDON|512640|-5028|SE
CLC|Castle Cary|CCARY|510998|-25228|SW
CLD|Chelsfield|CHLSFLD|513563|1091|L
CLE|Cleethorpes|CLTHRPS|535619|-292|EM
CLG|Claygate|CLYGATE|513612|-3482|SE
CLH|Clitheroe|CLITHRO|538735|-23943|NW
CLI|Clifton (Manchester)|CLTN|535225|-23147|NW
CLJ|Clapham Junction|CLPHMJC|514642|-1703|L
CLK|Clock House|CLOCKHS|514086|-407|L
CLL|Collington|CTNG|508393|4579|SE
CLM|Collingham|CLHM|531441|-7504|EM
CLN|Chapeltown|CHPLTWN|534623|-14663|Y
CLP|Clapham High Street|CLPHHS|514655|-1325|L
CLR|Clarbeston Road|CLARBRD|518517|-48835|W
CLS|Chester-le-Street|CLST|548546|-15780|NE
CLT|Clacton-on-Sea|CLACTON|517940|11541|SE
CLU|Carluke|CRLK|557313|-38489|S
CLV|Claverdon|CLAVRDN|522771|-16966|WM
CLW|Chorleywood|CHRW|516542|-5183|SE
CLY|Chinley|CHNLY|533403|-19439|EM
CMB|Cambridge North|CAMBNTH|522245|1585|EA
CMD|Camden Road|CMDNRD|515418|-1387|L
CME|Combe (Oxon)|COMBE|518326|-13941|SE
CMF|Cromford|CROMFD|531129|-15492|EM
CMH|Cwmbach|CMBH|517019|-34137|W
CML|Carmyle|CARMYLE|558343|-41582|S
CMN|Carmarthen|CMTHN|518534|-43060|W
CMO|Camelon|CAMELON|560061|-38176|S
CMR|Cromer|CMER|529301|12928|EA
CMS|Cambridge South|CAMBSTH|521742|1315|EA
CMY|Crossmyloof|CRSMYLF|558339|-42843|S
CNE|Colne|COLNE|538547|-21819|NW
CNF|Carnforth|CRNF|541297|-27712|NW
CNG|Congleton|CONGLTN|531579|-21926|NW
CNL|Canley|CANLEY|523992|-15476|WM
CNM|Cheltenham Spa|CHLTNHM|518974|-20996|SW
CNN|Canonbury|CNNB|515487|-922|L
CNO|Chetnole|CHETNOL|508664|-25729|SW
CNP|Conway Park|BRKNCPK|533934|-30227|NW
CNR|Crianlarich|CRNLRCH|563905|-46184|S
CNS|Conisbrough|CONBRGH|534893|-12343|Y
CNW|Conwy|CONWY|532801|-38305|W
CNY|Cantley|CNTLEY|525787|15134|EA
COA|Coatdyke|COATDYK|558643|-40050|S
COB|Cooden Beach|CODNBCH|508334|4269|SE
COE|Coombe Junction Halt|COOMBE|504459|-44819|SW
COH|Crowborough|CBGH|510464|1880|SE
COI|Crosshill|CROSSHL|558333|-42568|S
COL|Colchester|CLCHSTR|519007|8926|SE
COM|Commondale|COMONDL|544813|-9751|Y
CON|Connel Ferry|CONNELF|564524|-53854|S
COO|Cookham|COOKHAM|515575|-7221|SE
COP|Copplestone|COPLSTN|508145|-37516|SW
COR|Corby|CORBY|524889|-6883|EM
COS|Cosford|COSFORD|526448|-23003|WM
COT|Cottingley|COTNGLY|537678|-15877|Y
COV|Coventry|COVNTRY|524008|-15135|WM
COW|Cowdenbeath|CWDNBTH|561121|-33432|S
COY|Coryton|CORYTON|515204|-32318|W
CPA|Corpach|CORPACH|568428|-51220|S
CPH|Caerphilly|CRPHLY|515716|-32185|W
CPK|Carpenders Park|CRPNDPK|516284|-3859|SE
CPM|Chippenham|CHIPNHM|514625|-21154|SW
CPN|Chapelton (Devon)|CHAPLTN|510165|-40247|SW
CPT|Clapton|CLAPTON|515616|-570|L
CPU|Capenhurst|CPNHRST|532602|-29423|NW
CPW|Chepstow|CHEPSTW|516402|-26719|W
CPY|Clapham (N Yorks)|CLPM|541054|-24104|Y
CRA|Cradley Heath|CRADLYH|524697|-20905|WM
CRB|Corbridge|CRBG|549663|-20184|NE
CRD|Chester Road|CHSRD|525356|-18325|WM
CRE|Crewe|CREWE|530896|-24330|NW
CRF|Carfin|CARFIN|558073|-39563|S
CRG|Cross Gates|CSGT|538049|-14516|Y
CRH|Crouch Hill|CROUCHH|515713|-1171|L
CRI|Cricklewood|CRKLWD|515585|-2127|L
CRK|Chirk|CHIRK|529331|-30656|W
CRL|Chorley|CHORLEY|536525|-26268|NW
CRM|Cramlington|CRMLNGT|550878|-15986|NE
CRN|Crowthorne|CRWTHRN|513667|-8193|SE
CRO|Croy|CROY|559557|-40360|S
CRR|Corrour|CORROUR|567602|-46906|S
CRS|Carstairs|CRSTRS|556910|-36685|S
CRT|Chartham|CHARTHM|512573|10180|SE
CRV|Craven Arms|CRAVENA|524425|-28374|WM
CRW|Crawley|CRAWLEY|511122|-1867|SE
CRY|Crayford|CRFD|514483|1789|L
CSA|Cosham|COSHAM|508419|-10673|SW
CSB|Carshalton Beeches|CRSHLTB|513574|-1698|L
CSD|Cobham & Stoke d'Abernon|CBHMSDA|513181|-3893|SE
CSG|Cressington|CRSNGTN|533587|-29120|NW
CSH|Carshalton|CRSHLTN|513685|-1664|L
CSK|Calstock|CALSTCK|504978|-42090|SW
CSL|Codsall|CODSALL|526273|-22018|WM
CSM|Castleton Moor|CTNM|544671|-9466|Y
CSN|Chessington North|CHSSN|513640|-3007|L
CSO|Croston|CROT|536676|-27777|NW
CSR|Chassen Road|CHASNRD|534462|-23682|NW
CSS|Chessington South|CHSSS|513566|-3082|L
CST|London Cannon Street|CANONST|515114|-903|L
CSW|Chestfield & Swalecliffe|CHSW|513602|10669|SE
CSY|Coseley|COSELEY|525451|-20858|WM
CTE|Chatelherault|CHTLRT|557652|-40047|S
CTF|Catford|CATFORD|514444|-263|L
CTH|Chadwell Heath|CHDWLHT|515680|1290|L
CTK|City Thameslink|CTMSLNK|515139|-1036|L
CTL|Cattal|CATTAL|539974|-13205|Y
CTM|Chatham|CHATHAM|513804|5212|SE
CTN|Charlton|CRLN|514868|313|L
CTO|Carlton|CRTN|529651|-10787|EM
CTR|Chester|CHST|531967|-28796|NW
CTT|Church Stretton|CSTR|525374|-28037|WM
CTW|Church & Oswaldtwistle|CHOS|537505|-23912|NW
CUA|Culrain|CULRAIN|579195|-44043|S
CUB|Cumbernauld|CMBRNLD|559420|-39803|S
CUD|Cuddington|CUDNGTN|532399|-25993|NW
CUF|Cuffley|CUFFLEY|517087|-1098|SE
CUH|Curriehill|CURRIEH|559006|-33188|S
CUM|Culham|CULHAM|516538|-12365|SE
CUP|Cupar|CUPAR|563170|-30088|S
CUS|Custom House|CUSTMHS|515094|277|L
CUW|Clunderwen|CLYNDRW|518405|-47318|W
CUX|Cuxton|CXTN|513739|4617|SE
CWB|Colwyn Bay|CBAY|532964|-37254|W
CWC|Chappel & Wakes Colne|CHPWKSC|519259|7585|SE
CWD|Creswell (Derbys)|CRWLL|532641|-12164|EM
CWE|Crowle|CROWLE|535897|-8174|EM
CWH|Crews Hill|CRHL|516845|-1069|L
CWL|Colwall|CLWALL|520799|-23570|WM
CWM|Cwmbran|CWMBRAN|516566|-30162|W
CWN|Cowden|COWDEN|511556|1100|SE
CWS|Caersws|CARSWS|525161|-34325|W
CWU|Crowhurst|CRWHRST|508886|5013|SE
CWX|Canary Wharf|CANWHRF|515062|-188|L
CYB|Cefn-y-Bedd|CEFNYBD|530988|-30311|W
CYK|Clydebank|CLYBANK|559007|-44044|S
CYN|Cynghordy|CYNGHRD|520515|-37482|W
CYP|Crystal Palace|CRYSTLP|514181|-726|L
CYS|Cathays|CATHAYS|514889|-31787|W
CYT|Cherry Tree|CHTR|537329|-25184|NW
DAG|Dalgety Bay|DALGETY|560421|-33677|S
DAK|Dalmarnock|DLMRNOK|558421|-42177|S
DAL|Dalmally|DLMALLY|564012|-49836|S
DAM|Dalmeny|DLMY|559863|-33816|S
DAN|Darnall|DARNALL|533846|-14126|Y
DAR|Darlington|DLTN|545204|-15473|NE
DAS|Darlaston|DRLSTN|525759|-20205|WM
DAT|Datchet|DATCHET|514831|-5794|SE
DBC|Dumbarton Central|DMBRTNC|559467|-45669|S
DBD|Denby Dale|DNDL|535726|-16632|Y
DBE|Dumbarton East|DMBRTNE|559422|-45541|S
DBG|Mottisfont & Dunbridge|MOTFONT|510339|-15471|SW
DBL|Dunblane|DUNANE|561859|-39655|S
DBR|Derby Road (Ipswich)|DERBYRD|520506|11826|EA
DBY|Derby|DRBY|529165|-14634|EM
DCG|Duncraig|DUNCRAG|573370|-56371|S
DCH|Dorchester South|DRCHS|507093|-24372|SW
DCT|Danescourt|DANESCT|515005|-32339|W
DCW|Dorchester West|DRCHW|507110|-24425|SW
DDG|Dorridge|DORIDGE|523721|-17529|WM
DDK|Dagenham Dock|DGNHMDC|515261|1461|L
DDP|Dudley Port|DUDLPT|525247|-20495|WM
DEA|Deal|DEAL|512230|13988|SE
DEE|Dundee|DUNDETB|564565|-29712|S
DEN|Dean|DEAN|510425|-16349|SW
DEP|Deptford|DEPTFD|514788|-263|L
DEW|Dewsbury|DWBY|536921|-16331|Y
DFD|Dartford|DARTFD|514474|2192|SE
DFE|Dunfermline Town|DNFRMLE|560682|-34525|S
DFI|Duffield|DUFIELD|529884|-14860|EM
DFL|Dunfermline Queen Margaret|DNFRMQM|560806|-34215|S
DFR|Drumfrochar|DRMFCHR|559412|-47748|S
DGC|Denham Golf Club|DENHMGC|515806|-5178|SE
DGL|Dingle Road|DGLROAD|514401|-31806|W
DGT|Deansgate|MNCRDGT|534742|-22511|NW
DGY|Deganwy|DEGANWY|532947|-38334|W
DHM|Durham|DRHM|547794|-15818|NE
DHN|Deighton|DEIGHTN|536685|-17519|Y
DID|Didcot Parkway|DIDCOTP|516110|-12429|SE
DIG|Digby & Sowton|DIGBY|507140|-34736|SW
DIN|Dingwall|DINGWAL|575942|-44222|S
DIS|Diss|DISS|523737|11237|EA
DKD|Dunkeld & Birnam|DUNKELD|565571|-35784|S
DKG|Dorking|DORKING|512409|-3243|SE
DKT|Dorking West|DRKGW|512362|-3400|SE
DLG|Dolgarrog|DOLGARG|531863|-38226|W
DLH|Doleham|DOLEHAM|509186|6100|SE
DLJ|Dalston Junction|DALS|515461|-751|L
DLK|Dalston Kingsland|DALSKLD|515481|-757|L
DLM|Delamere|DELAMER|532288|-26666|NW
DLR|Dalreoch|DLREOCH|559474|-45779|S
DLS|Dalston (Cumbria)|DALSTON|548462|-29889|NW
DLT|Dalton|DALTON|541542|-31790|NW
DLW|Dalwhinnie|DALWHIN|569352|-42462|S
DLY|Dalry|DALRY|557062|-47111|S
DMC|Drumchapel|DRMCHPL|559048|-43629|S
DMF|Dumfries|DUMFRES|550726|-36043|S
DMG|Dinas (Rhondda)|DINASR|516178|-34375|W
DMH|Dilton Marsh|DILTONM|512490|-22079|SW
DMK|Denmark Hill|DENMRKH|514682|-894|L
DMP|Dumpton Park|DUMPTNP|513457|14258|SE
DMR|Dalmuir|DALMUIR|559119|-44267|S
DMS|Dormans|DORMANS|511558|-43|SE
DMY|Drumry|DRUMRY|559046|-43855|S
DND|Dinsdale|DINSDAL|545147|-14671|NE
DNG|Dunton Green|DTNG|512965|1709|SE
DNL|Dunlop|DNLP|557119|-45324|S
DNM|Denham|DENHAM|515788|-4974|SE
DNO|Dunrobin Castle|DNROBIN|579855|-39489|S
DNS|Dinas Powys|DINASP|514317|-32184|W
DNT|Dent|DENT|542824|-23636|NW
DNY|Danby|DANBY|544662|-9110|Y
DOC|Dockyard (Plymouth)|DOCKYDP|503822|-41759|SW
DOD|Dodworth|DODWRTH|535443|-15317|Y
DOL|Dolau|DOLAU|522954|-32636|W
DON|Doncaster|DONC|535221|-11398|Y
DOR|Dore & Totley|DORE|533276|-15153|Y
DOT|Dunston|DNSN|549501|-16420|NE
DOW|Downham Market|DOWNHAM|526041|3657|EA
DPD|Dorking Deepdene|DEPDENE|512388|-3246|SE
DPT|Devonport|DEVNPRT|503785|-41707|SW
DRF|Driffield|DRIFILD|540015|-4347|Y
DRG|Drayton Green|DRAYGRN|515166|-3302|L
DRI|Drigg|DRIGG|543770|-34434|NW
DRM|Drem|DREMJ|560051|-27860|S
DRN|Duirinish|DUIRNSH|573200|-56913|S
DRO|Dronfield|DRONFLD|533014|-14688|EM
DRT|Darton|DRTN|535884|-15317|Y
DRU|Drumgelloch|DRMGLCH|558674|-39489|S
DSL|Disley|DISLEY|533582|-20425|NW
DSM|Darsham|DARSHAM|522730|15235|EA
DST|Duke Street|DUKEST|558584|-42130|S
DSY|Daisy Hill|DAISYH|535395|-25159|NW
DTG|Dinting|DNTG|534493|-19703|EM
DTN|Denton|DNTON|534569|-21317|NW
DTW|Droitwich Spa|DRTWCHS|522682|-21584|WM
DUD|Duddeston|DUDESTN|524884|-18714|WM
DUL|Dullingham|DULNGHM|522017|3667|EA
DUM|Dumbreck|DUMBRCK|558446|-43012|S
DUN|Dunbar|DUNBAR|559983|-25133|S
DUR|Durrington-on-Sea|DRNGTOS|508175|-4115|SE
DVC|Dovercourt|DOVRCRT|519387|12806|SE
DVH|Dove Holes|DVHL|533000|-18898|EM
DVN|Davenport|DAVNPRT|533909|-21530|NW
DVP|Dover Priory|DOVERP|511257|13053|SE
DVY|Dovey Junction|DOVYJN|525644|-39239|W
DWD|Dolwyddelan|DLWYDLN|530520|-38851|W
DWL|Dawlish|DAWLISH|505808|-34646|SW
DWN|Darwen|DARWEN|536980|-24649|NW
DWW|Dawlish Warren|DAWLSHW|505987|-34436|SW
DYC|Dyce|DYCE|572056|-21923|S
DYF|Dyffryn Ardudwy|DYFRYNA|527889|-41046|W
DYP|Drayton Park|DRYP|515528|-1055|L
DZY|Danzey|DANZEY|523248|-18209|WM
EAD|Earlsfield|ERLFLD|514423|-1877|L
EAG|Eaglescliffe|EGLSCLF|545294|-13494|NE
EAL|Ealing Broadway|EALINGB|515148|-3018|L
EAR|Earley|ERLY|514411|-9180|SE
EBA|Euxton Balshaw Lane|EUXT|536605|-26720|NW
EBB|Ebbw Vale Town|EBWVTN|517767|-32026|W
EBD|Ebbsfleet International|EBSFDOM|514430|3209|SE
EBK|Eastbrook|EASTBRK|514376|-32061|W
EBL|East Boldon|EBOLDON|549464|-14203|NE
EBN|Eastbourne|EBOURNE|507694|2812|SE
EBR|Edenbridge|EDNB|512084|606|SE
EBT|Edenbridge Town|EDNT|512001|672|SE
EBV|Ebbw Vale Parkway|EBWVPWY|517571|-31961|W
ECC|Eccles|ECCLES|534854|-23345|NW
ECL|Eccleston Park|ECPK|534308|-27800|NW
ECP|Energlyn & Churchill Park|ERGNCHP|515832|-32288|W
ECR|East Croydon|ECROYDN|513755|-928|L
ECS|Eccles Road|ECLR|524709|9699|EA
EDB|Edinburgh|EDINBUR|559524|-31882|S
EDG|Edge Hill|EDGH|534026|-29465|NW
EDL|Edale|EDALE|533650|-18166|EM
EDN|Eden Park|EDPK|513901|-264|L
EDP|Edinburgh Park|EDINPRK|559276|-33077|S
EDR|Edmonton Green|EDMNGRN|516249|-611|L
EDW|East Dulwich|EDULWCH|514615|-806|L
EDY|East Didsbury|EDIDBRY|534093|-22220|NW
EFF|Effingham Junction|EFNGHMJ|512915|-4200|SE
EFL|East Farleigh|EFARLGH|512552|4847|SE
EGF|East Garforth|EGRFRTH|537920|-13705|Y
EGG|Eggesford|EGGESFD|508877|-38747|SW
EGH|Egham|EGHAM|514296|-5465|SE
EGN|Eastrington|ESTRNGT|537552|-7876|Y
EGR|East Grinstead|EGRNSTD|511263|-179|SE
EGT|Egton|EGTON|544375|-7615|Y
EGY|Edinburgh Gateway|EDINGWY|559409|-33203|S
EKB|Eskbank|ESKBANK|558818|-30831|S
EKL|East Kilbride|EKILBRD|557660|-41802|S
ELD|Earlswood (Surrey)|EARLSWD|512273|-1708|SE
ELE|Elmers End|ELMERSE|513985|-496|L
ELG|Elgin|ELGIN|576429|-33112|S
ELO|Elton & Orston|ELTON|529521|-8555|EM
ELP|Ellesmere Port|ELSMPRT|532822|-28964|NW
ELR|Elsecar|ELSC|534987|-14274|Y
ELS|Elstree & Borehamwood|ELTR|516531|-2801|SE
ELT|East Linton|ELINTN|559856|-26579|S
ELW|Eltham|ELTHAM|514556|525|L
ELY|Ely|ELYY|523912|2668|EA
EMD|East Midlands Parkway|EMPKWAY|528625|-12632|EM
EML|East Malling|EMALING|512858|4393|SE
EMP|Emerson Park|EMRSPKH|515686|2201|L
EMS|Emsworth|EMSWTH|508516|-9384|SW
ENC|Enfield Chase|ENFC|516533|-907|L
ENF|Enfield Town|ENFLDTN|516520|-793|L
ENL|Enfield Lock|ENFLDLK|516709|-285|L
ENT|Entwistle|ENTWISL|536560|-24145|NW
EPD|Epsom Downs|EPSDNS|513237|-2390|SE
EPH|Elephant & Castle|ELPHNAC|514940|-987|L
EPS|Epsom|EPSM|513344|-2688|SE
ERA|Eastham Rake|ESTHRAK|533075|-29811|NW
ERD|Erdington|ERDNGTN|525283|-18395|WM
ERH|Erith|ERITH|514817|1751|L
ERI|Eridge|ERIDGE|510890|2014|SE
ERL|Earlestown|ERLSTWN|534511|-26377|NW
ESD|Elmstead Woods|ELMW|514171|443|L
ESH|Esher|ESHER|513799|-3533|SE
ESL|Eastleigh|ELGH|509693|-13501|SW
ESM|Elsenham|ELSENHM|519205|2281|SE
EST|Easterhouse|ESHS|558598|-41072|S
ESW|Elmswell|ELMSWEL|522380|9126|EA
ETC|Etchingham|ETCHNGM|510105|4424|SE
ETL|East Tilbury|ETILBRY|514848|4129|SE
EUS|London Euston|EUSTON|515281|-1339|L
EVE|Evesham|EVESHAM|520984|-19473|WM
EWD|Earlswood (West Midlands)|ELWD|523666|-18612|WM
EWE|Ewell East|EWELLE|513453|-2415|SE
EWR|East Worthing|EWRTHNG|508216|-3549|SE
EWW|Ewell West|EWELW|513500|-2570|SE
EXC|Exeter Central|EXETERC|507265|-35333|SW
EXD|Exeter St Davids|EXETRSD|507293|-35433|SW
EXG|Exhibition Centre (Glasgow)|EXHIBTC|558616|-42836|S
EXM|Exmouth|EXMOUTH|506216|-34150|SW
EXN|Exton|EXTON|506683|-34441|SW
EXR|Essex Road|ESSEXRD|515407|-963|L
EXT|Exeter St Thomas|EXETRST|507171|-35388|SW
EYN|Eynsford|EYNSFD|513627|2044|SE
FAL|Falmouth Docks|FALMTHD|501507|-50560|SW
FAV|Faversham|FAVRSHM|513117|8910|SE
FAZ|Fazakerley|FAZKRLY|534691|-29367|NW
FBY|Formby|FORMBY|535535|-30709|NW
FCN|Falconwood|FALCNWD|514592|793|L
FDX|Farringdon (Elizabeth line)|FRNDXR|515202|-1049|L
FEA|Featherstone|FTHRSTN|536791|-13584|Y
FEL|Feltham|FELTHAM|514479|-4098|L
FEN|Fenny Stratford|FSTR|520001|-7160|SE
FER|Fernhill|FERNHIL|516865|-33959|W
FFA|Ffairfach|FFAIRFC|518725|-39929|W
FFD|Freshford|FRESHFD|513420|-23010|SW
FGH|Fishguard Harbour|FGDHBR|520115|-49856|W
FGT|Faygate|FAYGATE|510959|-2630|SE
FGW|Fishguard & Goodwick|FGDHGWK|520041|-49948|W
FIL|Filey|FILEY|542099|-2938|Y
FIN|Finstock|FINSTCK|518528|-14693|SE
FIT|Filton Abbey Wood|FILTNEW|515049|-25624|SW
FKC|Folkestone Central|FLKSTNC|510829|11695|SE
FKG|Falkirk Grahamston|FALKRKG|560026|-37850|S
FKK|Falkirk High|FALKRKH|559918|-37922|S
FKW|Folkestone West|FLKSTNW|510846|11539|SE
FLD|Fauldhouse|FAULDHS|558225|-37193|S
FLE|Fleet|FLEET|512906|-8308|SW
FLF|Flowery Field|FLWRYFD|534619|-20811|NW
FLI|Flixton|FLIXTON|534438|-23842|NW
FLM|Flimby|FLIMBY|546897|-35207|NW
FLN|Flint|FLINT|532495|-31330|W
FLT|Flitwick|FLITWCK|520036|-4953|SE
FLW|Fulwell|FULWELL|514339|-3495|L
FLX|Felixstowe|FLXSTOW|519671|13504|EA
FML|Frimley|FRIMLEY|513119|-7470|SE
FMR|Falmer|FAMR|508621|-874|SE
FMT|Falmouth Town|FALMTHT|501483|-50649|SW
FNB|Farnborough (Main)|FRBRMN|512967|-7554|SW
FNC|Farncombe|FRNCMB|511972|-6045|SE
FNH|Farnham|FARNHAM|512119|-7924|SE
FNN|Farnborough North|FRBRNTH|513020|-7430|SW
FNR|Farningham Road|FRNNGRD|514017|2355|SE
FNT|Feniton|FENITON|507867|-32854|SW
FNV|Furness Vale|FURNESV|533488|-19888|EM
FNW|Farnworth|FRNW|535500|-23878|NW
FNY|Finchley Road & Frognal|FNCHLYR|515503|-1831|L
FOC|Falls of Cruachan|FLSCRHN|563939|-51125|S
FOD|Ford|FORD|508294|-5784|SE
FOG|Forest Gate|FRSTGT|515494|244|L
FOH|Forest Hill|FORESTH|514393|-532|L
FOK|Four Oaks|FOUROKS|525798|-18280|WM
FOR|Forres|FORRES|576112|-36249|S
FOX|Foxfield|FOXFILD|542587|-32161|NW
FPK|Finsbury Park|FNPK|515643|-1063|L
FRB|Fairbourne|FRBN|526960|-40494|W
FRD|Frodsham|FRDSHM|532958|-27236|NW
FRE|Freshfield|FRSHFLD|535661|-30718|NW
FRF|Fairfield|FRFD|534713|-21458|NW
FRI|Frinton-on-Sea|FRINTON|518377|12432|SE
FRL|Fairlie|FAIRLIE|557519|-48533|S
FRM|Fareham|FAREHAM|508530|-11920|SW
FRN|Fearn|FEARN|577781|-39939|S
FRO|Frome|FROME|512273|-23100|SW
FRR|Frosterley|FROSTLY|547270|-19644|NE
FRS|Forsinard|FORSNRD|583569|-38969|S
FRT|Frant|FRANT|511040|2945|SE
FRW|Fairwater|FRWATER|514939|-32338|W
FRY|Ferriby|FERRIBY|537172|-5078|Y
FSB|Fishbourne|FSHBORN|508391|-8151|SE
FSG|Fishersgate|FSHRSGT|508342|-2194|SE
FSK|Fiskerton|FISKRTN|530603|-9122|EM
FST|London Fenchurch Street|FENCHRS|515116|-789|L
FTM|Fort Matilda|FRTMTLD|559590|-47953|S
FTN|Fratton|FRATTON|507963|-10740|SW
FTW|Fort William|FRTWLM|568204|-51061|S
FWY|Five Ways|FIVEWYS|524711|-19130|WM
FXN|Foxton|FOXTON|521192|563|EA
FYS|Ferryside|FYSD|517684|-43695|W
FZH|Frizinghall|FRZNGHL|538204|-17690|Y
FZP|Furze Platt|FURZEP|515330|-7285|SE
FZW|Fitzwilliam|FITZWLM|536325|-13743|Y
GAL|Galashiels|GALASLS|556179|-28060|S
GAR|Garrowhill|GARROWH|558552|-41295|S
GBD|Gilberdyke|GLBRDYK|537480|-7322|Y
GBG|Gorebridge|GOREBRG|558403|-30465|S
GBK|Greenbank|GBNK|532515|-25343|NW
GBL|Gainsborough Lea Road|GBGHLRD|533861|-7686|EM
GBS|Goring-by-Sea|GORNGBS|508177|-4331|SE
GCH|Garelochhead|GRLCHHD|560799|-48257|S
GCL|Glasgow Central Low Level|GLGCLL|558587|-42585|S
GCR|Gloucester|GLOSTER|518656|-22385|SW
GCT|Great Coates|GTCOATS|535758|-1302|EM
GCW|Glan Conwy|GLNCNWY|532674|-37977|W
GDH|Gordon Hill|GORDONH|516633|-946|L
GDL|Godley|GODLY|534517|-20548|NW
GDN|Godstone|GODSTON|512182|-501|SE
GDP|Gidea Park|GIDEAPK|515819|2060|L
GEA|Gretna Green|GRETGRN|550010|-30652|S
GER|Gerrards Cross|GERRDSX|515890|-5553|SE
GFD|Greenford|GFORD|515423|-3458|L
GFF|Gilfach Fargoed|GLFCHFR|516842|-32266|W
GFN|Giffnock|GIFNOCK|558040|-42930|S
GGJ|Georgemas Junction|GRGMASJ|585136|-34521|S
GGV|Gargrave|GRGRAVE|539784|-21052|Y
GIG|Giggleswick|GGLSWCK|540618|-23028|Y
GIL|Gillingham (Dorset)|GLHM|510340|-22726|SW
GIP|Gipsy Hill|GIPSYH|514245|-838|L
GIR|Girvan|GIRVAN|552463|-48484|S
GKC|Greenock Central|GRENCKC|559453|-47526|S
GKW|Greenock West|GRENCKW|559473|-47678|S
GLC|Glasgow Central|GLGC|558598|-42576|S
GLD|Guildford|GUILDFD|512370|-5804|SE
GLE|Gleneagles|GLNEGLS|562748|-37312|S
GLF|Glenfinnan|GLNFNNN|568724|-54496|S
GLG|Glengarnock|GLGN|557389|-46745|S
GLH|Glasshoughton|GLASHTN|537090|-13420|Y
GLM|Gillingham (Kent)|GLNGHMK|513866|5499|SE
GLO|Glossop|GLSP|534445|-19491|EM
GLQ|Glasgow Queen Street|GLGQHL|558622|-42515|S
GLS|Glaisdale|GLAISDL|544394|-7938|Y
GLT|Glenrothes with Thornton|GLNRTHS|561624|-31430|S
GLY|Glynde|GLYNDE|508592|701|SE
GLZ|Glazebrook|GLAZBRK|534284|-24597|NW
GMB|Grimsby Town|GRMSBYT|535634|-870|EM
GMD|Grimsby Docks|GRMSBYD|535743|-756|EM
GMG|Garth (Bridgend)|GRTHMG|515965|-36414|W
GMN|Great Missenden|GTMSNDN|517035|-7091|SE
GMT|Grosmont|GROSMNT|544361|-7250|Y
GMV|Great Malvern|GTMLVRN|521092|-23183|WM
GMY|Goodmayes|GODMAYS|515656|1108|L
GNB|Gainsborough Central|GBROC|533996|-7697|EM
GNF|Greenfield|GFLD|535389|-20138|NW
GNH|Greenhithe for Bluewater|GNHT|514504|2803|SE
GNL|Green Lane|GNLN|533833|-30164|NW
GNR|Green Road|GREENRD|542445|-32456|NW
GNT|Gunton|GUNTON|528663|13491|EA
GNW|Greenwich|GNWH|514781|-133|L
GOB|Gobowen|GOBOWEN|528935|-30372|WM
GOD|Godalming|GDLMING|511866|-6189|SE
GOE|Goldthorpe|GLDTHRP|535342|-13128|Y
GOF|Golf Street|GOLFSTR|564978|-27195|S
GOL|Golspie|GOLSPIE|579715|-39872|S
GOM|Gomshall|GOMSHAL|512194|-4419|SE
GOO|Goole|GOOLE|537049|-8742|Y
GOR|Goring & Streatley|GORASTR|515215|-11330|SE
GOS|Grange-over-Sands|GOVS|541957|-29027|NW
GOX|Goxhill|GOXHILL|536767|-3371|EM
GPK|Grange Park|GRPK|516426|-974|L
GPO|Gospel Oak|GOSPLOK|515553|-1508|L
GQL|Glasgow Queen Street Low Level|GLGQLL|558623|-42506|S
GRA|Grantham|GTHM|529065|-6425|EM
GRB|Great Bentley|GTBNTLY|518518|10652|SE
GRC|Great Chesterford|GTCHSFD|520598|1935|SE
GRF|Garforth|GARFRTH|537966|-13823|Y
GRH|Gartcosh|GRTCSH|558857|-40795|S
GRK|Gourock|GOUROCK|559623|-48167|S
GRL|Greenfaulds|GRNFLDS|559352|-39931|S
GRN|Grindleford|GRNDLFD|533056|-16263|EM
GRP|Grove Park|GRVPK|514309|217|L
GRS|Garscadden|GSCD|558877|-43650|S
GRT|Grateley|GRATELY|511701|-16208|SW
GRV|Gravesend|GRVSEND|514413|3666|SE
GRY|Grays|GRAYS|514762|3218|SE
GSC|Gilshochill|LAMBH|558973|-42827|S
GSD|Garsdale|GARSDLE|543214|-23264|NW
GSL|Gunnislake|GUNISLK|505161|-42194|SW
GSN|Garston (Herts)|GRSTH|516866|-3817|SE
GST|Gathurst|GATHRST|535594|-26944|NW
GSW|Garswood|GARW|534885|-26721|NW
GSY|Guiseley|GUISELY|538759|-17151|Y
GTA|Great Ayton|GTAYTON|544896|-11153|Y
GTH|Garth (Powys)|GARTH|521332|-35299|W
GTN|Grangetown (Cardiff)|GNTN|514676|-31897|W
GTO|Gorton|GORTON|534691|-21662|NW
GTR|Goostrey|GOOSTRY|532226|-23265|NW
GTW|Gatwick Airport|GTWK|511565|-1610|SE
GTY|Gatley|GATLEY|533929|-22312|NW
GUI|Guide Bridge|GIDB|534746|-21137|NW
GUN|Gunnersbury|GNRSBRY|514917|-2753|L
GVE|Garve|GARVE|576130|-46884|S
GVH|Gravelly Hill|GRAVLYH|525150|-18526|WM
GWE|Gwersyllt|GWRSYLT|530726|-30179|W
GWN|Gowerton|GOWERTN|516487|-40359|W
GYM|Great Yarmouth|YARMTH|526122|17209|EA
GYP|Gypsy Lane|GYPSYLA|545329|-11794|NE
HAB|Habrough|HABRO|536061|-2695|EM
HAC|Hackney Downs|HAKNYNM|515488|-608|L
HAD|Haddiscoe|HADISCO|525288|16230|EA
HAF|Heathrow Terminal 4|HTRWTM4|514583|-4455|L
HAG|Hagley|HAGLEY|524225|-21464|WM
HAI|Halling|HALG|513525|4449|SE
HAL|Hale|HALE|533787|-23474|NW
HAM|Hamworthy|HMWTHY|507252|-20194|SW
HAN|Hanwell|HANWELL|515118|-3386|L
HAP|Hatfield Peverel|HFLPEVL|517799|5921|SE
HAS|Halesworth|HALSWTH|523468|15057|EA
HAT|Hatfield (Herts)|HATFILD|517639|-2156|SE
HAV|Havant|HAVANT|508544|-9816|SW
HAY|Hayes & Harlington|HAYESAH|515031|-4207|L
HAZ|Hazel Grove|HAZL|533775|-21220|NW
HBB|Hubberts Bridge|HBRTBDG|529754|-1105|EM
HBD|Hebden Bridge|HBDNBDG|537376|-20091|Y
HBL|Headbolt Lane|HBOLTN|534911|-28856|NW
HBN|Hollingbourne|HBRN|512652|6278|SE
HBP|Hornbeam Park|HRNBPK|539799|-15268|Y
HBY|Hartlebury|HBRY|523345|-22211|WM
HCB|Hackbridge|HKBG|513779|-1539|L
HCH|Holmes Chapel|HCHP|531989|-23511|NW
HCN|Headcorn|HEADCRN|511657|6275|SE
HCT|Huncoat|HUNCOAT|537718|-23476|NW
HDB|Haydon Bridge|HYDB|549752|-22476|NE
HDE|Hedge End|HEDGEND|509323|-12945|SW
HDF|Hadfield|HADFILD|534607|-19653|EM
HDG|Heald Green|HLDG|533694|-22367|NW
HDH|Hampstead Heath|HMPSTDH|515552|-1657|L
HDL|Headstone Lane|HEDSTNL|516026|-3572|L
HDM|Haddenham & Thame Parkway|HADMATP|517709|-9421|SE
HDN|Harlesden|HARLSDN|515363|-2577|L
HDW|Hadley Wood|HADLYWD|516685|-1762|L
HDY|Headingley|HEDNGLY|538180|-15942|Y
HEC|Heckington|HCKNGTN|529773|-2939|EM
HED|Halewood|HALW|533645|-28301|NW
HEI|Heighington|HGHNGTN|545970|-15818|NE
HEL|Hensall|HENSALL|536985|-11145|Y
HEN|Hendon|HDON|515801|-2387|L
HER|Hersham|HERSHAM|513768|-3900|SE
HES|Hessle|HESSLE|537174|-4418|Y
HEV|Hever|HEVER|511814|951|SE
HEW|Heworth|HEWORTH|549516|-15558|NE
HEX|Hexham|HEXHAM|549735|-20948|NE
HFD|Hereford|HEREFRD|520612|-27082|WM
HFE|Hertford East|HERTFDE|517990|-729|SE
HFN|Hertford North|HFDN|517989|-918|SE
HFS|Hatfield & Stainforth|HTFLASF|535887|-10234|Y
HFX|Halifax|HLFX|537210|-18536|Y
HGD|Hungerford|HUNGRFD|514149|-15123|SE
HGF|Hag Fold|HAGFOLD|535339|-24948|NW
HGG|Haggerston|HAGGERS|515387|-757|L
HGM|Higham|HIGM|514266|4663|SE
HGN|Hough Green|HOUGHGR|533724|-27751|NW
HGR|Hither Green|HTHRGRN|514520|-9|L
HGS|Hastings|HASTING|508579|5767|SE
HGT|Harrogate|HAGT|539932|-15376|Y
HGY|Harringay|HRGY|515774|-1051|L
HHB|Heysham Port|HEYMST|540331|-29131|NW
HHD|Holyhead|HLYH|533077|-46310|W
HHE|Haywards Heath|HYWRDSH|510057|-1051|SE
HHL|Heath High Level|HEATHHL|515164|-31815|W
HHY|Highbury & Islington|HGHI|515462|-1038|L
HIA|Hampton-in-Arden|HMPTNIA|524290|-16999|WM
HIB|High Brooms|HBROOMS|511494|2773|SE
HID|Hall i' th' Wood|HITW|535974|-24131|NW
HIG|Highbridge & Burnham-on-Sea|HGHBRDG|512182|-29722|SW
HII|Highbury & Islington|HIGHBYA|515461|-1038|L
HIL|Hillside|HILLSID|536221|-30247|NW
HIN|Hindley|HINDLEY|535422|-25755|NW
HIP|Highams Park|HGHMSPK|516084|-2|L
HIR|Horton-in-Ribblesdale|HTNRIBL|541494|-23020|Y
HIT|Hitchin|HITCHIN|519533|-2635|SE
HKC|Hackney Central|HACKNYC|515471|-561|L
HKH|Hawkhead|HWKHEAD|558422|-43989|S
HKM|Hykeham|HYKEHAM|531950|-6002|EM
HKN|Hucknall|HUCKNAL|530383|-11958|EM
HKW|Hackney Wick|HACKNYW|515434|-249|L
HLB|Hildenborough|HLDNBRO|512145|2276|SE
HLC|Helensburgh Central|HLNSBRC|560042|-47328|S
HLD|Hellifield|HELIFLD|540109|-22278|Y
HLE|Hillington East|HLNGTNE|558542|-43550|S
HLF|Hillfoot|HLFT|559201|-43203|S
HLG|Hall Green|HLGN|524369|-18457|WM
HLI|Healing|HEALING|535818|-1606|EM
HLL|Heath Low Level|HEATHLL|515157|-31820|W
HLM|Holmwood|HLMW|511812|-3208|SE
HLN|Harlington (Beds)|HRLG|519621|-4957|SE
HLR|Hall Road|HALLRD|534975|-30496|NW
HLS|Hilsea|HILSEA|508283|-10588|SW
HLU|Helensburgh Upper|HLNSBRU|560124|-47298|S
HLW|Hillington West|HLNGTNW|558560|-43716|S
HLY|Holytown|HOLYTWN|558129|-39739|S
HMC|Hampton Court|HCRT|514026|-3427|SE
HMD|Hampden Park (Sussex)|HMPDNPK|507964|2794|SE
HME|Hamble|HMBLE|508714|-13292|SW
HML|Hemel Hempstead|HEMLHMP|517423|-4908|SE
HMM|Hammerton|HAMERTN|539963|-12841|Y
HMN|Homerton|HOMRTON|515470|-424|L
HMP|Hampton (London)|HAMPTON|514159|-3721|L
HMS|Helmsdale|HELMSDL|581174|-36587|S
HMT|Ham Street|HMST|510684|8545|SE
HMW|Hampton Wick|HAMWICK|514145|-3125|L
HMY|Hairmyres|HARMYRS|557620|-42200|S
HNA|Hinton Admiral|HINTONA|507526|-17141|SW
HNB|Herne Bay|HRNEBAY|513646|11177|SE
HNC|Hamilton Central|HAMLTNC|557732|-40389|S
HND|Hanborough|HANDBRO|518252|-13735|SE
HNF|Hednesford|HDNS|527101|-20018|WM
HNG|Hengoed|HENGOED|516474|-32241|W
HNH|Herne Hill|HERNEH|514533|-1023|L
HNK|Hinckley|HINCKLY|525350|-13719|EM
HNL|Henley-in-Arden|HENLYIA|522915|-17840|WM
HNT|Huntly|HNTL|574445|-27757|S
HNW|Hamilton West|HAMLTNW|557789|-40548|S
HNX|Hunts Cross|HUNTSX|533607|-28559|NW
HOC|Hockley|HOCKLEY|516036|6590|SE
HOH|Harrow-on-the-Hill|HAROOTH|515792|-3372|L
HOK|Hook|HOOK|512800|-9616|SW
HOL|Holton Heath|HOLTONH|507114|-20778|SW
HON|Honiton|HONITON|507966|-31867|SW
HOO|Hooton|HOOTON|532972|-29770|NW
HOP|Hope (Derbyshire)|HOPD|533461|-17299|EM
HOR|Horley|HORLEY|511688|-1611|SE
HOT|Henley-on-Thames|HNLYOT|515342|-9002|SE
HOU|Hounslow|HOUNSLW|514619|-3623|L
HOV|Hove|HOVE|508352|-1707|SE
HOW|Howden|HOWDEN|537647|-8605|Y
HOX|Hoxton|HOXTON|515315|-757|L
HOY|Honley|HONLEY|536082|-17810|Y
HOZ|Howwood (Renfrewshire)|HOWOOD|558106|-45631|S
HPA|Honor Oak Park|HONROPK|514500|-455|L
HPD|Harpenden|HRPNDN|518146|-3515|SE
HPE|Hope (Flintshire)|HOPC|531174|-30369|W
HPL|Hartlepool|HRTLEPL|546868|-12073|NE
HPN|Hapton|HAPTON|537816|-23169|NW
HPQ|Harwich International|PRKSTON|519473|12551|SE
HPT|Hopton Heath|HOPTONH|523914|-29121|WM
HRD|Harling Road|HRLNGRD|524537|9091|EA
HRE|Horden|HORD|547639|-13073|NE
HRH|Horsham|HORSHAM|510661|-3193|SE
HRL|Harlech|HRLC|528613|-41092|W
HRM|Harrietsham|HRSM|512448|6724|SE
HRN|Hornsey|HRNSY|515865|-1120|L
HRO|Harold Wood|HRLDWOD|515928|2331|L
HRR|Harrington|HNGT|546135|-35655|NW
HRS|Horsforth|HSFT|538477|-16302|Y
HRW|Harrow & Wealdstone|HROW|515922|-3346|L
HRY|Harringay Green Lanes|HRGYGL|515772|-981|L
HSB|Helsby|HELSBY|532752|-27712|NW
HSC|Hoscar|HOSCAR|535978|-28044|NW
HSD|Hamstead (Birmingham)|HAMSTED|525311|-19290|WM
HSG|Hathersage|HATHRSG|533258|-16517|EM
HSK|Hassocks|HASOCKS|509246|-1460|SE
HSL|Haslemere|HASLEMR|510886|-7192|SE
HST|High Street (Glasgow)|GLGHST|558596|-42401|S
HSW|Heswall|HESWALL|533297|-30737|NW
HSY|Horsley|HRSLEY|512793|-4354|SE
HTC|Heaton Chapel|HTCP|534256|-21790|NW
HTE|Hatch End|HTCHEND|516094|-3686|L
HTF|Hartford|HARTFD|532418|-25536|NW
HTH|Handforth|HNDFRTH|533465|-22136|NW
HTN|Hatton (Warks)|HATTON|522953|-16730|WM
HTO|Hightown|HITN|535251|-30571|NW
HTW|Hartwood|HRTW|558115|-38393|S
HTY|Hattersley|HATRSLY|534453|-20403|NW
HUB|Hunmanby|HUNMNBY|541739|-3146|Y
HUD|Huddersfield|HDRSFLD|536485|-17847|Y
HUL|Hull|HULL|537442|-3457|Y
HUN|Huntingdon|HNTNGDN|523286|-1921|EA
HUP|Humphrey Park|HMPHRYP|534522|-23275|NW
HUR|Hurst Green|HRSTGRN|512444|39|SE
HUT|Hutton Cranswick|HTNCRNS|539559|-4339|Y
HUY|Huyton|HUYTON|534097|-28430|NW
HVF|Haverfordwest|HAVRFDW|518026|-49602|W
HVN|Havenhouse|HAVENHS|531145|2732|EM
HWB|Hawarden Bridge|HAWDNBG|532181|-30327|W
HWC|Harwich Town|HARWICH|519441|12867|SE
HWD|Hawarden|HAWARDN|531854|-30321|W
HWH|Haltwhistle|HLTWHST|549678|-24636|NE
HWI|Horwich Parkway|HORWICH|535781|-25397|NW
HWM|Harlow Mill|HRLWMIL|517904|1323|SE
HWN|Harlow Town|HRLWTWN|517811|951|SE
HWV|Heathrow Terminal 5|HTRWTM5|514701|-4906|L
HWW|How Wood (Herts)|HOWWOOD|517177|-3447|SE
HWY|High Wycombe|HWYCOMB|516296|-7454|SE
HXM|Hoveton & Wroxham|WROXHAM|527156|14080|EA
HXX|Heathrow Terminals 2 & 3|HTRWAPT|514719|-4541|L
HYB|Honeybourne|HONYBRN|521016|-18337|WM
HYC|Hyde Central|HYDEC|534519|-20853|NW
HYD|Heyford|HEYFORD|519192|-12993|SE
HYH|Hythe (Essex)|CLCHHYT|518856|9275|SE
HYK|Hoylake|HOYLAKE|533902|-31788|NW
HYL|Hayle|HAYLE|501856|-54198|SW
HYM|Haymarket|HAYMRKT|559458|-32184|S
HYN|Hyndland|HYNDLND|558798|-43147|S
HYR|Haydons Road|HYDNSRD|514254|-1888|L
HYS|Hayes (Kent)|HAYS|513763|106|L
HYT|Hyde North|HYDEN|534648|-20855|NW
HYW|Hinchley Wood|HNCHLYW|513750|-3405|SE
IBM|IBM (Greenock)|IBMM|559294|-48272|S
IFD|Ilford|ILFORD|515591|697|L
IFI|Ifield|IFIELD|511156|-2148|SE
IGD|Invergordon|IVRGRD|576890|-41748|S
ILK|Ilkley|ILKLEY|539248|-18220|Y
ILN|Ilkeston|ILKES|529796|-12949|EM
IMW|Imperial Wharf|CSEAH|514749|-1828|L
INC|Ince (Manchester)|INCE|535389|-26115|NW
INE|Ince & Elton|INEL|532766|-28165|NW
ING|Invergowrie|INVGWRE|564565|-30574|S
INH|Invershin|INVRSHN|579249|-43995|S
INK|Inverkeithing|IVRKTHG|560347|-33962|S
INP|Inverkip|INVERKP|559061|-48726|S
INR|Inverurie|INVURIE|572863|-23736|S
INS|Insch|INSCH|573375|-26171|S
INT|Ingatestone|INGTSTN|516670|3842|SE
INV|Inverness|IVRNESS|574799|-42234|S
IPS|Ipswich|IPSWICH|520506|11444|EA
IRL|Irlam|IRLAM|534343|-24332|NW
IRV|Irvine|IRVN|556109|-46751|S
ISL|Isleworth|ISLEWTH|514748|-3369|L
ISP|Islip|ISLIP|518258|-12382|SE
IVA|Inverness Airport|IVRNAIR|575335|-40552|S
IVR|Iver|IVER|515085|-5067|SE
IVY|Ivybridge|IVYBDGE|503934|-39042|SW
JCH|James Cook|JAMCOK|545520|-12086|NE
JEQ|Jewellery Quarter|BHAMJEW|524894|-19132|WM
JHN|Johnstone|JOHNSTN|558347|-45036|S
JOH|Johnston (Pembrokeshire)|JHNSTND|517567|-49963|W
JOR|Jordanhill|JORDANH|558827|-43249|S
KBC|Kinbrace|KINBRAC|582583|-39412|S
KBF|Kirkby-in-Furness|KRKBYIF|542327|-31874|NW
KBK|Kents Bank|KTBK|541729|-29252|NW
KBN|Kilburn High Road|KLBRNHR|515373|-1922|L
KBW|Knebworth|KNEBWTH|518669|-1873|SE
KBX|Kirby Cross|KIRBYX|518414|12150|SE
KCK|Knockholt|KNCKHLT|513458|1308|SE
KDB|Kidbrooke|KIDBROK|514621|275|L
KDG|Kidsgrove|KIDSGRV|530866|-22448|WM
KDY|Kirkcaldy|KCLD|561121|-31670|S
KEH|Keith|KEITH|575509|-29541|S
KEI|Keighley|KEIGHLY|538680|-19016|Y
KEL|Kelvedon|KELVEDN|518407|7024|SE
KEM|Kemble|KEMBLE|516770|-20228|SW
KEN|Kendal|KENDAL|543321|-27396|NW
KET|Kettering|KETR|523936|-7316|EM
KEY|Keyham|KEYHAM|503899|-41796|SW
KGE|Kingsknowe|KNGW|559188|-32650|S
KGH|Kinghorn|KGHN|560693|-31742|S
KGL|Kings Langley|KLGL|517064|-4384|SE
KGM|Kingham|KINGHAM|519022|-16288|SE
KGN|Kings Nympton|KNYMPTN|509361|-39054|SW
KGP|Kings Park|KGPK|558195|-42465|S
KGS|Kings Sutton|KINSSTN|520214|-12809|EM
KGT|Kilgetty|KILGETY|517321|-47152|W
KGX|London King's Cross|KNGX|515309|-1229|L
KID|Kidderminster|KDRMNST|523845|-22385|WM
KIH|Kings Heath|KIGSHTH|524392|-18927|WM
KIL|Kildonan|KILDONN|581708|-38691|S
KIN|Kingussie|KGUSSIE|570778|-40522|S
KIR|Kirkby|KKBY|534862|-29028|NW
KIT|Kintbury|KNTBRY|514025|-14460|SE
KIV|Kiveton Bridge|KVTNBDG|533410|-12672|Y
KKB|Kirkby in Ashfield|KRKYCEN|531001|-12531|EM
KKD|Kirkdale|KRKDALE|534409|-29811|NW
KKH|Kirkhill|KRKH|558139|-41671|S
KKM|Kirkham & Wesham|KIRKHAM|537869|-28829|NW
KKN|Kirknewton|KRKNWTN|558887|-34325|S
KKS|Kirk Sandall|KKSNDAL|535639|-10741|Y
KLD|Kildale|KLDL|544778|-10681|Y
KLF|Kirkstall Forge|KRKSLFR|538237|-16225|Y
KLM|Kilmaurs|KLMAURS|556372|-45305|S
KLN|Kings Lynn|KLYNN|527539|4034|EA
KLY|Kenley|KNLY|513248|-1009|L
KMH|Kempston Hardwick|KMPSTNH|520922|-5039|SE
KMK|Kilmarnock|KILMRNK|556121|-44987|S
KML|Kemsley|KMSLY|513624|7354|SE
KMP|Kempton Park|KMPTNPK|514210|-4098|SE
KMS|Kemsing|KEMSING|512972|2474|SE
KNA|Knaresborough|KNRSBGH|540090|-14704|Y
KND|Kingswood|KGWD|512947|-2112|SE
KNE|Kennett|KENNETT|522773|4905|EA
KNF|Knutsford|KNUTSFD|533018|-23718|NW
KNG|Kingston|KGSTON|514128|-3012|L
KNI|Knighton|KNIGHTN|523451|-30422|WM
KNL|Kensal Green|KENSLG|515305|-2251|L
KNN|Kings Norton|KNORTON|524143|-19323|WM
KNO|Knottingley|KNTNGLY|537065|-12592|Y
KNR|Kensal Rise|KENR|515346|-2200|L
KNS|Kennishead|KENISHD|558133|-43252|S
KNT|Kenton|KTON|515818|-3170|L
KNU|Knucklas|KNUCKLS|523599|-30969|W
KNW|Kenilworth|KENLSTN|523427|-15727|WM
KPA|Kensington (Olympia)|KENOLYM|514979|-2104|L
KPT|Kilpatrick|KLPTRCK|559247|-44534|S
KRK|Kirkconnel|KRKC|553883|-39985|S
KSL|Kearsley|KEARSLY|535441|-23751|NW
KSN|Kearsney|KSNY|511494|12721|SE
KSW|Kirkby Stephen|KSTP|544549|-23686|NW
KTH|Kent House|KENTHOS|514122|-452|L
KTL|Kirton Lindsey|KRTNLND|534848|-5939|EM
KTN|Kentish Town|KNTSHTN|515505|-1404|L
KTR|Kintore|KINTORE|572435|-23502|S
KTW|Kentish Town West|KNTSHTW|515465|-1467|L
KVD|Kelvindale|DAWSHLM|558936|-43096|S
KVP|Kiveton Park|KVTNPK|533367|-12398|Y
KWB|Kew Bridge|KEWBDGE|514895|-2871|L
KWD|Kirkwood|KRKWOOD|558542|-40484|S
KWG|Kew Gardens|KEWGRDN|514771|-2851|L
KWL|Kidwelly|KIDWELY|517343|-43170|W
KWN|Kilwinning|KILWNNG|556560|-47100|S
KYL|Kyle of Lochalsh|KYLELSH|572798|-57138|S
KYN|Keynsham|KEYNSHM|514180|-24956|SW
LAC|Lancing|LNCG|508271|-3231|SE
LAD|Ladywell|LDYW|514562|-190|L
LAG|Langwith - Whaley Thorns|LGWITH|532324|-12093|EM
LAI|Laindon|LAINDON|515675|4243|SE
LAK|Lakenheath|LAKNHTH|524474|5352|EA
LAM|Lamphey|LAMPHEY|516672|-48733|W
LAN|Lancaster|LANCSTR|540487|-28075|NW
LAP|Lapford|LAPFORD|508570|-38106|SW
LAR|Largs|LARGS|557927|-48672|S
LAS|Llansamlet|LLNSMLT|516615|-38847|W
LAU|Laurencekirk|LRNCKRK|568368|-24655|S
LAW|Landywood|LNDYW|526565|-20207|WM
LAY|Layton (Lancs)|LAYTON|538353|-30300|NW
LBG|London Bridge|LNDNBDC|515050|-861|L
LBK|Long Buckby|LNGBKBY|522947|-10865|EM
LBO|Loughborough (Leics)|LOGHBRO|527790|-11959|EM
LBR|Llanbedr|LBDR|528209|-41102|W
LBT|Larbert|LARBERT|560227|-38306|S
LBZ|Leighton Buzzard|LTNBZRD|519163|-6770|SE
LCC|Lochluichart|LCHLCHR|576218|-48090|S
LCG|Lochgelly|LCHGLLY|561353|-33129|S
LCK|Lockwood|LKWD|536347|-18008|Y
LCL|Lochailort|LCHALRT|568810|-56634|S
LCN|Lincoln Central|LINCLNC|532261|-5399|EM
LCS|Locheilside|LCHESDE|568554|-52900|S
LDN|Llandanwg|LNDW|528362|-41239|W
LDS|Leeds|LEEDS|537956|-15480|Y
LDY|Ladybank|LADYBNK|562738|-31223|S
LEA|Leagrave|LEAGRVE|519052|-4585|SE
LEB|Lea Bridge|LEABDGE|515665|-367|L
LED|Ledbury|LDBURY|520453|-24259|WM
LEE|Lee|LEEE|514498|135|L
LEG|Lea Green|LEGR|534268|-27250|NW
LEH|Lea Hall|LEAHALL|524806|-17860|WM
LEI|Leicester|LESTER|526314|-11253|EM
LEL|Lelant|LELANT|501841|-54365|SW
LEM|Leyton Midland Road|LEYTNMR|515697|-81|L
LEN|Lenham|LENHAM|512345|7078|SE
LEO|Leominster|LEOMNST|522257|-27303|WM
LER|Leytonstone High Road|LYTNSHR|515636|84|L
LES|Leigh-on-Sea|LHONSEA|515413|6404|SE
LET|Letchworth Garden City|LTCE|519800|-2293|SE
LEU|Leuchars|LEUCHRS|563751|-28937|S
LEV|Leven|LEVEN|561924|-30019|S
LEW|Lewisham|LEWISHM|514657|-140|L
LEY|Leyland|LEYLAND|536989|-26871|NW
LFD|Lingfield|LINGFLD|511765|-72|SE
LGB|Langbank|LGBK|559245|-45853|S
LGD|Lingwood|LGWOOD|526221|14899|EA
LGE|Long Eaton|LNGEATN|528850|-12875|EM
LGF|Longfield|LGFD|513962|3004|SE
LGG|Langley Green|LGRN|524939|-20050|WM
LGJ|Loughborough Junction|LBGHJN|514663|-1022|L
LGK|Longbeck|LONGBCK|545892|-10305|NE
LGM|Langley Mill|LGML|530181|-13312|EM
LGN|Longton|LNTN|529900|-21370|WM
LGO|Llangynllo|LLGUNLO|523496|-31614|W
LGS|Langside|LNSD|558211|-42773|S
LGW|Langwathby|LWBY|546944|-26637|NW
LHA|Loch Awe|LOCHAWE|564020|-50420|S
LHD|Leatherhead|LETHRHD|512988|-3332|SE
LHE|Loch Eil Outward Bound|LCEILOB|568553|-51916|S
LHM|Lealholm|LEALHLM|544606|-8257|Y
LHO|Langho|LGHO|538048|-24487|NW
LHS|Limehouse|LIMHSE|515125|-398|L
LHW|Lochwinnoch|LCHWNCH|557872|-46161|S
LIC|Lichfield City|LCHC|526801|-18254|WM
LID|Lidlington|LDLNGTN|520415|-5589|SE
LIF|Lichfield Trent Valley High Level|LCHTTVH|526869|-18002|WM
LIH|Leigh (Kent)|LEIGHK|511939|2105|SE
LIN|Linlithgow|LNLTHGW|559765|-35959|S
LIP|Liphook|LIPHOOK|510713|-8002|SW
LIS|Liss|LISS|510436|-8929|SW
LIT|Littlehampton|LTLHMPT|508101|-5460|SE
LIV|Liverpool Lime Street|LVRPLSH|534073|-29777|NW
LKE|Lake (Isle of Wight)|LAKEIOW|506465|-11663|SW
LLA|Llanaber|LNAB|527415|-40772|W
LLC|Llandecwyn|LNDC|529207|-40570|W
LLD|Llandudno|LUDO|533209|-38270|W
LLE|Llanelli|LLNLLI|516739|-41613|W
LLF|Llanfairfechan|LANFRFC|532573|-39832|W
LLG|Llangadog|LLGADOG|519402|-38931|W
LLH|Llangennech|LLGNNCH|516911|-40789|W
LLI|Llandybie|LLDYBIE|518210|-40036|W
LLJ|Llandudno Junction|LANDUDJ|532839|-38091|W
LLL|Llandeilo|LLDEILO|518853|-39869|W
LLM|Llangammarch|LLGMMRW|521143|-35548|W
LLN|Llandaf|LLANDAF|515084|-32286|W
LLO|Llandrindod|LLDODW|522424|-33791|W
LLR|Llanharan|LLHARAN|515376|-34408|W
LLS|Llanishen|LLISHEN|515327|-31820|W
LLT|Llanbister Road|LLBSTRD|523364|-32134|W
LLV|Llandovery|LLDVERY|519953|-38028|W
LLW|Llwyngwril|LYNGRIL|526668|-40877|W
LLY|Llwynypia|LLWYNYP|516340|-34535|W
LMR|Low Moor|LOWMOOR|537499|-17534|Y
LMS|Leamington Spa|LMNGTNS|522845|-15362|WM
LNB|Llanbradach|LLBRDCH|516033|-32330|W
LND|Longniddry|LNGNDRY|559765|-28883|S
LNG|Longcross|LNGCROS|513852|-5946|SE
LNK|Lanark|LANARK|556736|-37733|S
LNR|Llanwrda|LLWRDA|519626|-38717|W
LNW|Llanwrtyd|LLWRTYW|521047|-36322|W
LNY|Langley (Berks)|LANGLEY|515081|-5418|SE
LNZ|Lenzie|LENZIE|559213|-41539|S
LOB|Longbridge|LONB|523964|-19813|WM
LOC|Lockerbie|LCKRBIE|551231|-33535|S
LOF|London Fields|LONFLDS|515412|-578|L
LOH|Lostock Hall|LSTH|537242|-26875|NW
LOO|Looe|LOOE|503592|-44562|SW
LOS|Lostwithiel|LSTWTHL|504072|-46660|SW
LOT|Lostock|LOSTCKP|535729|-24943|NW
LOW|Lowdham|LOWDHAM|530063|-9984|EM
LPG|Llanfairpwll|LFPW|532209|-42092|W
LPR|Long Preston|LPRESTN|540168|-22556|Y
LPT|Longport|LNGP|530419|-22164|WM
LPW|Lapworth|LAPWRTH|523423|-17257|WM
LPY|Liverpool South Parkway|LVRPSPY|533577|-28891|NW
LRB|London Road (Brighton)|BRGHLRD|508367|-1365|SE
LRD|London Road (Guildford)|LRDGFD|512406|-5651|SE
LRG|Lairg|LAIRG|580018|-43999|S
LRH|Larkhall|LARKHAL|557386|-39755|S
LSK|Liskeard|LISKARD|504469|-44696|SW
LSN|Livingston North|LVNSTNN|559014|-35444|S
LST|London Liverpool Street|LIVST|515180|-814|L
LSW|Leasowe|LEASOWE|534080|-30996|NW
LSX|Liverpool Street (Elizabeth line)|LIVSTLL|515177|-820|L
LSY|Lower Sydenham|LSYDNHM|514248|-333|L
LTG|Lostock Gralam|LSTG|532677|-24652|NW
LTH|Llanhilleth|LLHLETH|517003|-31352|W
LTK|Little Kimble|LTLKMBL|517522|-8085|SE
LTL|Littleborough|LITLBRO|536430|-20947|NW
LTM|Lytham|LYTHAM|537393|-29640|NW
LTN|Luton Airport Parkway|LUTOAPY|518724|-3959|SE
LTP|Littleport|LTLPORT|524624|3166|EA
LTS|Lelant Saltings|LELANTS|501788|-54409|SW
LTT|Little Sutton|LTLSUTN|532855|-29433|NW
LTV|Lichfield Trent Valley|LCHTTVL|526869|-18002|WM
LUD|Ludlow|LUDLOW|523713|-27162|WM
LUT|Luton|LUTON|518823|-4140|SE
LUX|Luxulyan|LUXULYN|503900|-47474|SW
LVC|Liverpool Central|LVRPLCH|534046|-29792|NW
LVG|Livingston South|LVNSTNS|558717|-35016|S
LVJ|Liverpool James Street|JAMESST|534048|-29920|NW
LVL|Liverpool Lime Street Low Level|LVRPLSL|534082|-29777|NW
LVM|Levenshulme|LVHM|534442|-21927|NW
LVN|Littlehaven|LHVN|510798|-3080|SE
LVT|Lisvane & Thornhill|LTHH|515446|-31856|W
LWH|Lawrence Hill|LAWRNCH|514580|-25644|SW
LWM|Llantwit Major|LLNWTMR|514097|-34816|W
LWR|Llanrwst|LNRWST|531389|-37944|W
LWS|Lewes|LEWES|508706|113|SE
LWT|Lowestoft|LOWSTFT|524744|17497|EA
LYC|Lympstone Commando|LYMPSTC|506622|-34408|SW
LYD|Lydney|LYDNEY|517141|-25309|SW
LYE|Lye (West Midlands)|LYEE|524599|-21159|WM
LYM|Lympstone Village|LYMPSTN|506483|-34310|SW
LYP|Lymington Pier|LMTNPIR|507583|-15294|SW
LYT|Lymington Town|LMTNTWN|507609|-15372|SW
LZB|Lazonby & Kirkoswald|LAZKRKO|547504|-27032|NW
MAC|Macclesfield|MACLSFD|532593|-21220|NW
MAG|Maghull|MAGHULL|535065|-29309|NW
MAI|Maidenhead|MDNHEAD|515187|-7227|SE
MAL|Malden Manor|MALDENM|513847|-2613|L
MAN|Manchester Piccadilly|MNCRPIC|534774|-22309|NW
MAO|Martins Heron|MHERON|514074|-7244|SE
MAR|Margate|MARGATE|513854|13720|SE
MAS|Manors|MANORS|549728|-16047|NE
MAT|Matlock|MATLOCK|531384|-15589|EM
MAU|Mauldeth Road|MLDTHRD|534331|-22093|NW
MAX|Maxwell Park|MAXWLPK|558377|-42887|S
MAY|Maybole|MAYBOLE|553547|-46853|S
MBK|Millbrook (Hants)|MBRK|509115|-14338|SW
MBR|Middlesbrough|MDLSBRO|545791|-12347|NE
MBT|Marsh Barton|MSBTN|507043|-35213|SW
MCB|Moulsecoomb|MLSECMB|508467|-1188|SE
MCE|Metrocentre|GTSHDMC|549587|-16656|NE
MCH|March|MRCH|525599|912|EA
MCM|Morecambe|MORCAME|540703|-28693|NW
MCN|Machynlleth|MCHYNLT|525951|-38545|W
MCO|Manchester Oxford Road|MNCROXR|534740|-22420|NW
MCV|Manchester Victoria|MNCRVIC|534875|-22426|NW
MDB|Maidstone Barracks|MSTONEB|512772|5140|SE
MDE|Maidstone East|MSTONEE|512778|5213|SE
MDG|Midgham|MIDGHAM|513960|-11777|SE
MDL|Middlewood|MDWD|533600|-20834|NW
MDN|Maiden Newton|MDNNWTN|507800|-25694|SW
MDS|Morden South|MORDENS|513961|-1995|L
MDW|Maidstone West|MSTONEW|512705|5158|SE
MEC|Meols Cop|MEOLSCP|536463|-29758|NW
MEL|Meldreth|MELDRTH|520907|89|EA
MEN|Menheniot|MENHENT|504262|-44092|SW
MEO|Meols|MELS|533994|-31543|NW
MEP|Meopham|MEOPHAM|513864|3570|SE
MER|Merthyr Tydfil|MERTHYR|517446|-33773|W
MES|Melton (Suffolk)|MELTON|521044|13382|EA
MEV|Merthyr Vale|MERTHRV|516866|-33366|W
MEW|Maesteg (Ewenny Road)|MAESTER|516053|-36490|W
MEX|Mexborough|MEXBRGH|534910|-12886|Y
MEY|Merryton|MRRYTON|557487|-39783|S
MFA|Morfa Mawddach|MFAM|527071|-40322|W
MFD|Minffordd|MINFFR|529259|-40842|W
MFF|Minffordd|MINFORD|529261|-40850|W
MFH|Milford Haven|MLFDHVN|517150|-50410|W
MFL|Mount Florida|MTFL|558266|-42611|S
MFT|Mansfield|MFLDTWN|531421|-11984|EM
MGM|Metheringham|MTHRNGH|531389|-3915|EM
MGN|Marston Green|MRSTNGR|524672|-17556|WM
MHM|Merstham|MERSTHM|512642|-1502|SE
MHR|Market Harborough|MRKTHRB|524797|-9093|EM
MHS|Meadowhall|MEADWHL|534175|-14129|Y
MIA|Manchester Airport|MNCRIAP|533650|-22730|NW
MIC|Micheldever|MCHLDVR|511824|-12607|SW
MIH|Mills Hill (Manchester)|MLSHILL|535513|-21715|NW
MIJ|Mitcham Junction|MITCHMJ|513930|-1578|L
MIK|Micklefield|MCKLFLD|537888|-13268|Y
MIL|Mill Hill Broadway|MLHB|516131|-2492|L
MIM|Moreton-in-Marsh|MINMARS|519923|-17004|SW
MIN|Milliken Park|MILKNPK|558251|-45334|S
MIR|Mirfield|MIRFILD|536714|-16925|Y
MIS|Mistley|MISTLEY|519436|10814|SE
MKC|Milton Keynes Central|MKNSCEN|520343|-7741|SE
MKM|Melksham|MELKSHM|513798|-21445|SW
MKR|Market Rasen|MKTR|533839|-3369|EM
MKT|Marks Tey|MRKSTEY|518809|7833|SE
MLB|Millbrook (Beds)|MLBRKB|520538|-5327|SE
MLD|Mouldsworth|MLDSWTH|532318|-27322|NW
MLF|Milford (Surrey)|MLFORD|511633|-6369|SE
MLG|Mallaig|MLAIG|570060|-58296|S
MLH|Mill Hill (Lancs)|MLHL|537355|-25017|NW
MLM|Millom|MLLM|542108|-32711|NW
MLN|Milngavie|MLGV|559414|-43146|S
MLT|Malton|MALTON|541321|-7972|Y
MLW|Marlow|MARLOW|515710|-7664|SE
MLY|Morley|MRLY|537499|-15910|Y
MMO|Melton Mowbray|MLTNSDG|527610|-8859|EM
MNC|Markinch|MKIN|562010|-31308|S
MNE|Manea|MANEA|524978|1777|EA
MNG|Manningtree|MANNGTR|519491|10452|SE
MNN|Menston|MENSTON|538923|-17355|Y
MNP|Manor Park|MANRPK|515525|463|L
MNR|Manor Road|MNRD|533948|-31714|NW
MNS|Maghull North|MAGHNTH|535167|-29213|NW
MOB|Mobberley|MOBERLY|533291|-23337|NW
MOG|Moorgate|MRGT|515185|-889|L
MON|Monifieth|MONIFTH|564801|-28182|S
MOO|Muir of Ord|MUROORD|575178|-44602|S
MOR|Mortimer|MTIMER|513721|-10355|SE
MOS|Moss Side|MSSD|537650|-29429|NW
MOT|Motspur Park|MOTSPRP|513952|-2395|L
MOV|Moseley Village|MOSLEY|524461|-18858|WM
MPK|Mosspark|MSSPARK|558408|-43483|S
MPL|Marple|MARPLE|534007|-20573|NW
MPT|Morpeth|MRPTHRP|551624|-16831|NE
MRB|Manorbier|MNORBER|516602|-47918|W
MRD|Morchard Road|MOCHARD|508319|-37764|SW
MRF|Moorfields|MORFLDS|534086|-29892|NW
MRN|Marden|MARDEN|511752|4932|SE
MRP|Moorthorpe|MORTHRP|535950|-13049|Y
MRR|Morar|MORAR|569697|-58219|S
MRS|Monks Risborough|MNKRISB|517358|-8293|SE
MRT|Moreton (Merseyside)|MOTO|534072|-31135|NW
MRW|Meridian Water|MWRWSTN|516101|-509|L
MRY|Maryport|MPRT|547113|-34941|NW
MSD|Moorside|MRSD|535163|-23518|NW
MSH|Mossley Hill|MSLH|533790|-29154|NW
MSK|Marske|MRSK|545874|-10189|NE
MSL|Mossley (Manchester)|MOSSLEY|535150|-20413|NW
MSN|Marsden|MRSN|536032|-19307|Y
MSO|Moston|MSTN|535234|-21710|NW
MSR|Minster|MINSTER|513292|13172|SE
MSS|Moses Gate|MSGT|535560|-24012|NW
MST|Maesteg|MAESTGW|516099|-36546|W
MSW|Mansfield Woodhouse|MFLDWSE|531636|-12018|EM
MTA|Mountain Ash|MASH|516813|-33763|W
MTB|Matlock Bath|MATLCKB|531224|-15568|EM
MTC|Mitcham Eastfields|ESTFLDS|514077|-1546|L
MTG|Mottingham|MOTNGHM|514402|501|L
MTH|Motherwell|MOTHRWL|557917|-39943|S
MTL|Mortlake|MRTLKE|514681|-2671|L
MTM|Martin Mill|MMIL|511707|13482|SE
MTN|Moreton (Dorset)|MORETON|507010|-23134|SW
MTO|Marton|MARTON|545443|-11985|NE
MTP|Montpelier|MONPELR|514683|-25887|SW
MTS|Montrose|MONTRSE|567128|-24721|S
MTV|Mount Vernon|MNTVRNN|558402|-41337|S
MUB|Musselburgh|MSELBGH|559336|-30732|S
MUF|Manchester United FC|MNCRUFG|534622|-22907|NW
MUI|Muirend|MUIREND|558095|-42744|S
MVL|Malvern Link|MLVRNLK|521255|-23195|WM
MYB|London Marylebone|MARYLBN|515225|-1629|L
MYH|Maryhill|MRYHILL|558976|-43007|S
MYL|Maryland|MRYLAND|515461|58|L
MYT|Mytholmroyd|MYTHLMR|537290|-19814|Y
MZH|Maze Hill|MAZEH|514826|29|L
NAN|Nantwich|NANTWCH|530636|-25190|NW
NAR|Narberth|NRBERTH|517994|-47272|W
NAY|Newton Aycliffe|NWTA|546137|-15896|NE
NBA|New Barnet|NBARNET|516486|-1730|L
NBC|New Beckenham|NBCKNHM|514168|-353|L
NBE|Newbridge|NBRWGE|516658|-31429|W
NBN|New Brighton|NBTN|534374|-30480|NW
NBR|Narborough|NARBRO|525713|-12033|EM
NBT|Norbiton|NRBITON|514124|-2840|L
NBW|North Berwick|NBERWCK|560570|-27307|S
NBY|Newbury|NEWBURY|513976|-13229|SE
NCE|New Clee|NEWCLEE|535744|-608|EM
NCK|New Cumnock|NWCMNCK|554021|-41826|S
NCL|Newcastle|NWCSTLE|549684|-16173|NE
NCM|North Camp|NTHCAMP|512758|-7312|SE
NCO|Newcourt|NWCOURT|507050|-34728|SW
NCT|Newark Castle|NWRKCAS|530800|-8132|EM
NDL|North Dulwich|NDULWCH|514545|-879|L
NEG|Newtongrange|NWTGRNG|558670|-30694|S
NEH|New Eltham|NWELTHM|514381|705|L
NEI|Neilston|NEILSTN|557830|-44270|S
NEL|Nelson|NLSN|538350|-22138|NW
NEM|New Malden|NEWMLDN|514041|-2559|L
NES|Neston|NESTON|532919|-30631|NW
NET|Netherfield|NTHRFLD|529614|-10798|EM
NEW|Newcraighall|NCRAGHA|559331|-30908|S
NFA|North Fambridge|FAMBDGE|516486|6817|SE
NFD|Northfield|NRTF|524082|-19659|WM
NFL|Northfleet|NRTHFLT|514458|3243|SE
NFN|Nafferton|NAFERTN|540112|-3861|Y
NGT|Newington|NEWNGTN|513533|6686|SE
NHD|Nunhead|NUNHEAD|514668|-523|L
NHE|New Hythe|NWHYTHE|513130|4549|SE
NHL|New Holland|NHOL|537019|-3602|EM
NIT|Nitshill|NITSH|558119|-43600|S
NLN|New Lane|NEWLANE|536117|-28677|NW
NLR|North Llanrwst|NLANRST|531438|-38027|W
NLS|Nailsea & Backwell|NAILSEA|514194|-27506|SW
NLT|Northolt Park|NTHOLTP|515575|-3595|L
NLW|Newton-le-Willows|NWTNLW|534531|-26136|NW
NMC|New Mills Central|NWMILSC|533648|-20057|EM
NMK|Newmarket|NWMKET|522379|4062|EA
NMN|New Mills Newtown|NWMILSN|533596|-20085|EM
NMP|Northampton|NMPTN|522375|-9067|EM
NMT|Needham Market|NEEDHAM|521526|10553|EA
NNG|Newark North Gate|NEWANG|530818|-7999|EM
NNP|Ninian Park|NINIANP|514766|-32017|W
NNT|Nunthorpe|NUNTHRP|545279|-11694|NE
NOA|Newton-on-Ayr|NWTOA|554741|-46258|S
NOP|Northumberland Park (Tyne & Wear)|NBRLPK|550333|-15200|NE
NOR|Normanton|NORMNTN|537005|-14234|Y
NOT|Nottingham|NTNG|529471|-11464|EM
NPD|New Pudsey|NPUD|538045|-16808|Y
NQU|North Queensferry|NQNSFRY|560125|-33946|S
NQY|Newquay|NEWQUAY|504151|-50757|SW
NRB|Norbury|NORBURY|514114|-1219|L
NRC|Newbury Racecourse|NEWBRYR|513985|-13078|SE
NRD|North Road|NTRD|545362|-15539|NE
NRN|Nairn|NAIRN|575802|-38720|S
NRT|Nethertown|NETHRTN|544564|-35658|NW
NRW|Norwich|NRCH|526272|13068|EA
NSB|Normans Bay|NRMNSBY|508261|3895|SE
NSD|Newstead|NWSTEAD|530700|-12218|EM
NSG|New Southgate|NEWSGAT|516141|-1430|L
NSH|North Sheen|NSHEEN|514652|-2879|L
NTA|Newton Abbot|NABT|505296|-35992|SW
NTB|Norton Bridge|NTNB|528667|-21905|WM
NTC|Newton St Cyres|NSTCYRE|507789|-35894|SW
NTH|Neath|NEATH|516624|-38072|W
NTL|Netley|NETLEY|508749|-13419|SW
NTN|Newton (S Lanarks)|NWTL|558188|-41331|S
NTR|Northallerton|NLRTN|543331|-14413|Y
NUF|Nutfield|NUTFILD|512268|-1325|SE
NUM|Northumberland Park|NMBRLPK|516020|-539|L
NUN|Nuneaton|NNTN|525264|-14639|WM
NUT|Nutbourne|NUTBORN|508461|-8829|SE
NVH|Newhaven Harbour|NEWHVNH|507898|550|SE
NVN|Newhaven Town|NEWHVNT|507949|549|SE
NVR|Navigation Road|NAVGTNR|533954|-23434|NW
NWA|North Walsham|NWALSHM|528169|13845|EA
NWB|North Wembley|NWEMBLY|515626|-3040|L
NWD|Norwood Junction|NORWDJ|513970|-752|L
NWE|Newport (Essex)|NEWPRTE|519799|2151|SE
NWH|Newsham|NSHM|551028|-15239|NE
NWI|Northwich|NTHWICH|532615|-24969|NW
NWM|New Milton|NMILTON|507558|-16578|SW
NWN|Newton for Hyde|NWTH|534564|-20671|NW
NWP|Newport (S Wales)|NWPTRTG|515888|-30005|W
NWR|Newtonmore|NWTM|570591|-41191|S
NWT|Newtown (Powys)|NWTP|525123|-33114|W
NWX|New Cross|NWCROSS|514763|-324|L
NXG|New Cross Gate|NEWXGTE|514751|-404|L
OBN|Oban|OBAN|564125|-54739|S
OCK|Ockendon|OCKENDN|515220|2905|SE
OHL|Old Hill|OLHL|524709|-20562|WM
OKE|Okehampton|OKHMPTN|507324|-39962|SW
OKI|Okehampton Interchange|OKHMPIC|507435|-39759|SW
OKL|Oakleigh Park|OKLGHPK|516377|-1662|L
OKM|Oakham|OAKHAM|526722|-7342|EM
OKN|Oakengates|OAKNGTS|526934|-24502|WM
OLD|Old Street|OLDST|515258|-885|L
OLF|Oldfield Park|OLDFLDP|513792|-23805|SW
OLT|Olton|OLTON|524385|-18043|WM
OLY|Ockley|OCKLYAC|511515|-3360|SE
OMS|Ormskirk|ORMSKRK|535693|-28812|NW
OPK|Orrell Park|ORELPKH|534619|-29633|NW
ORE|Ore|OREE|508669|5916|SE
ORN|Old Roan|OLDROAN|534869|-29511|NW
ORP|Orpington|ORPNGTN|513733|891|L
ORR|Orrell|ORRELL|535303|-27088|NW
OTF|Otford|OTFORD|513132|1968|SE
OUN|Oulton Broad North|OULTNBN|524778|17157|EA
OUS|Oulton Broad South|OULTNBS|524696|17077|EA
OUT|Outwood|OUTWOOD|537153|-15104|Y
OVE|Overpool|OPOL|532840|-29241|NW
OVR|Overton|OVTN|512543|-12593|SW
OXF|Oxford|OXFD|517535|-12702|SE
OXN|Oxenholme Lake District|OXENHLM|543049|-27219|NW
OXP|Oxford Parkway|OXFPWAY|518041|-12745|SE
OXS|Oxshott|OXSHOTT|513364|-3624|SE
OXT|Oxted|OXTED|512579|-48|SE
PAD|London Paddington|PADTON|515160|-1762|L
PAL|Palmers Green|PALMRSG|516183|-1104|L
PAN|Pangbourne|PANGBRN|514854|-10905|SE
PAR|Par|PARR|503553|-47047|SW
PAT|Patricroft|PTRCRFT|534848|-23582|NW
PBL|Parbold|PARBOLD|535908|-27707|NW
PBO|Peterborough|PBRO|525750|-2498|EM
PBR|Potters Bar|POTRSBR|516971|-1926|SE
PBY|Pembrey & Burry Port|PMBRYBP|516835|-42478|W
PCD|Pencoed|PENCOED|515246|-35005|W
PCN|Paisley Canal|PSLYCAN|558401|-44241|S
PDG|Padgate|PADGATE|534058|-25568|NW
PDW|Paddock Wood|PKWD|511823|3891|SE
PDX|Paddington (Elizabeth line)|PADTLL|515164|-1771|L
PEA|Peartree|PEARTRE|528970|-14732|EM
PEB|Pevensey Bay|PVNSYBY|508175|3429|SE
PEG|Pegswood|PEGSWD|551781|-16442|NE
PEM|Pemberton|PBRT|535304|-26704|NW
PEN|Penarth|PENARTH|514359|-31744|W
PER|Penrhiwceiber|PNRHCBR|516699|-33599|W
PES|Pensarn (Gwynedd)|PSRN|528307|-41122|W
PET|Petts Wood|PETSWD|513886|745|L
PEV|Pevensey & Westham|PVNSYAW|508158|3248|SE
PEW|Pewsey|PEWSEY|513422|-17707|SW
PFL|Purfleet|PURFLET|514810|2368|SE
PFM|Pontefract Monkhill|PTFTMHL|536990|-13037|Y
PFR|Pontefract Baghill|PTFTBHL|536919|-13034|Y
PFY|Poulton-le-Fylde|PLTNLFY|538484|-29906|NW
PGM|Pengam|PENGAM|516705|-32301|W
PGN|Paignton|PAIGNTN|504347|-35649|SW
PHG|Penhelig|PENHELG|525457|-40350|W
PHR|Penshurst|PNSHRST|511973|1735|SE
PIL|Pilning|PILNING|515566|-26271|SW
PIN|Pinhoe|PINHOE|507378|-34693|SW
PIR|Pineapple Road|HAZEWLL|524300|-19084|WM
PIT|Pitlochry|PTLCHRY|567025|-37356|S
PKG|Penkridge|PNKRDG|527235|-21193|WM
PKS|Parkstone (Dorset)|PSTONE|507230|-19480|SW
PKT|Park Street|PKST|517255|-3403|SE
PLC|Pluckley|PLUCKLY|511565|7474|SE
PLD|Portslade|PSLDAWH|508357|-2053|SE
PLE|Pollokshields East|PLKLHDE|558411|-42686|S
PLG|Polegate|POLGATE|508212|2451|SE
PLK|Plockton|PLOCKTN|573336|-56660|S
PLM|Plumley|PLUMLEY|532747|-24197|NW
PLN|Portlethen|PLTH|570614|-21266|S
PLS|Pleasington|PLSNGTN|537310|-25441|NW
PLT|Pontlottyn|PNTLTYN|517466|-32790|W
PLU|Plumstead|PLMS|514898|843|L
PLW|Pollokshields West|PLKLHDW|558377|-42758|S
PLY|Plymouth|PLYMTH|503778|-41433|SW
PMA|Portsmouth Arms|PRTSMTA|509570|-39506|SW
PMB|Pembroke|PEMBROK|516729|-49060|W
PMD|Pembroke Dock|PEMBRKD|516939|-49380|W
PMH|Portsmouth Harbour|PHBR|507970|-11078|SW
PMP|Plumpton|PLMPTON|509287|-602|SE
PMR|Peckham Rye|PCKHMRY|514700|-694|L
PMS|Portsmouth & Southsea|PSEA|507985|-10909|SW
PMT|Polmont|POLMONT|559847|-37150|S
PMW|Penmaenmawr|PNMNMWR|532705|-39235|W
PNA|Penally|PNALLY|516589|-47221|W
PNC|Penychain|PENYCHN|529029|-43387|W
PNE|Penge East|PNGEE|514193|-542|L
PNF|Penyffordd|PNYF|531431|-30548|W
PNL|Pannal|PANNAL|539583|-15335|Y
PNM|Penmere|PENMERE|501503|-50832|SW
PNR|Penrith North Lakes|PNTH|546618|-27589|NW
PNS|Penistone|PENISTN|535255|-16228|Y
PNW|Penge West|PENEW|514176|-608|L
PNY|Pen-y-Bont|PYBONT|522739|-33219|W
PNZ|Penzance|PENZNCE|501217|-55326|SW
POK|Pokesdown|POKSDWN|507311|-18251|SW
POL|Polsloe Bridge|POLSBDG|507313|-35019|SW
PON|Ponders End|PNDRSEN|516423|-351|L
POO|Poole|POOLE|507194|-19833|SW
POP|Poppleton|POPLTON|539759|-11486|Y
POR|Porth|PORH|516125|-34072|W
POT|Pontefract Tanshelf|PTFTTSF|536941|-13189|Y
PPD|Pontypridd|PTYPRID|515994|-33414|W
PPK|Possilpark & Parkhouse|POSILPK|558901|-42585|S
PPL|Pontypool & New Inn|PONTYPL|516980|-30142|W
PRA|Prestwick Intl Airport|PWCKAPT|555090|-46142|S
PRB|Prestbury|PSBY|532934|-21455|NW
PRE|Preston|PRST|537569|-27081|NW
PRH|Penrhyndeudraeth|PRHN|529288|-40646|W
PRI|Portway Park & Ride|PTWYPR|514881|-26876|SW
PRL|Prittlewell|PRITLWL|515507|7107|SE
PRN|Parton|PARTON|545704|-35808|NW
PRP|Preston Park|PRSP|508459|-1552|SE
PRR|Princes Risborough|PRINRIS|517179|-8439|SE
PRS|Prees|PREES|528993|-26897|WM
PRT|Prestatyn|PSTA|533365|-34071|W
PRU|Prudhoe|PRUDHOE|549658|-18649|NE
PRW|Perranwell|PERANWL|502166|-51121|SW
PRY|Perry Barr|PRYBR|525165|-19020|WM
PSC|Prescot|PRESCOT|534236|-27992|NW
PSE|Pitsea|PITSEA|515604|5063|SE
PSH|Pershore|PERSHOR|521306|-20715|WM
PSL|Port Sunlight|PSLT|533493|-29980|NW
PSN|Parson Street|PARSNST|514333|-26077|SW
PST|Prestonpans|PPAN|559531|-29748|S
PSW|Polesworth|PWTH|526258|-16105|WM
PTA|Port Talbot Parkway|PTALBOT|515917|-37813|W
PTB|Pentre-Bach|PNTRBCH|517250|-33623|W
PTC|Portchester|PCHESTR|508487|-11242|SW
PTD|Pontarddulais|PNTADLS|517176|-40455|W
PTF|Pantyffynnon|PNTYFYN|517789|-39974|W
PTG|Port Glasgow|PTGLSGW|559335|-46898|S
PTH|Perth|PERTH|563921|-34397|S
PTK|Partick|PTCK|558699|-43088|S
PTL|Priesthill & Darnley|PHLD|558122|-43429|S
PTM|Porthmadog|PRTHMDG|529309|-41344|W
PTR|Petersfield|PTRSFLD|510067|-9411|SW
PTT|Patterton|PATERTN|557906|-43353|S
PTW|Prestwick|PWCK|555017|-46152|S
PUL|Pulborough|PULBRO|509574|-5166|SE
PUO|Purley Oaks|PURLEYO|513470|-989|L
PUR|Purley|PURLEY|513376|-1140|L
PUT|Putney|PUTNEY|514613|-2165|L
PWE|Pollokshaws East|PLKSHWE|558246|-42869|S
PWL|Pwllheli|PWLHELI|528878|-44167|W
PWW|Pollokshaws West|PLKSHWW|558238|-43016|S
PWY|Patchway|PATCHWY|515259|-25627|SW
PYC|Pontyclun|PONYCLN|515238|-33929|W
PYE|Pye Corner|PYECRNR|515815|-30412|W
PYG|Paisley Gilmour Street|PSLYGST|558473|-44245|S
PYJ|Paisley St James|PSLYSTJ|558521|-44424|S
PYL|Pyle|PYLE|515257|-36981|W
PYN|Penryn|PRYN|501707|-51116|SW
PYP|Pont-y-Pant|PNYPANT|530651|-38627|W
PYT|Poynton|POYNTON|533504|-21344|NW
QBR|Queenborough|QUENBRO|514156|7497|SE
QPK|Queens Park (Glasgow)|QUNPARK|558353|-42667|S
QPW|Queens Park (London)|QPRK|515340|-2050|L
QRB|Queenstown Road (Battersea)|QTRDBAT|514750|-1467|L
QRP|Queens Road Peckham|PCKHMQD|514736|-573|L
QUI|Quintrell Downs|QNTRLDW|504041|-50285|SW
QYD|Quakers Yard|QUAKRSY|516607|-33228|W
RAD|Radley|RDLEY|516862|-12405|SE
RAI|Rainham (Kent)|RAINHMK|513663|6113|SE
RAM|Ramsgate|RAMSGTE|513408|14065|SE
RAN|Rannoch|RANNOCH|566860|-45769|S
RAU|Rauceby|RAUCEBY|529852|-4566|EM
RAV|Ravenglass|RGLS|543557|-34088|NW
RAY|Raynes Park|RAYNSPK|514092|-2302|L
RBR|Robertsbridge|RBRTSBD|509849|4688|SE
RBS|British Steel Redcar|REDCBSC|546099|-11127|NE
RCA|Risca & Pontymister|RISCA|516058|-30922|W
RCC|Redcar Central|REDCARC|546162|-10709|NE
RCD|Rochdale|RCHDALE|536103|-21535|NW
RCE|Redcar East|REDCARE|546093|-10523|NE
RDA|Redland|REDLAND|514684|-25991|SW
RDB|Redbridge (Hants)|REDBDGE|509199|-14702|SW
RDC|Redditch|RDIT|523063|-19455|WM
RDD|Riddlesdown|RDLSDWN|513325|-994|L
RDF|Radcliffe (Notts)|RADNOT|529488|-10373|EM
RDG|Reading|RDNGSTN|514588|-9718|SE
RDH|Redhill|REDHILL|512402|-1659|SE
RDM|Riding Mill|RIDNGML|549487|-19716|NE
RDN|Reddish North|REDISHN|534494|-21563|NW
RDR|Radyr|RADYR|515163|-32484|W
RDS|Reddish South|REDISHS|534359|-21588|NW
RDT|Radlett|RADLETT|516852|-3172|SE
RDW|Reading West|REDGWST|514555|-9901|SE
REC|Rectory Road|RCTRYRD|515585|-683|L
RED|Redruth|REDRUTH|502333|-52259|SW
REE|Reedham (Norfolk)|RDHAMN|525645|15597|EA
REI|Reigate|REIGATE|512420|-2038|SE
REL|Retford Low Level|RTFDLL|533141|-9448|EM
RET|Retford|RTFD|533152|-9479|EM
RFD|Rochford|ROCHFD|515817|7023|SE
RFY|Rock Ferry|ROCKFRY|533726|-30108|NW
RGL|Rugeley Trent Valley|RUGL|527697|-19299|WM
RGP|Reading Green Park|REDGGPK|514267|-10014|SE
RGT|Rugeley Town|RUGLTWN|527544|-19368|WM
RGW|Ramsgreave & Wilpshire|RMSWILP|537798|-24781|NW
RHD|Ribblehead|RIBLHED|542058|-23609|Y
RHI|Rhiwbina|RHIWBNA|515212|-32140|W
RHL|Rhyl|RHYL|533184|-34891|W
RHM|Reedham (Surrey)|REEDHMS|513311|-1234|L
RHO|Rhosneigr|RHOSNGR|532348|-45066|W
RHY|Rhymney|RHYMNEY|517588|-32893|W
RIA|Rhoose|RHOOSE|513871|-33494|W
RIC|Rickmansworth|RCKMNSW|516402|-4733|SE
RID|Ridgmont|RIDGMNT|520264|-5946|SE
RIL|Rice Lane|RICELA|534578|-29623|NW
RIS|Rishton|RISHTON|537638|-24202|NW
RKT|Ruskington|RSKNGTN|530415|-3808|EM
RLG|Rayleigh|RAYLEGH|515893|6000|SE
RLN|Rowlands Castle|RWLNDSC|508922|-9575|SW
RMB|Roman Bridge|ROMANBG|530444|-39216|W
RMC|Rotherham Central|ROTHCEN|534323|-13604|Y
RMD|Richmond (London)|RICHMND|514631|-3016|L
RMF|Romford|ROMFORD|515748|1832|L
RML|Romiley|ROMILEY|534140|-20893|NW
RNF|Rainford|RNFD|535171|-27895|NW
RNH|Rainhill|RHIL|534171|-27664|NW
RNM|Rainham (London)|RNHAME|515167|1906|L
RNR|Roughton Road|RGHTNRD|529180|12998|EA
ROB|Roby|ROBY|534100|-28559|NW
ROC|Roche|RCHE|504185|-48302|SW
ROE|Rotherhithe|RTHERHI|515008|-520|L
ROG|Rogart|ROGART|579887|-41582|S
ROL|Rolleston|ROLSTN|530653|-8997|EM
ROM|Romsey|ROMSEY|509925|-14931|SW
ROO|Roose|ROOSE|541152|-31946|NW
ROR|Rogerstone|ROGRSTN|515956|-30666|W
ROS|Rosyth|ROSYTH|560455|-34273|S
ROW|Rowley Regis|ROWLEYR|524773|-20309|WM
RRB|Ryder Brow|RYDRBRW|534566|-21731|NW
RRN|Robroyston|RBRYSTN|558878|-41714|S
RSG|Rose Grove|ROSG|537862|-22828|NW
RSH|Rose Hill Marple|ROHL|533962|-20765|NW
RSN|Reston|RESTSTN|558498|-21927|S
RTN|Renton|RENTON|559704|-45861|S
RTR|Rochester|RCHT|513897|5069|SE
RUA|Ruabon|RUABON|529871|-30431|W
RUE|Runcorn East|RUNCRNE|533276|-26657|NW
RUF|Rufford|RUFDORD|536345|-28078|NW
RUG|Rugby|RUGBY|523791|-12505|WM
RUN|Runcorn|RUNCORN|533387|-27393|NW
RUS|Ruswarp|RUSWARP|544702|-6278|Y
RUT|Rutherglen|RTHGLEN|558306|-42121|S
RVB|Ravensbourne|RBRN|514142|-76|L
RVN|Ravensthorpe|RTHP|536755|-16556|Y
RWC|Rawcliffe|RAWCLIF|536890|-9609|Y
RYB|Roy Bridge|ROYBDGE|568884|-48372|S
RYD|Ryde Esplanade|RYDE|507329|-11596|SW
RYE|Rye|RYEE|509524|7307|SE
RYH|Rye House|RYEHOUS|517694|56|SE
RYN|Roydon|ROYDON|517755|363|SE
RYP|Ryde Pier Head|RYDP|507392|-11601|SW
RYR|Ryde St Johns Road|RYDS|507244|-11566|SW
RYS|Royston|ROYSTON|520531|-269|SE
SAA|St Albans Abbey|STALBNA|517447|-3426|SE
SAB|Smallbrook Junction|SMALBRK|507111|-11542|SW
SAC|St Albans City|STALBCY|517505|-3275|SE
SAD|Sandwell & Dudley|SNDWDUD|525087|-20116|WM
SAE|Saltaire|SAIR|538385|-17905|Y
SAF|Salfords (Surrey)|SALFDS|512017|-1625|SE
SAH|Salhouse|SALHOUS|526756|13914|EA
SAJ|St Johns (London)|STJOHNS|514694|-227|L
SAL|Salisbury|SLSBRY|510705|-18064|SW
SAM|Saltmarshe|SLTMRSH|537219|-8095|Y
SAN|Sandown|SNDOWN|506569|-11624|SW
SAR|St Andrews Road|SADWRD|515128|-26963|SW
SAS|St Annes-on-the-Sea|STAS|537530|-30291|NW
SAT|South Acton|SACTON|514997|-2702|L
SAU|St Austell|STAUSTL|503395|-47894|SW
SAV|Stratford-upon-Avon|SOAV|521942|-17163|WM
SAW|Sawbridgeworth|SBDGWTH|518143|1604|SE
SAX|Saxmundham|SXMNDHM|522149|14902|EA
SAY|Swanley|SWLY|513934|1692|SE
SBE|Starbeck|STARBCK|539990|-15011|Y
SBF|St Budeaux Ferry Road|STBDXFR|504014|-41868|SW
SBJ|Stourbridge Junction|STRBDGJ|524476|-21338|WM
SBK|South Bank|STHBANK|545838|-11767|NE
SBM|South Bermondsey|SBRMNDS|514881|-547|L
SBP|Stonebridge Park|STNBGPK|515441|-2758|L
SBR|Spean Bridge|SPEANBD|568900|-49216|S
SBS|St Bees|STBEES|544925|-35911|NW
SBT|Stourbridge Town|STRBDGT|524556|-21418|WM
SBU|Southbury|SBURY|516487|-524|L
SBV|St Budeaux Victoria Road|STBDXVR|504020|-41874|SW
SBY|Selby|SELBY|537828|-10638|Y
SCA|Scarborough|SCARBRO|542798|-4057|Y
SCF|Stechford|STECHFD|524848|-18110|WM
SCG|Stone Crossing|STCR|514513|2638|SE
SCH|Scotstounhill|SCTSTNH|558851|-43529|S
SCR|St Columb Road|STCLMBR|503987|-49408|SW
SCS|Starcross|STRCROS|506278|-34477|SW
SCT|Scotscalder|SCSCLDR|584830|-35520|S
SCU|Scunthorpe|SCNTHRP|535862|-6510|EM
SCY|South Croydon|SCROYDN|513630|-935|L
SDA|Snodland|SNODLND|513302|4482|SE
SDB|Sandbach|SBCH|531502|-23935|NW
SDC|Shoreditch High Street|SHRDHST|515234|-752|L
SDE|Shadwell|SHADWEL|515113|-569|L
SDF|Saundersfoot|SDRSFOT|517221|-47166|W
SDG|Sandling|SDLG|510904|10660|SE
SDH|Sudbury Hill Harrow|SDBRYHH|515585|-3358|L
SDL|Sandhills|SANDH|534299|-29915|NW
SDM|Shieldmuir|SHILDMR|557775|-39570|S
SDN|St Denys|STDENYS|509222|-13878|SW
SDP|Sandplace|SDPLACE|503868|-44645|SW
SDR|Saunderton|SUNDRTN|516759|-8255|SE
SDW|Sandwich|SWCH|512699|13426|SE
SDY|Sandy|SNDY|521247|-2812|SE
SEA|Seaham|SEAHAM|548391|-13463|NE
SEB|Seaburn|SEABURN|549295|-13867|NE
SEC|Seaton Carew|SETNCRW|546583|-12004|NE
SED|Shelford (Cambs)|SHELFD|521488|1400|EA
SEE|Southease|SESARDM|508313|306|SE
SEF|Seaford|SEAFORD|507728|1001|SE
SEG|Selling|SELLING|512774|9409|SE
SEH|Shoreham (Kent)|SHRMKT|513322|1889|SE
SEJ|Seaton Delaval|STDL|550748|-15382|NE
SEL|Sellafield|SELAFLD|544166|-35105|NW
SEM|Seamer|SEAMER|542408|-4170|Y
SEN|Shenstone|SHNS|526394|-18442|WM
SER|St Erth|STERTH|501705|-54443|SW
SES|South Elmsall|SELMSAL|535946|-12849|Y
SET|Settle|SETTLE|540669|-22807|Y
SEV|Sevenoaks|SVNOAKS|512769|1817|SE
SFA|Stratford International|STFODOM|515448|-88|L
SFD|Salford Central|SLFDORD|534831|-22548|NW
SFI|Shawfair|SHWFAIR|559179|-30902|S
SFL|Seaforth & Litherland|SFRTHAL|534663|-30056|NW
SFN|Shifnal|SHIFNAL|526661|-23718|WM
SFO|Stanford-le-Hope|SLEHOPE|515144|4230|SE
SFR|Shalford (Surrey)|SHALFD|512143|-5668|SE
SGB|Smethwick Galton Bridge|GALTILL|525018|-19805|WM
SGL|South Gyle|STHGYLE|559364|-32995|S
SGM|St Germans|STGRMNS|503943|-43084|SW
SGN|South Greenford|SGFORD|515337|-3367|L
SGR|Slade Green|SLADEGN|514678|1905|L
SHB|Shirebrook|SHRBROK|532042|-12024|EM
SHC|Streethouse|STHS|536762|-14001|Y
SHD|Shildon|SHDN|546262|-16366|NE
SHE|Sherborne|SHERBRN|509440|-25131|SW
SHF|Sheffield|SHEFFLD|533782|-14621|Y
SHH|Shirehampton|SHAMPTN|514843|-26793|SW
SHI|Shiplake|SHPLAKE|515115|-8826|SE
SHJ|St Helens Junction|STHLNSJ|534337|-27003|NW
SHL|Shawlands|SHWLNDS|558292|-42923|S
SHM|Sheringham|SHRGHAM|529414|12103|EA
SHN|Shanklin|SHANKLN|506339|-11798|SW
SHO|Sholing|SHOLING|508968|-13649|SW
SHP|Shepperton|SHEPRTN|513968|-4468|SE
SHR|Shrewsbury|SHRWBY|527119|-27498|WM
SHS|Shotts|SHTT|558186|-37983|S
SHT|Shotton|SHOTTON|532125|-30384|W
SHU|Stonehouse|STNHSE|517459|-22795|SW
SHW|Shawford|SHAWFD|510221|-13278|SW
SHY|Shipley|SHPY|538331|-17735|Y
SIA|Southend Airport|STHEAIR|515687|7050|SE
SIC|Silecroft|SILCRFT|542260|-33344|NW
SID|Sidcup|SIDCUP|514339|1038|L
SIE|Sherburn-in-Elmet|SHBN|537972|-12327|Y
SIH|St Helier (London)|SHLIER|513899|-1988|L
SIL|Sileby|SILEBY|527316|-11100|EM
SIN|Singer|SINGER|559077|-44055|S
SIP|Shipton|SPTN|518657|-15927|SE
SIT|Sittingbourne|STNGBRN|513420|7347|SE
SIV|St Ives (Cornwall)|STIVES|502090|-54779|SW
SJP|St James Park (Devon)|STJAMSP|507312|-35220|SW
SJS|St James Street (London)|STJMSST|515810|-329|L
SKE|Skewen|SKEWEN|516614|-38465|W
SKG|Skegness|SKEGNES|531432|3343|EM
SKI|Skipton|SKPT|539587|-20259|Y
SKM|Stoke Mandeville|STKM|517878|-7841|SE
SKN|St Keyne Wishing Well Halt|STKEYNE|504230|-44635|SW
SKS|Stocksfield|STCKSFL|549470|-19168|NE
SKW|Stoke Newington|STKNWNG|515652|-729|L
SLA|Slateford|SLATEFD|559267|-32435|S
SLB|Saltburn|SBRN|545835|-9741|NE
SLD|Salford Crescent|SLFDCT|534866|-22757|NW
SLH|Sleights|SLEGHTS|544611|-6625|Y
SLK|Silkstone Common|SKSCMN|535349|-15635|Y
SLL|Stallingborough|SBROUGH|535871|-1837|EM
SLO|Slough|SLOUGH|515119|-5915|SE
SLQ|St Leonards Warrior Square|STLNRWS|508557|5603|SE
SLR|Sleaford|SLEFD|529955|-4103|EM
SLS|Shettleston|SHTLSTN|558535|-41600|S
SLT|Saltcoats|SLCT|556339|-47843|S
SLV|Silver Street|SIVRST|516147|-672|L
SLW|Salwick|SALWICK|537815|-28170|NW
SLY|Selly Oak|SELYOAK|524420|-19358|WM
SMA|Small Heath|SMLHTH|524638|-18594|WM
SMB|Smithy Bridge|SMBG|536333|-21135|NW
SMC|Sampford Courtenay|SAMPCRT|507701|-39489|SW
SMD|Stamford|STAMFD|526478|-4801|EM
SMG|St Margarets (London)|STMGTS|514552|-3202|L
SMH|Stamford Hill|STMFDHL|515745|-767|L
SMK|Stowmarket|STWMRKT|521897|10000|EA
SML|Sea Mills|SEMILLS|514800|-26499|SW
SMN|Southminster|SMINSTR|516606|8352|SE
SMO|South Merton|SMERTON|514030|-2052|L
SMR|Smethwick Rolfe Street|SMTHKRS|524964|-19706|WM
SMT|St Margarets (Herts)|SMARGRT|517878|13|SE
SMY|St Mary Cray|STMRYC|513947|1064|L
SNA|Sandal & Agbrigg|SABR|536631|-14814|Y
SND|Sandhurst|SNDHRST|513469|-8046|SE
SNE|Stone|STONE|529083|-21550|WM
SNF|Shenfield|SHENFLD|516309|3299|SE
SNG|Sunningdale|SUNNGDL|513919|-6330|SE
SNH|St Helens Central|STHLNSC|534531|-27303|NW
SNI|Snaith|SNAITH|536931|-10285|Y
SNK|Sankey for Penketh|SANKEY|533925|-26505|NW
SNL|Stoneleigh|STLEIGH|513634|-2487|SE
SNN|Swinton (Manchester)|SWNT|535148|-23375|NW
SNO|St Neots|STNEOTS|522316|-2474|EA
SNP|Stanhope|SHPE|547433|-20033|NE
SNR|Sanderstead|SDSD|513483|-937|L
SNS|Staines|STAINES|514325|-5032|SE
SNT|Stanlow & Thornton|STNLWAT|532784|-28421|NW
SNW|Swanwick|SWNWICK|508757|-12659|SW
SNY|Sunnymeads|SUNYMDS|514703|-5594|SE
SOA|Southampton Airport Parkway|SOTPKWY|509508|-13631|SW
SOB|Southbourne|SBOURNE|508483|-9081|SE
SOC|Southend Central|STHCENT|515371|7117|SE
SOE|Southend East|STHNDE|515390|7318|SE
SOF|South Woodham Ferrers|WDHAMFR|516495|6065|SE
SOG|Stonegate|SNGT|510200|3639|SE
SOH|South Hampstead|SHMPSTD|515414|-1789|L
SOI|Stow|STOW|556923|-28669|S
SOJ|Soham|SOHAM|523342|3277|EA
SOK|South Kenton|SKENTON|515702|-3085|L
SOL|Solihull|SOLIHUL|524144|-17884|WM
SOM|South Milford|SMILFD|537823|-12505|Y
SON|Steeton & Silsden|STEETON|539000|-19447|Y
SOO|Strood|STROOD|513965|5002|SE
SOP|Southport|SOUTHPT|536465|-30024|NW
SOR|Sole Street|SOLEST|513831|3781|SE
SOT|Stoke-on-Trent|STOKEOT|530080|-21810|WM
SOU|Southampton Central|SOTON|509074|-14136|SW
SOV|Southend Victoria|STHVIC|515415|7115|SE
SOW|Sowerby Bridge|SWRBBDG|537078|-19070|Y
SPA|Spalding|SPALDNG|527888|-1569|EM
SPB|Shepherds Bush|SHPDSB|515053|-2177|L
SPF|Springfield|SPFD|562950|-30524|S
SPH|Shepherds Well|SWELL|511884|12299|SE
SPI|Spital|SPITAL|533399|-29939|NW
SPK|Sutton Parkway|STTNPWY|531141|-12456|EM
SPL|London St Pancras International LL|STPXBOX|515322|-1273|L
SPN|Spooner Row|SPONRRW|525350|10865|EA
SPO|Spondon|SPDN|529122|-14111|EM
SPP|Shippea Hill|SPHL|524302|4133|EA
SPR|Springburn|SPRNGBN|558819|-42305|S
SPS|Stepps|STEPPS|558901|-41408|S
SPT|Stockport|STKP|534055|-21630|NW
SPU|Staplehurst|SPHS|511715|5504|SE
SPY|Shepley|SPLY|535887|-17049|Y
SQE|Surrey Quays|SURREYQ|514932|-475|L
SQH|Sanquhar|SANQHAR|553702|-39245|S
SQU|Squires Gate|SQUIRES|537773|-30503|NW
SRA|Stratford (London)|STFD|515419|-34|L
SRC|Streatham Common|STRHCOM|514187|-1360|L
SRD|Stapleton Road|STPLTNR|514675|-25662|SW
SRG|Seer Green|SEERGRN|516098|-6078|SE
SRH|Streatham Hill|STRHILL|514382|-1272|L
SRI|Spring Road|SPRD|524434|-18374|WM
SRL|Shirley|SHIRLEY|524034|-18452|WM
SRN|Strines|STRINES|533750|-20339|NW
SRO|Shireoaks|SHRKSKS|533248|-11680|EM
SRR|Sarn|SARN|515387|-35899|W
SRS|Selhurst|SELHRST|513919|-883|L
SRT|Shortlands|SHRTLND|514058|18|L
SRU|South Ruislip|SRUISLP|515569|-3993|L
SRY|Shoeburyness|SHBRYNS|515310|7953|SE
SSC|Seascale|SEASCAL|543959|-34845|NW
SSD|Stansted Airport|STANAIR|518886|2608|SE
SSE|Shoreham-by-Sea (Sussex)|SHRHMBS|508344|-2717|SE
SSM|Stocksmoor|STKSMR|535941|-17232|Y
SSS|Sheerness-on-Sea|SHRNSOS|514411|7585|SE
SST|Stansted Mountfitchet|STANMFC|519014|1998|SE
STA|Stafford|STAFFRD|528039|-21220|WM
STC|Strathcarron|STCN|574227|-54286|S
STD|Stroud (Glos)|STRUD|517446|-22194|SW
STE|Streatham|STRETHM|514258|-1316|L
STF|Stromeferry|STRMFRY|573523|-55512|S
STG|Stirling|STIRLNG|561198|-39356|S
STH|Shepreth|SHPRTH|521142|313|EA
STJ|Severn Tunnel Junction|SEVTNLJ|515847|-27779|W
STK|Stockton|STOCTON|545696|-13185|NE
STL|Southall|STHALL|515060|-3786|L
STM|St Michaels|STMCHLS|533756|-29528|NW
STN|Stonehaven|SHVN|569668|-22253|S
STO|South Tottenham|STOTNHM|515804|-721|L
STP|London St Pancras International|STPX|515324|-1272|L
STR|Stranraer|STRNRR|549096|-50247|S
STS|Saltash|SASH|504074|-42091|SW
STT|Stewarton|STEWRTN|556822|-45181|S
STU|Sturry|STURRY|513011|11223|SE
STV|Stevenston|STVNSTN|556343|-47508|S
STW|Strawberry Hill|STRWBYH|514390|-3394|L
STY|Stratford-upon-Avon Parkway|SOAVPWY|522068|-17308|WM
STZ|St Peters|SNDRMNK|549114|-13838|NE
SUC|Sutton Common|SUTTONC|513749|-1963|L
SUD|Sudbury & Harrow Road|SDBRYHR|515544|-3155|L
SUG|Sugar Loaf|SGRLOAF|520823|-36869|W
SUM|Summerston|SUMRSTN|558988|-42915|S
SUN|Sunderland|SNDRLND|549053|-13823|NE
SUO|Sutton (London)|SUTTON|513595|-1912|L
SUP|Sundridge Park|SNDP|514138|214|L
SUR|Surbiton|SURBITN|513925|-3040|L
SUT|Sutton Coldfield|SUTCO|525649|-18248|WM
SUU|Sunbury|SUNBURY|514183|-4178|SE
SUY|Sudbury (Suffolk)|SUDBURY|520363|7354|EA
SVB|Severn Beach|SVRNBCH|515600|-26645|SW
SVG|Stevenage|STEVNGE|519017|-2071|SE
SVK|Seven Kings|SVNKNGS|515640|971|L
SVL|Staveley|STAVELY|543755|-28189|NW
SVR|Silverdale|SDAL|541699|-28038|NW
SVS|Seven Sisters|SEVNSIS|515823|-753|L
SWA|Swansea|SWANSEA|516251|-39415|W
SWD|Swinderby|SWNDRBY|531696|-7027|EM
SWE|Swineshead|SWSHEAD|529698|-1872|EM
SWG|Swaythling|SWYTHLN|509411|-13764|SW
SWI|Swindon|SDON|515655|-17855|SW
SWK|Southwick|STHWICK|508325|-2360|SE
SWL|Swale|SWALE|513892|7471|SE
SWM|Swanscombe|SWNSCMB|514491|3095|SE
SWN|Swinton (South Yorks)|SWINTN|534862|-13058|Y
SWO|Snowdown|SNWDNAN|512153|12137|SE
SWR|Stewartby|STWRTBY|520691|-5207|SE
SWS|South Wigston|WGSTS|525822|-11341|EM
SWT|Slaithwaite|SLTHWTE|536238|-18816|Y
SWY|Sway|SWAY|507847|-16100|SW
SXY|Saxilby|SAXILBY|532672|-6640|EM
SYA|Styal|STYAL|533483|-22405|NW
SYB|Stalybridge|SBYD|534846|-20627|NW
SYD|Sydenham|SYDENHM|514272|-542|L
SYH|Sydenham Hill|SYDNHMH|514327|-803|L
SYL|Syon Lane|SYONLA|514818|-3248|L
SYS|Syston|SYSTON|526942|-10824|EM
SYT|Somerleyton|SMRLYTN|525102|16523|EA
TAB|Tame Bridge Parkway|TAMEBDG|525529|-19762|WM
TAC|Tackley|TACKLEY|518812|-12975|SE
TAD|Tadworth|TADWTH|512916|-2360|SE
TAF|Taffs Well|TAFFSWL|515408|-32629|W
TAH|Tamworth High Level|TMWTHHL|526375|-16864|WM
TAI|Tain|TAIN|578144|-40520|S
TAL|Talsarnau|TLSRNAU|529043|-40682|W
TAM|Tamworth|TMWTHLL|526375|-16865|WM
TAP|Taplow|TAPLOW|515236|-6814|SE
TAT|Tattenham Corner|TATNHMC|513092|-2426|SE
TAU|Taunton|TAUNTON|510233|-31027|SW
TAY|Taynuilt|TAYNULT|564308|-52396|S
TBD|Three Bridges|THBDGS|511169|-1612|SE
TBW|Tunbridge Wells|TUNWELL|511302|2628|SE
TBY|Thornaby|TABY|545593|-13014|NE
TCR|Tottenham Court Road|TOTCTRD|515158|-1301|L
TDU|Tondu|TONDU|515474|-35955|W
TEA|Tees-side Airport|TSDARPR|545181|-14253|NE
TED|Teddington|TEDNGTN|514245|-3327|L
TEN|Tenby|TENBY|516729|-47067|W
TEO|Theobalds Grove|THBLDSG|516925|-348|SE
TEY|Teynham|TEYNHAM|513334|8074|SE
TFC|Telford Central|TELFRDC|526811|-24410|WM
TGM|Teignmouth|TEINMTH|505481|-34947|SW
TGS|Ty Glas|TYGLAS|515215|-31965|W
THA|Thatcham|THATCHM|513938|-12432|SE
THB|Thornliebank|THLB|558111|-43117|S
THC|Thurnscoe|TRNO|535450|-13088|Y
THD|Thames Ditton|TDITTON|513891|-3392|SE
THE|Theale|THEALE|514335|-10750|SE
THH|Thatto Heath|THHT|534366|-27594|NW
THI|Thirsk|THIRSK|542282|-13726|Y
THL|Tile Hill|TILEH|523951|-15968|WM
THO|Thornford|THFORD|509106|-25790|SW
THP|Thanet Parkway|THANETP|513308|13618|SE
THS|Thurso|THURSO|585902|-35275|S
THT|Thorntonhall|THAL|557687|-42512|S
THU|Thurgarton|THRGRTN|530289|-9623|EM
THW|The Hawthorns|HNDSHWT|525054|-19640|WM
TIL|Tilbury Town|TLBYTWN|514624|3540|SE
TIP|Tipton|TIPTON|525304|-20657|WM
TIR|Tir-phil|TIRPHIL|517209|-32464|W
TIS|Tisbury|TISBURY|510609|-20790|SW
TLB|Talybont|TALB|527726|-40966|W
TLC|Tal-y-Cafn|TALYCFN|532284|-38183|W
TLH|Tilehurst|TILHRST|514715|-10298|SE
TLK|The Lakes|THELAKS|523591|-18447|WM
TLS|Thorpe-le-Soken|THPLESK|518476|11614|SE
TMC|Templecombe|TMPCMB|510015|-24177|SW
TNA|Thornton Abbey|THABBEY|536543|-3230|EM
TNF|Tonfanau|TONFNAU|526135|-41237|W
TNN|Thorne North|THORNEN|536161|-9723|Y
TNP|Tonypandy|TNYPNDY|516198|-34489|W
TNS|Thorne South|THORNES|536033|-9551|Y
TOD|Todmorden|TODMRDN|537138|-20997|Y
TOK|Three Oaks|THOK|509011|6131|SE
TOL|Tolworth|TOLWTH|513769|-2795|L
TOM|Tottenham Hale|TTNHMHL|515883|-599|L
TON|Tonbridge|TONBDG|511914|2710|SE
TOO|Tooting|TOOTING|514198|-1613|L
TOP|Topsham|TOPSHAM|506862|-34644|SW
TOT|Totnes|TOTNES|504359|-36887|SW
TPB|Thorpe Bay|THOPBAY|515376|7617|SE
TPC|Thorpe Culvert|TCULVRT|531231|1994|EM
TPN|Ton Pentre|TONPNTR|516478|-34862|W
TQY|Torquay|TORQUAY|504611|-35433|SW
TRA|Trafford Park|TRFDPK|534548|-23106|NW
TRB|Treherbert|TREHRBT|516722|-35363|W
TRD|Troed-y-Rhiw|TRDYRHW|517124|-33467|W
TRE|Trefforest Estate|TRFRSTE|515683|-32902|W
TRF|Trefforest|TREFRST|515915|-33251|W
TRH|Trehafod|TREHAFD|516102|-33810|W
TRI|Tring|TRING|518007|-6224|SE
TRM|Trimley|TRIMLEY|519765|13195|EA
TRN|Troon|TROON|555428|-46553|S
TRO|Trowbridge|TRWBRDG|513198|-22143|SW
TRR|Torre|TORRE|504732|-35464|SW
TRS|Thurston|THUSTON|522500|8087|EA
TRU|Truro|TRURO|502638|-50648|SW
TRY|Treorchy|TREORCY|516575|-35057|W
TTF|Thetford|THETFD|524191|7451|EA
TTH|Thornton Heath|THTH|513988|-1003|L
TTN|Totton|TOTTON|509179|-14824|SW
TUH|Tulse Hill|TULSEH|514399|-1051|L
TUL|Tulloch|TULLOCH|568843|-47013|S
TUR|Turkey Street|TURKYST|516726|-472|L
TUT|Tutbury & Hatton|TUTBURY|528641|-16822|EM
TVP|Tiverton Parkway|TIVIPW|509172|-33596|SW
TWB|Tweedbank|TWDBANK|556054|-27576|S
TWI|Twickenham|TWCKNHM|514500|-3304|L
TWN|Town Green|TOWNGRN|535428|-29045|NW
TWY|Twyford|TWYFORD|514755|-8633|SE
TYC|Ty Croes|TYCROES|532226|-44747|W
TYG|Tygwyn|TYGWYN|528938|-40787|W
TYL|Tyndrum Lower|TYNDRML|564333|-47148|S
TYS|Tyseley|TYSL|524541|-18391|WM
TYW|Tywyn|TYWYN|525856|-40936|W
UCK|Uckfield|UCKFILD|509687|964|SE
UDD|Uddingston|UDNGSTN|558235|-40867|S
UHA|Uphall|UPHALL|559190|-35021|S
UHL|Upper Holloway|UPRHLWY|515636|-1295|L
ULC|Ulceby|ULCEBY|536192|-3008|EM
ULL|Ulleskelf|ULESKLF|538536|-12140|Y
ULV|Ulverston|ULVRSTN|541916|-30979|NW
UMB|Umberleigh|UMBRLGH|509967|-39829|SW
UNI|University|UNVRSYB|524512|-19367|WM
UPH|Upper Halliford|UHALIFD|514131|-4309|SE
UPL|Upholland|UPHOLND|535284|-27414|NW
UPM|Upminster|UPMNSTR|515590|2509|L
UPT|Upton|UPTON|533865|-30842|NW
UPW|Upwey|UPWEY|506483|-24661|SW
URM|Urmston|URMSTON|534483|-23538|NW
UTT|Uttoxeter|UTOXETR|528968|-18573|WM
UTY|Upper Tyndrum|TYNDRMU|564347|-47037|S
UWL|Upper Warlingham|UWRLNGH|513085|-780|SE
VAL|Valley|VALLEY|532813|-45634|W
VIC|London Victoria|VICTRIC|514953|-1446|L
VIR|Virginia Water|VRGNWTR|514018|-5622|SE
VXH|Vauxhall|VAUXHLM|514862|-1229|L
WAC|Warrington Central|WRGT|533918|-25932|NW
WAD|Wadhurst|WADHRST|510735|3132|SE
WAE|London Waterloo East|WLOE|515041|-1089|L
WAF|Wallyford|WALLYFD|559403|-30150|S
WAL|Walton-on-Thames|WONT|513729|-4146|SE
WAM|Walmer|WALMER|512033|13829|SE
WAN|Wanborough|WANBRO|512445|-6676|SE
WAO|Walton (Merseyside)|WALTONM|534562|-29657|NW
WAR|Ware|WARE|518080|-288|SE
WAS|Watton-at-Stone|WATONAS|518564|-1194|SE
WAT|London Waterloo|WATRLMN|515033|-1131|L
WAV|Wavertree Technology Park|WVRTTEC|534052|-29229|NW
WAW|Warrington West|WRGTWST|533940|-26380|NW
WBC|Waterbeach|WATBECH|522623|1968|EA
WBD|Whitley Bridge|WHTBDGE|536991|-11583|Y
WBL|Warblington|WRBLNGT|508534|-9672|SW
WBO|Wimbledon Chase|WIMLCHS|514096|-2140|L
WBP|West Brompton|WBRMPTN|514871|-1956|L
WBQ|Warrington Bank Quay|WRGTNBQ|533860|-26024|NW
WBR|Whaley Bridge|WHALYBG|533302|-19846|EM
WBY|West Byfleet|WBYFLET|513392|-5055|SE
WCB|Westcombe Park|WCOMBEP|514842|184|L
WCF|Westcliff|WCLIFF|515373|6915|SE
WCH|Whitchurch (Hants)|WHTCHRH|512375|-13377|SW
WCK|Wick|WICK|584416|-30969|S
WCL|West Calder|WCALDER|558538|-35670|S
WCM|Wickham Market|WCKHMMR|521511|13987|EA
WCP|Worcester Park|WRCSTRP|513813|-2452|L
WCR|Whitecraigs|WTCR|557903|-43102|S
WCX|Wembley Stadium|WEMBLSM|515544|-2856|L
WCY|West Croydon|WCROYDN|513784|-1026|L
WDB|Woodbridge|WODBDGE|520904|13178|EA
WDD|Widdrington|WDRNGTN|552413|-16165|NE
WDE|Wood End|WDND|523437|-18442|WM
WDH|Woodhouse|WDHOUSE|533637|-13576|Y
WDL|Woodhall|WHHL|559312|-46554|S
WDM|Windermere|WMER|543796|-29034|NW
WDN|Walsden|WDEN|536963|-21045|Y
WDO|Waddon|WADDON|513674|-1173|L
WDS|Woodlesford|WDLESFD|537568|-14429|Y
WDT|West Drayton|WDRYTON|515101|-4722|L
WDU|West Dulwich|WDULWCH|514407|-914|L
WEA|West Ealing|WEALING|515135|-3201|L
WED|Wedgwood|WEDGWD|529510|-21708|WM
WEE|Weeley|WEELEY|518531|11155|SE
WEH|West Ham|WHAMHL|515285|54|L
WEL|Wellingborough|WLNGBRO|523038|-6767|EM
WEM|Wem|WEMM|528564|-27180|WM
WES|Westerton|WESTRTN|559048|-43349|S
WET|Weeton|WEETON|539232|-15812|Y
WEY|Weymouth|WEYMTH|506153|-24542|SW
WFF|Whifflet|WHIFLET|558537|-40187|S
WFH|Watford High Street|WATFDHS|516527|-3917|SE
WFI|Westerfield|WSTRFLD|520810|11659|EA
WFJ|Watford Junction|WATFDJ|516639|-3959|SE
WFL|Wainfleet|WAINFLT|531051|2347|EM
WFN|Watford North|WATFDN|516757|-3899|SE
WGA|Westgate-on-Sea|WESGTOS|513814|13384|SE
WGC|Welwyn Garden City|WLWYNGC|518010|-2041|SE
WGN|Wigan North Western|WIGANNW|535437|-26333|NW
WGR|Woodgrange Park|WDGRNPK|515493|444|L
WGT|Wigton|WIGTON|548291|-31643|NW
WGV|Wargrave|WARGRAV|514982|-8765|SE
WGW|Wigan Wallgate|WIGANWL|535448|-26332|NW
WHA|Westenhanger|WENHNGR|510950|10380|SE
WHC|Walthamstow Central|WLTWCEN|515829|-198|L
WHD|West Hampstead|WHMDSTD|515475|-1912|L
WHE|Whalley|WHALLEY|538240|-24123|NW
WHG|Westhoughton|WSTHOTN|535557|-25237|NW
WHI|Whitstable|WHSTBLE|513576|10333|SE
WHL|White Hart Lane|WHHRTLA|516050|-709|L
WHM|Whimple|WHIMPLE|507680|-33543|SW
WHN|Whiston|WHISTON|534139|-27964|NW
WHP|West Hampstead Thameslink|WHMPSTM|515485|-1918|L
WHR|West Horndon|WHORNDN|515679|3406|SE
WHS|Whyteleafe South|WHYTLFS|513034|-769|SE
WHT|Whitchurch (Cardiff)|WHCH|515208|-32233|W
WHX|Whitechapel (Elizabeth line)|WCHAPXR|515194|-602|L
WHY|Whyteleafe|WHYTELF|513100|-811|SE
WIA|Willenhall|WILHAL|525819|-20551|WM
WIC|Wickford|WIKFORD|516150|5192|SE
WID|Widnes|WIDNES|533785|-27335|NW
WIH|Winchmore Hill|WNMHILL|516339|-1009|L
WIJ|Willesden Junction|WLSDJHL|515325|-2445|L
WIL|Willington|WLNTNON|528536|-15634|EM
WIM|Wimbledon|WIMBLDN|514212|-2064|L
WIN|Winchester|WNCHSTR|510672|-13197|SW
WIV|Wivenhoe|WIVENHO|518565|9561|SE
WKB|West Kilbride|WKILBRD|556962|-48517|S
WKD|Walkden|WALKDEN|535198|-23963|NW
WKF|Wakefield Westgate|WKFLDWG|536831|-15061|Y
WKG|Workington|WKNT|546451|-35585|NW
WKI|West Kirby|WKIRBY|533732|-31838|NW
WKK|Wakefield Kirkgate|WKFLDKG|536787|-14886|Y
WKM|Wokingham|WOKNGHM|514112|-8425|SE
WLC|Waltham Cross|WALHAMX|516851|-266|SE
WLD|West St Leonards|WSLE|508532|5399|SE
WLE|Whittlesea|WHTLSEA|525495|-1190|EA
WLF|Whittlesford Parkway|WTLESFD|521036|1656|EA
WLG|Wallasey Grove Road|WALAGRD|534280|-30697|NW
WLH|Wolsingham|WOLSHAM|547263|-18835|NE
WLI|Welling|WELLING|514648|1017|L
WLM|Williamwood|WMWD|557937|-42903|S
WLN|Wellington (Shropshire)|WELNGTN|527013|-25172|WM
WLO|Waterloo (Merseyside)|WLOO|534750|-30255|NW
WLP|Welshpool|WELSHPL|526575|-31399|W
WLS|Woolston|WOLSTON|508989|-13771|SW
WLT|Wallington|WALNGTN|513604|-1508|L
WLV|Wallasey Village|WALASYV|534229|-30691|NW
WLW|Welwyn North|WLWYNN|518235|-1921|SE
WLY|Woodley|WOODLEY|534293|-20933|NW
WMA|West Malling|WMALING|512920|4187|SE
WMB|Wembley Central|WMBY|515523|-2964|L
WMC|Wilmcote|WILMCOT|522230|-17560|WM
WMD|Wymondham|WYMNDHM|525654|11180|EA
WME|Woodmansterne|WDMNSTR|513190|-1543|L
WMG|Welham Green|WELHAMG|517364|-2107|SE
WMI|Wildmill|WLDMILL|515209|-35796|W
WML|Wilmslow|WLMSL|533268|-22263|NW
WMN|Warminster|WRMNSTR|512068|-21767|SW
WMR|Widney Manor|WDNYMNR|523959|-17744|WM
WMS|Wemyss Bay|WEMYSSB|558761|-48891|S
WMW|Walthamstow Queens Road|WLTHQRD|515815|-238|L
WNC|Windsor & Eton Central|WINDSEC|514833|-6104|SE
WND|Wendover|WENDOVR|517618|-7474|SE
WNE|Wilnecote (Staffs)|WILNECT|526107|-16797|WM
WNF|Winchfield|WNCFILD|512850|-9070|SW
WNG|Waun-gron Park|WAUNGRN|514882|-32297|W
WNH|Warnham|WARNHAM|510929|-3295|SE
WNL|Whinhill|WHINH|559384|-47467|S
WNM|Weston Milton|WMILTON|513485|-29424|SW
WNN|Wennington|WENNGTN|541237|-25875|NW
WNP|Wanstead Park|WNSTDPK|515517|262|L
WNR|Windsor & Eton Riverside|WSORAER|514857|-6065|SE
WNS|Winnersh|WINERSH|514303|-8769|SE
WNT|Wandsworth Town|WDWTOWN|514610|-1881|L
WNW|West Norwood|WNORWOD|514317|-1038|L
WNY|White Notley|WNOTLEY|518389|5959|SE
WOB|Woburn Sands|WOBURNS|520182|-6541|SE
WOF|Worcester Foregate Street|WORCSFS|521951|-22216|WM
WOH|Woldingham|WLDNGHM|512902|-519|SE
WOK|Woking|WOKING|513185|-5570|SE
WOL|Wolverton|WLVR|520659|-8043|SE
WOM|Wombwell|WOMBWEL|535173|-14162|Y
WON|Walton-on-the-Naze|WONNAZE|518462|12677|SE
WOO|Wool|WOOL|506816|-22215|SW
WOP|Worcestershire Parkway|WORCPWY|521560|-21600|WM
WOR|Worle|WORLE|513580|-29096|SW
WOS|Worcester Shrub Hill|WORCSSH|521947|-22094|WM
WPE|Wapping|WAPPING|515044|-559|L
WPL|Worplesdon|WRPLSDN|512890|-5826|SE
WRB|Wrabness|WRABNES|519395|11715|SE
WRE|Wrenbury|WRENBRY|530194|-25959|NW
WRH|Worthing|WORTHNG|508185|-3762|SE
WRK|Worksop|WORKSOP|533115|-11228|EM
WRL|Wetheral|WETHERL|548838|-28317|NW
WRM|Wareham|WARHAM|506929|-21152|SW
WRN|West Runton|WRUNTON|529355|12455|EA
WRP|Warwick Parkway|WARWPWY|522861|-16121|WM
WRS|Wressle|WRESSLE|537729|-9243|Y
WRT|Worstead|WORSTED|527774|14041|EA
WRU|West Ruislip|WRUISLP|515698|-4378|L
WRW|Warwick|WARWICK|522865|-15819|WM
WRX|Wrexham General|WREXHMG|530502|-30024|W
WRY|Wraysbury|WRYSBRY|514577|-5419|SE
WSA|West Allerton|WALERTN|533691|-29070|NW
WSB|Westbury (Wilts)|WSTBRYW|512670|-21992|SW
WSE|Winchelsea|WINCHLS|509338|7023|SE
WSF|Winsford|WNSFD|531905|-24946|NW
WSH|Wishaw|WISHAW|557720|-39264|S
WSL|Walsall|WALSALL|525844|-19848|WM
WSM|Weston-super-Mare|WSMARE|513443|-29717|SW
WSR|Woodsmoor|WMOR|533865|-21421|NW
WST|Wood Street|WDST|515866|-24|L
WSU|West Sutton|WSUTTON|513659|-2052|L
WSW|Wandsworth Common|WANDCMN|514462|-1634|L
WTA|Wester Hailes|WHAILES|559143|-32843|S
WTB|Whitby|WTBY|544846|-6154|Y
WTC|Whitchurch (Shrops)|WCHR|529681|-26717|WM
WTE|Whitlocks End|WHLE|523918|-18515|WM
WTG|Watlington|WATLGTN|526732|3833|EA
WTH|Whitehaven|WHITHVN|545530|-35869|NW
WTI|Winnersh Triangle|WINETGL|514367|-8913|SE
WTL|Whitland|WHLAND|518180|-46144|W
WTM|Witham (Essex)|WITHAME|518060|6391|SE
WTN|Whitton|WHTTON|514496|-3577|L
WTO|Water Orton|WTRORTN|525186|-17431|WM
WTR|Wateringbury|WTRNGBY|512497|4225|SE
WTS|Whatstandwell|WATSTND|530833|-15041|EM
WTT|Witton (West Midlands)|WITTON|525124|-18844|WM
WTY|Witley|WITLEY|511332|-6458|SE
WVF|Wivelsfield|WVLSFLD|509643|-1208|SE
WVH|Wolverhampton|WVRMPTN|525878|-21195|WM
WWA|Woolwich Arsenal|WOLWCHA|514899|692|L
WWC|Woolwich|WOLWXR|514921|704|L
WWD|Woolwich Dockyard|WOLWCDY|514911|546|L
WWI|West Wickham|WWICKHM|513813|-144|L
WWL|Whitwell (Derbys)|WHWLL|532800|-12002|EM
WWO|West Worthing|WWRTHNG|508184|-3930|SE
WWR|Wandsworth Road|WNDSWRD|514702|-1385|L
WWW|Wootton Wawen|WOTONWN|522669|-17847|WM
WXC|Wrexham Central|WREXHMC|530462|-29991|W
WYB|Weybridge|WEYBDGE|513618|-4577|SE
WYE|Wye|WYEE|511850|9293|SE
WYL|Wylde Green|WYGN|525457|-18314|WM
WYM|Wylam|WYLAM|549750|-18141|NE
WYT|Wythall|WYTH|523799|-18655|WM
YAE|Yate|YATE|515406|-24325|SW
YAL|Yalding|YALDING|512265|4122|SE
YAT|Yatton|YATTON|513910|-28278|SW
YEO|Yeoford|YEOFORD|507769|-37271|SW
YET|Yetminster|YTMNSTR|508958|-25738|SW
YNW|Ynyswen|YNYSWEN|516650|-35216|W
YOK|Yoker|YOKER|558926|-43863|S
YRD|Yardley Wood|YRDLYWD|524215|-18544|WM
YRK|York|YORK|539580|-10932|Y
YRM|Yarm|YAAM|544939|-13515|NE
YRT|Yorton|YORTON|528090|-27365|WM
YSM|Ystrad Mynach|YSTRADM|516409|-32413|W
YSR|Ystrad Rhondda|YTRHOND|516436|-34667|W
YVJ|Yeovil Junction|YOVILJN|509247|-26125|SW
YVP|Yeovil Pen Mill|YOVILPM|509445|-26134|SW
ZCW|Canada Water|CNDAW|514980|-497|L
ZFD|Farringdon|FRNDNLT|515202|-1052|L
ZLW|Whitechapel|WCHAPEL|515195|-598|L`;
