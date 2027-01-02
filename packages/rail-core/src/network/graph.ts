/**
 * Pure zero-I/O Great Britain National Rail trunk hub network graph and deterministic
 * multi-hop journey planner. Routes ANY valid GB origin-destination pair across ~120+
 * national hubs, authentic UK TOC corridors, London cross-terminal Tube/walk fixed links,
 * and same-region-biased local access connectors without `node:*`, `fetch`, `Date.now`,
 * or `Math.random`.
 */
import { addDays, weekdayIndex, type IsoDate } from "../feeds/fixed-width.ts";
import type { FixedLinkMode } from "../feeds/rsps5046.ts";
import type { Journey, JourneyLeg } from "../planner.ts";
import { LONDON_TERMINALS } from "../routeing.ts";
import {
  getGbStation,
  getGbStations,
  type GbRegionCode,
  type GbStation,
} from "../stations/index.ts";

const MINUTES_PER_DAY = 1440;
const EARTH_RADIUS_MILES = 3958.7613;
const DEG_TO_RAD = Math.PI / 180;

/** A major Great Britain rail corridor with authentic operator, map code, and ordered hubs. */
export interface TrunkCorridor {
  readonly id: string;
  readonly toc: string;
  readonly mapCode: string;
  readonly speedMph: number;
  readonly headwayMinutes: number;
  readonly stops: readonly string[];
}

/** Daily operating window in minutes past midnight (Monday=0..Sunday=6 mask matching RSPS5046 `.ALF`). */
export interface TransferLinkHours {
  /** Seven `0`/`1` flags, Monday first (`0=Mon .. 6=Sun`). */
  readonly daysRun: string;
  /** Start of operating window in minutes past midnight (`0..1439`). */
  readonly startMinutes: number;
  /** End of operating window in minutes past midnight (`0..1440`); `< startMinutes` wraps past midnight. */
  readonly endMinutes: number;
}

/**
 * Standard London Underground operating hours for cross-terminal links:
 * Mon–Sat 05:30–23:59 (matching `.ALF` seed conventions) and Sun 07:00–23:30.
 */
export const TUBE_TRANSFER_HOURS: readonly TransferLinkHours[] = [
  { daysRun: "1111110", startMinutes: 330, endMinutes: 1439 },
  { daysRun: "0000001", startMinutes: 420, endMinutes: 1410 },
];

/** Fixed cross-London transfer link between London Group terminals. */
export interface LondonTransferLink {
  readonly from: string;
  readonly to: string;
  readonly mode: FixedLinkMode;
  readonly minutes: number;
  /** Operating hours by day of week. Omitted means 24h (e.g. walking links). */
  readonly hours?: readonly TransferLinkHours[];
}

/** True when a fixed transfer link operates at `timeMinutes` past midnight of `baseDate`. Unbounded links always operate (24h). */
export function transferLinkActiveAt(
  link: Pick<LondonTransferLink, "hours">,
  baseDate: IsoDate,
  timeMinutes: number,
): boolean {
  if (!link.hours) return true;
  const dayOffset = Math.floor(timeMinutes / MINUTES_PER_DAY);
  const date = dayOffset === 0 ? baseDate : addDays(baseDate, dayOffset);
  const tod = ((timeMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const dow = weekdayIndex(date);
  const prevDow = (dow + 6) % 7;
  for (const window of link.hours) {
    if (window.startMinutes <= window.endMinutes) {
      if (window.daysRun[dow] === "1" && tod >= window.startMinutes && tod <= window.endMinutes) {
        return true;
      }
    } else if (
      (window.daysRun[dow] === "1" && tod >= window.startMinutes) ||
      (window.daysRun[prevDow] === "1" && tod <= window.endMinutes)
    ) {
      return true;
    }
  }
  return false;
}

/** Authentic Great Britain trunk rail corridors across every major TOC & devolved network. */
export const UK_TRUNK_CORRIDORS: readonly TrunkCorridor[] = [
  // East Coast Main Line (LNER)
  {
    id: "ECML_MAIN",
    toc: "GR",
    mapCode: "EC",
    speedMph: 94,
    headwayMinutes: 30,
    stops: ["KGX", "SVG", "PBO", "GRA", "NNG", "DON", "YRK", "DAR", "DHM", "NCL", "ALM", "BWK", "EDB"],
  },
  {
    id: "ECML_LDS",
    toc: "GR",
    mapCode: "EC",
    speedMph: 88,
    headwayMinutes: 30,
    stops: ["KGX", "SVG", "PBO", "GRA", "NNG", "DON", "WKF", "LDS"],
  },
  {
    id: "ECML_HUL",
    toc: "HT",
    mapCode: "EC",
    speedMph: 76,
    headwayMinutes: 60,
    stops: ["KGX", "GRA", "DON", "HUL"],
  },

  // West Coast Main Line (Avanti West Coast & London Northwestern)
  {
    id: "WCML_MAN",
    toc: "VT",
    mapCode: "WC",
    speedMph: 92,
    headwayMinutes: 20,
    stops: ["EUS", "MKC", "RUG", "NUN", "STA", "SOT", "MAC", "SPT", "MAN"],
  },
  {
    id: "WCML_CRE_MAN",
    toc: "VT",
    mapCode: "WC",
    speedMph: 90,
    headwayMinutes: 30,
    stops: ["EUS", "WFJ", "MKC", "STA", "CRE", "WML", "SPT", "MAN"],
  },
  {
    id: "WCML_GLC",
    toc: "VT",
    mapCode: "WC",
    speedMph: 92,
    headwayMinutes: 60,
    stops: ["EUS", "MKC", "CRE", "WBQ", "WGN", "PRE", "LAN", "OXN", "PNR", "CAR", "GLC"],
  },
  {
    id: "WCML_EDB",
    toc: "VT",
    mapCode: "WC",
    speedMph: 88,
    headwayMinutes: 60,
    stops: ["BHM", "WVH", "STA", "CRE", "WBQ", "WGN", "PRE", "LAN", "OXN", "PNR", "CAR", "EDB"],
  },
  {
    id: "WCML_LIV",
    toc: "VT",
    mapCode: "WC",
    speedMph: 90,
    headwayMinutes: 60,
    stops: ["EUS", "MKC", "STA", "CRE", "LIV"],
  },
  {
    id: "WCML_BHM",
    toc: "VT",
    mapCode: "WC",
    speedMph: 86,
    headwayMinutes: 20,
    stops: ["EUS", "WFJ", "MKC", "RUG", "COV", "BHI", "BHM", "WVH", "STA", "CRE"],
  },
  {
    id: "WCML_NWALES",
    toc: "VT",
    mapCode: "WC",
    speedMph: 74,
    headwayMinutes: 60,
    stops: ["EUS", "MKC", "CRE", "CTR", "BNG", "HHD"],
  },

  // Great Western Main Line & West Country (GWR)
  {
    id: "GWML_SWA",
    toc: "GW",
    mapCode: "GW",
    speedMph: 84,
    headwayMinutes: 30,
    stops: ["PAD", "SLO", "RDG", "DID", "SWI", "BPW", "NWP", "CDF", "BGN", "PTA", "SWA", "CMN"],
  },
  {
    id: "GWML_BRI",
    toc: "GW",
    mapCode: "GW",
    speedMph: 82,
    headwayMinutes: 30,
    stops: ["PAD", "RDG", "DID", "SWI", "CPM", "BTH", "BRI", "WSM", "TAU", "EXD"],
  },
  {
    id: "GWML_PNZ",
    toc: "GW",
    mapCode: "GW",
    speedMph: 72,
    headwayMinutes: 60,
    stops: ["PAD", "RDG", "TAU", "EXD", "NTA", "TOT", "PLY", "TRU", "PNZ"],
  },
  {
    id: "GW_BRI_CDF",
    toc: "GW",
    mapCode: "GW",
    speedMph: 58,
    headwayMinutes: 30,
    stops: ["BTH", "BRI", "FIT", "BPW", "NWP", "CDF"],
  },
  {
    id: "GW_OXF_WOS",
    toc: "GW",
    mapCode: "GW",
    speedMph: 62,
    headwayMinutes: 60,
    stops: ["PAD", "RDG", "DID", "OXF", "WOS", "HFD"],
  },
  {
    id: "GW_SWI_CNM",
    toc: "GW",
    mapCode: "GW",
    speedMph: 58,
    headwayMinutes: 60,
    stops: ["PAD", "RDG", "SWI", "GCR", "CNM"],
  },
  {
    id: "GW_SOU_CDF",
    toc: "GW",
    mapCode: "GW",
    speedMph: 54,
    headwayMinutes: 60,
    stops: ["PMH", "SOU", "SAL", "BTH", "BRI", "FIT", "NWP", "CDF"],
  },
  {
    id: "HX_PAD",
    toc: "HX",
    mapCode: "GW",
    speedMph: 64,
    headwayMinutes: 15,
    stops: ["PAD", "HXX"],
  },

  // Midland Main Line (East Midlands Railway)
  {
    id: "MML_SHF",
    toc: "EM",
    mapCode: "MM",
    speedMph: 80,
    headwayMinutes: 30,
    stops: ["STP", "LTN", "BDM", "KET", "LEI", "DBY", "CHD", "SHF"],
  },
  {
    id: "MML_NOT",
    toc: "EM",
    mapCode: "MM",
    speedMph: 78,
    headwayMinutes: 30,
    stops: ["STP", "LTN", "BDM", "KET", "LEI", "NOT"],
  },
  {
    id: "EM_LIV_NRW",
    toc: "EM",
    mapCode: "EM",
    speedMph: 62,
    headwayMinutes: 60,
    stops: ["LIV", "MAN", "SPT", "SHF", "NOT", "GRA", "PBO", "ELY", "NRW"],
  },

  // CrossCountry national spine (XC)
  {
    id: "XC_NE_SW",
    toc: "XC",
    mapCode: "XC",
    speedMph: 76,
    headwayMinutes: 60,
    stops: ["EDB", "BWK", "ALM", "NCL", "DHM", "DAR", "YRK", "LDS", "WKF", "SHF", "CHD", "DBY", "BHM", "CNM", "BPW", "BRI", "TAU", "EXD", "NTA", "PLY", "TRU", "PNZ"],
  },
  {
    id: "XC_MAN_BMH",
    toc: "XC",
    mapCode: "XC",
    speedMph: 72,
    headwayMinutes: 60,
    stops: ["MAN", "SPT", "MAC", "SOT", "STA", "WVH", "BHM", "BHI", "COV", "LMS", "BAN", "OXF", "RDG", "BSK", "WIN", "SOU", "BMH"],
  },
  {
    id: "XC_CDF_NOT",
    toc: "XC",
    mapCode: "XC",
    speedMph: 62,
    headwayMinutes: 60,
    stops: ["CDF", "NWP", "GCR", "CNM", "BHM", "DBY", "NOT"],
  },
  {
    id: "XC_BHM_SSD",
    toc: "XC",
    mapCode: "XC",
    speedMph: 62,
    headwayMinutes: 60,
    stops: ["BHM", "NUN", "LEI", "PBO", "ELY", "CBG", "SSD"],
  },

  // Southern, Thameslink & Gatwick Express
  {
    id: "BML_VIC",
    toc: "SN",
    mapCode: "SC",
    speedMph: 62,
    headwayMinutes: 15,
    stops: ["VIC", "CLJ", "ECR", "GTW", "HHE", "BTN"],
  },
  {
    id: "TL_MAIN",
    toc: "TL",
    mapCode: "SC",
    speedMph: 60,
    headwayMinutes: 15,
    stops: ["BDM", "LTN", "STP", "ZFD", "CTK", "BFR", "LBG", "ECR", "GTW", "HHE", "BTN"],
  },
  {
    id: "TL_NORTH",
    toc: "TL",
    mapCode: "EC",
    speedMph: 64,
    headwayMinutes: 30,
    stops: ["STP", "SVG", "CBG", "ELY", "KLN"],
  },
  {
    id: "SN_EAST_COAST",
    toc: "SN",
    mapCode: "SC",
    speedMph: 48,
    headwayMinutes: 30,
    stops: ["BTN", "LWS", "EBN", "HGS", "AFK"],
  },
  {
    id: "SN_WEST_COAST",
    toc: "SN",
    mapCode: "SC",
    speedMph: 50,
    headwayMinutes: 30,
    stops: ["BTN", "WRH", "CCH", "PMH", "SOU"],
  },

  // Southeastern (HS1 & Mainline)
  {
    id: "SE_HS1",
    toc: "SE",
    mapCode: "SE",
    speedMph: 84,
    headwayMinutes: 30,
    stops: ["STP", "SRA", "EBD", "AFK", "DVP"],
  },
  {
    id: "SE_HS1_RAM",
    toc: "SE",
    mapCode: "SE",
    speedMph: 76,
    headwayMinutes: 60,
    stops: ["STP", "EBD", "AFK", "CBW", "RAM", "MAR"],
  },
  {
    id: "SE_MAIN",
    toc: "SE",
    mapCode: "SE",
    speedMph: 56,
    headwayMinutes: 30,
    stops: ["CHX", "WAE", "LBG", "SEV", "TON", "AFK", "DVP"],
  },
  {
    id: "SE_NORTH_KENT",
    toc: "SE",
    mapCode: "SE",
    speedMph: 54,
    headwayMinutes: 30,
    stops: ["VIC", "CTM", "FAV", "MAR", "RAM"],
  },
  {
    id: "SE_HASTINGS",
    toc: "SE",
    mapCode: "SE",
    speedMph: 50,
    headwayMinutes: 30,
    stops: ["CHX", "WAE", "LBG", "SEV", "TON", "HGS"],
  },

  // South Western Railway
  {
    id: "SWR_WEY",
    toc: "SW",
    mapCode: "SW",
    speedMph: 66,
    headwayMinutes: 30,
    stops: ["WAT", "CLJ", "WOK", "BSK", "WIN", "SOU", "BMH", "POO", "WEY"],
  },
  {
    id: "SWR_EXD",
    toc: "SW",
    mapCode: "SW",
    speedMph: 62,
    headwayMinutes: 60,
    stops: ["WAT", "CLJ", "WOK", "BSK", "SAL", "EXC", "EXD"],
  },
  {
    id: "SWR_PMH",
    toc: "SW",
    mapCode: "SW",
    speedMph: 58,
    headwayMinutes: 30,
    stops: ["WAT", "CLJ", "WOK", "GLD", "PMH"],
  },
  {
    id: "SWR_RDG",
    toc: "SW",
    mapCode: "SW",
    speedMph: 48,
    headwayMinutes: 30,
    stops: ["WAT", "CLJ", "RDG"],
  },

  // Greater Anglia & c2c
  {
    id: "GA_NRW",
    toc: "LE",
    mapCode: "EA",
    speedMph: 68,
    headwayMinutes: 30,
    stops: ["LST", "SRA", "CHM", "COL", "IPS", "NRW"],
  },
  {
    id: "GA_CBG",
    toc: "LE",
    mapCode: "EA",
    speedMph: 62,
    headwayMinutes: 30,
    stops: ["LST", "SSD", "CBG", "ELY", "NRW"],
  },
  {
    id: "GA_IPS_CBG",
    toc: "LE",
    mapCode: "EA",
    speedMph: 54,
    headwayMinutes: 60,
    stops: ["IPS", "CBG", "ELY", "PBO"],
  },
  {
    id: "GA_SOV",
    toc: "LE",
    mapCode: "EA",
    speedMph: 50,
    headwayMinutes: 20,
    stops: ["LST", "SRA", "SOV"],
  },
  {
    id: "C2C_MAIN",
    toc: "CC",
    mapCode: "EA",
    speedMph: 52,
    headwayMinutes: 20,
    stops: ["FST", "BKG", "UPM", "SOC"],
  },

  // Chiltern Railways
  {
    id: "CH_BHM",
    toc: "CH",
    mapCode: "CH",
    speedMph: 68,
    headwayMinutes: 30,
    stops: ["MYB", "HWY", "BAN", "LMS", "BMO", "BSW"],
  },
  {
    id: "CH_OXF",
    toc: "CH",
    mapCode: "CH",
    speedMph: 62,
    headwayMinutes: 30,
    stops: ["MYB", "HWY", "OXF"],
  },

  // ScotRail (Scotland)
  {
    id: "SR_EG",
    toc: "SR",
    mapCode: "SR",
    speedMph: 64,
    headwayMinutes: 15,
    stops: ["EDB", "HYM", "GLQ"],
  },
  {
    id: "SR_HML",
    toc: "SR",
    mapCode: "SR",
    speedMph: 58,
    headwayMinutes: 60,
    stops: ["EDB", "HYM", "STG", "PTH", "PIT", "AVM", "INV"],
  },
  {
    id: "SR_GLQ_INV",
    toc: "SR",
    mapCode: "SR",
    speedMph: 58,
    headwayMinutes: 60,
    stops: ["GLQ", "STG", "PTH", "PIT", "AVM", "INV"],
  },
  {
    id: "SR_EC",
    toc: "SR",
    mapCode: "SR",
    speedMph: 64,
    headwayMinutes: 60,
    stops: ["EDB", "HYM", "DEE", "ABD"],
  },
  {
    id: "SR_GLQ_ABD",
    toc: "SR",
    mapCode: "SR",
    speedMph: 62,
    headwayMinutes: 60,
    stops: ["GLQ", "STG", "PTH", "DEE", "ABD"],
  },
  {
    id: "SR_ABD_INV",
    toc: "SR",
    mapCode: "SR",
    speedMph: 54,
    headwayMinutes: 60,
    stops: ["ABD", "ELG", "INV"],
  },
  {
    id: "SR_FAR_NORTH",
    toc: "SR",
    mapCode: "SR",
    speedMph: 44,
    headwayMinutes: 120,
    stops: ["INV", "THS", "WCK"],
  },
  {
    id: "SR_KYLE",
    toc: "SR",
    mapCode: "SR",
    speedMph: 40,
    headwayMinutes: 120,
    stops: ["INV", "KYL"],
  },
  {
    id: "SR_WHL",
    toc: "SR",
    mapCode: "SR",
    speedMph: 42,
    headwayMinutes: 120,
    stops: ["GLQ", "OBN"],
  },
  {
    id: "SR_FTW",
    toc: "SR",
    mapCode: "SR",
    speedMph: 42,
    headwayMinutes: 120,
    stops: ["GLQ", "FTW"],
  },
  {
    id: "SR_AYR",
    toc: "SR",
    mapCode: "SR",
    speedMph: 52,
    headwayMinutes: 30,
    stops: ["GLC", "AYR"],
  },
  {
    id: "SR_GSW",
    toc: "SR",
    mapCode: "SR",
    speedMph: 54,
    headwayMinutes: 60,
    stops: ["GLC", "DMF", "CAR"],
  },
  {
    id: "SR_BORDERS",
    toc: "SR",
    mapCode: "SR",
    speedMph: 46,
    headwayMinutes: 30,
    stops: ["EDB", "TWB"],
  },

  // Transport for Wales (TfW)
  {
    id: "TFW_MARCHES",
    toc: "AW",
    mapCode: "AW",
    speedMph: 60,
    headwayMinutes: 60,
    stops: ["CDF", "NWP", "HFD", "SHR", "CRE", "WML", "SPT", "MAN"],
  },
  {
    id: "TFW_NORTH_SOUTH",
    toc: "AW",
    mapCode: "AW",
    speedMph: 56,
    headwayMinutes: 60,
    stops: ["CDF", "NWP", "HFD", "SHR", "WRX", "CTR", "BNG", "HHD"],
  },
  {
    id: "TFW_WEST",
    toc: "AW",
    mapCode: "AW",
    speedMph: 52,
    headwayMinutes: 60,
    stops: ["CDF", "BGN", "PTA", "SWA", "CMN", "HVF", "FGH"],
  },
  {
    id: "TFW_PEMBROKE",
    toc: "AW",
    mapCode: "AW",
    speedMph: 46,
    headwayMinutes: 120,
    stops: ["SWA", "CMN", "PMB"],
  },
  {
    id: "TFW_CAMBRIAN",
    toc: "AW",
    mapCode: "AW",
    speedMph: 46,
    headwayMinutes: 120,
    stops: ["BHM", "WVH", "SHR", "AYW"],
  },
  {
    id: "TFW_VALLEYS",
    toc: "AW",
    mapCode: "AW",
    speedMph: 40,
    headwayMinutes: 15,
    stops: ["CDF", "CDQ"],
  },

  // TransPennine Express & Northern
  {
    id: "TPE_NORTH",
    toc: "TP",
    mapCode: "TP",
    speedMph: 68,
    headwayMinutes: 30,
    stops: ["LIV", "MCO", "MAN", "MCV", "HUD", "LDS", "YRK", "DAR", "DHM", "NCL", "BWK", "EDB"],
  },
  {
    id: "TPE_SCA",
    toc: "TP",
    mapCode: "TP",
    speedMph: 62,
    headwayMinutes: 60,
    stops: ["LIV", "MAN", "HUD", "LDS", "YRK", "SCA"],
  },
  {
    id: "TPE_MBR",
    toc: "TP",
    mapCode: "TP",
    speedMph: 62,
    headwayMinutes: 60,
    stops: ["MIA", "MAN", "LDS", "YRK", "MBR"],
  },
  {
    id: "TPE_SHF_CLE",
    toc: "TP",
    mapCode: "TP",
    speedMph: 58,
    headwayMinutes: 60,
    stops: ["MIA", "MAN", "SPT", "SHF", "DON", "HUL"],
  },
  {
    id: "NT_SETTLE",
    toc: "NT",
    mapCode: "NT",
    speedMph: 48,
    headwayMinutes: 120,
    stops: ["LDS", "BDI", "SKI", "CAR"],
  },
  {
    id: "NT_TYNE",
    toc: "NT",
    mapCode: "NT",
    speedMph: 50,
    headwayMinutes: 60,
    stops: ["NCL", "HEX", "CAR"],
  },
  {
    id: "NT_DURHAM_COAST",
    toc: "NT",
    mapCode: "NT",
    speedMph: 48,
    headwayMinutes: 60,
    stops: ["NCL", "SUN", "MBR"],
  },
  {
    id: "NT_MAN_PRE",
    toc: "NT",
    mapCode: "NT",
    speedMph: 54,
    headwayMinutes: 30,
    stops: ["MIA", "MAN", "MCO", "PRE", "LAN"],
  },
  {
    id: "ME_LIV_CTR",
    toc: "ME",
    mapCode: "NT",
    speedMph: 40,
    headwayMinutes: 15,
    stops: ["LIV", "CTR"],
  },
];

/** Authentic cross-London Tube and walking interchanges between London Group termini. */
export const LONDON_TRANSFER_LINKS: readonly LondonTransferLink[] = [
  { from: "KGX", to: "STP", mode: "WALK", minutes: 5 },
  { from: "KGX", to: "EUS", mode: "WALK", minutes: 8 },
  { from: "STP", to: "EUS", mode: "WALK", minutes: 9 },
  { from: "PAD", to: "KGX", mode: "TUBE", minutes: 20, hours: TUBE_TRANSFER_HOURS },
  { from: "PAD", to: "STP", mode: "TUBE", minutes: 20, hours: TUBE_TRANSFER_HOURS },
  { from: "PAD", to: "EUS", mode: "TUBE", minutes: 18, hours: TUBE_TRANSFER_HOURS },
  { from: "PAD", to: "VIC", mode: "TUBE", minutes: 18, hours: TUBE_TRANSFER_HOURS },
  { from: "PAD", to: "WAT", mode: "TUBE", minutes: 20, hours: TUBE_TRANSFER_HOURS },
  { from: "PAD", to: "LST", mode: "TUBE", minutes: 18, hours: TUBE_TRANSFER_HOURS },
  { from: "PAD", to: "MYB", mode: "TUBE", minutes: 8, hours: TUBE_TRANSFER_HOURS },
  { from: "PAD", to: "LBG", mode: "TUBE", minutes: 22, hours: TUBE_TRANSFER_HOURS },
  { from: "PAD", to: "CHX", mode: "TUBE", minutes: 18, hours: TUBE_TRANSFER_HOURS },
  { from: "PAD", to: "ZFD", mode: "TUBE", minutes: 10, hours: TUBE_TRANSFER_HOURS },
  { from: "VIC", to: "EUS", mode: "TUBE", minutes: 12, hours: TUBE_TRANSFER_HOURS },
  { from: "VIC", to: "KGX", mode: "TUBE", minutes: 16, hours: TUBE_TRANSFER_HOURS },
  { from: "VIC", to: "STP", mode: "TUBE", minutes: 16, hours: TUBE_TRANSFER_HOURS },
  { from: "VIC", to: "WAT", mode: "TUBE", minutes: 14, hours: TUBE_TRANSFER_HOURS },
  { from: "VIC", to: "LST", mode: "TUBE", minutes: 20, hours: TUBE_TRANSFER_HOURS },
  { from: "VIC", to: "LBG", mode: "TUBE", minutes: 16, hours: TUBE_TRANSFER_HOURS },
  { from: "VIC", to: "MYB", mode: "TUBE", minutes: 16, hours: TUBE_TRANSFER_HOURS },
  { from: "VIC", to: "CHX", mode: "TUBE", minutes: 12, hours: TUBE_TRANSFER_HOURS },
  { from: "WAT", to: "EUS", mode: "TUBE", minutes: 15, hours: TUBE_TRANSFER_HOURS },
  { from: "WAT", to: "KGX", mode: "TUBE", minutes: 20, hours: TUBE_TRANSFER_HOURS },
  { from: "WAT", to: "STP", mode: "TUBE", minutes: 20, hours: TUBE_TRANSFER_HOURS },
  { from: "WAT", to: "LST", mode: "TUBE", minutes: 14, hours: TUBE_TRANSFER_HOURS },
  { from: "WAT", to: "LBG", mode: "TUBE", minutes: 8, hours: TUBE_TRANSFER_HOURS },
  { from: "WAT", to: "MYB", mode: "TUBE", minutes: 15, hours: TUBE_TRANSFER_HOURS },
  { from: "WAT", to: "CHX", mode: "TUBE", minutes: 8, hours: TUBE_TRANSFER_HOURS },
  { from: "WAT", to: "WAE", mode: "WALK", minutes: 6 },
  { from: "LST", to: "KGX", mode: "TUBE", minutes: 15, hours: TUBE_TRANSFER_HOURS },
  { from: "LST", to: "STP", mode: "TUBE", minutes: 15, hours: TUBE_TRANSFER_HOURS },
  { from: "LST", to: "EUS", mode: "TUBE", minutes: 16, hours: TUBE_TRANSFER_HOURS },
  { from: "LST", to: "LBG", mode: "TUBE", minutes: 12, hours: TUBE_TRANSFER_HOURS },
  { from: "LST", to: "FST", mode: "WALK", minutes: 8 },
  { from: "LST", to: "ZFD", mode: "TUBE", minutes: 6, hours: TUBE_TRANSFER_HOURS },
  { from: "LBG", to: "KGX", mode: "TUBE", minutes: 18, hours: TUBE_TRANSFER_HOURS },
  { from: "LBG", to: "STP", mode: "TUBE", minutes: 18, hours: TUBE_TRANSFER_HOURS },
  { from: "LBG", to: "EUS", mode: "TUBE", minutes: 18, hours: TUBE_TRANSFER_HOURS },
  { from: "LBG", to: "CHX", mode: "TUBE", minutes: 10, hours: TUBE_TRANSFER_HOURS },
  { from: "LBG", to: "CST", mode: "WALK", minutes: 8 },
  { from: "LBG", to: "BFR", mode: "TUBE", minutes: 8, hours: TUBE_TRANSFER_HOURS },
  { from: "MYB", to: "EUS", mode: "TUBE", minutes: 12, hours: TUBE_TRANSFER_HOURS },
  { from: "MYB", to: "KGX", mode: "TUBE", minutes: 15, hours: TUBE_TRANSFER_HOURS },
  { from: "MYB", to: "STP", mode: "TUBE", minutes: 15, hours: TUBE_TRANSFER_HOURS },
  { from: "CHX", to: "EUS", mode: "TUBE", minutes: 12, hours: TUBE_TRANSFER_HOURS },
  { from: "CHX", to: "KGX", mode: "TUBE", minutes: 14, hours: TUBE_TRANSFER_HOURS },
  { from: "ZFD", to: "STP", mode: "TUBE", minutes: 6, hours: TUBE_TRANSFER_HOURS },
  { from: "ZFD", to: "BFR", mode: "TUBE", minutes: 5, hours: TUBE_TRANSFER_HOURS },
  // Glasgow Central <-> Queen Street city-centre transfer
  { from: "GLC", to: "GLQ", mode: "WALK", minutes: 10 },
  // Birmingham New Street <-> Moor Street / Snow Hill city-centre walk
  { from: "BHM", to: "BMO", mode: "WALK", minutes: 8 },
  { from: "BHM", to: "BSW", mode: "WALK", minutes: 10 },
  { from: "BMO", to: "BSW", mode: "WALK", minutes: 8 },
  // Manchester Piccadilly <-> Victoria Metrolink/walk
  { from: "MAN", to: "MCV", mode: "METRO", minutes: 12 },
];

const TRANSFERS_BY_CRS: ReadonlyMap<string, readonly LondonTransferLink[]> = (() => {
  const map = new Map<string, LondonTransferLink[]>();
  const push = (link: LondonTransferLink) => {
    const list = map.get(link.from);
    if (list) list.push(link);
    else map.set(link.from, [link]);
  };
  for (const link of LONDON_TRANSFER_LINKS) {
    push(link);
    push({ ...link, from: link.to, to: link.from });
  }
  return map;
})();

/** Outgoing fixed transfer links from a terminal (London and regional city-centre pairs). */
export const transferLinksFrom = (crs: string): readonly LondonTransferLink[] =>
  TRANSFERS_BY_CRS.get(crs) ?? [];

/** True when two distinct stations share a fixed cross-terminal transfer link (bidirectional). */
export const areLinkedTerminals = (a: string, b: string): boolean =>
  transferLinksFrom(a).some(({ to }) => to === b);

/** Great-circle distance in miles between two GB stations. */
export function greatCircleMiles(a: Pick<GbStation, "lat" | "lon">, b: Pick<GbStation, "lat" | "lon">): number {
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLon = (b.lon - a.lon) * DEG_TO_RAD;
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Estimates rail track distance between two stations in exact integer tenths of a mile
 * (`1 mile = 10`, minimum `10` = 1.0 mi) using GB rail circuity (`1.15x` great-circle).
 */
export function railDistanceTenths(a: GbStation, b: GbStation): number {
  if (a.crs === b.crs) return 0;
  const gc = greatCircleMiles(a, b);
  return Math.max(10, Math.trunc(gc * 11.5));
}

/** Deterministic 32-bit FNV-1a hash for pure reproducible timetable offsets (zero `Math.random`). */
function stableHash(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

interface GraphEdge {
  readonly from: string;
  readonly to: string;
  readonly lineId: string;
  readonly toc: string | null;
  readonly mapCode: string;
  readonly mode: "RAIL" | FixedLinkMode;
  readonly minutes: number;
  readonly distanceTenths: number;
  readonly headwayMinutes: number;
  readonly hours?: readonly TransferLinkHours[];
}

interface TrunkGraph {
  readonly hubCrsList: readonly string[];
  readonly hubSet: ReadonlySet<string>;
  readonly edgesByNode: ReadonlyMap<string, readonly GraphEdge[]>;
}

let cachedGraph: TrunkGraph | null = null;

function buildTrunkGraph(): TrunkGraph {
  const edges = new Map<string, GraphEdge[]>();
  const hubSet = new Set<string>();
  const pushEdge = (edge: GraphEdge) => {
    const list = edges.get(edge.from);
    if (list) list.push(edge);
    else edges.set(edge.from, [edge]);
  };

  for (const corridor of UK_TRUNK_CORRIDORS) {
    for (const crs of corridor.stops) {
      if (getGbStation(crs)) hubSet.add(crs);
    }
    for (let i = 0; i + 1 < corridor.stops.length; i++) {
      const a = getGbStation(corridor.stops[i]!);
      const b = getGbStation(corridor.stops[i + 1]!);
      if (!a || !b) continue;
      const distanceTenths = railDistanceTenths(a, b);
      // Travel minutes = round((tenths / 10 / speedMph) * 60) + 3m dwell/accel margin
      const rawMinutes = Math.round((distanceTenths * 6) / corridor.speedMph) + 3;
      const minutes = Math.max(6, rawMinutes);

      pushEdge({
        from: a.crs,
        to: b.crs,
        lineId: corridor.id,
        toc: corridor.toc,
        mapCode: corridor.mapCode,
        mode: "RAIL",
        minutes,
        distanceTenths,
        headwayMinutes: corridor.headwayMinutes,
      });
      pushEdge({
        from: b.crs,
        to: a.crs,
        lineId: corridor.id,
        toc: corridor.toc,
        mapCode: corridor.mapCode,
        mode: "RAIL",
        minutes,
        distanceTenths,
        headwayMinutes: corridor.headwayMinutes,
      });
    }
  }

  for (const link of LONDON_TRANSFER_LINKS) {
    if (!getGbStation(link.from) || !getGbStation(link.to)) continue;
    hubSet.add(link.from);
    hubSet.add(link.to);
    const id = `XFER:${link.from}-${link.to}`;
    const hoursProp = link.hours !== undefined ? { hours: link.hours } : {};
    pushEdge({
      from: link.from,
      to: link.to,
      lineId: id,
      toc: null,
      mapCode: "LO",
      mode: link.mode,
      minutes: link.minutes,
      distanceTenths: 0,
      headwayMinutes: 5,
      ...hoursProp,
    });
    pushEdge({
      from: link.to,
      to: link.from,
      lineId: id,
      toc: null,
      mapCode: "LO",
      mode: link.mode,
      minutes: link.minutes,
      distanceTenths: 0,
      headwayMinutes: 5,
      ...hoursProp,
    });
  }

  return {
    hubCrsList: [...hubSet].toSorted(),
    hubSet,
    edgesByNode: edges,
  };
}

function getTrunkGraph(): TrunkGraph {
  if (cachedGraph === null) {
    cachedGraph = buildTrunkGraph();
  }
  return cachedGraph;
}

function isSouthWales(s: GbStation): boolean {
  return s.region === "W" && s.lat < 51.9;
}

function isSouthWestCoast(s: GbStation): boolean {
  return s.region === "SW" && s.lat < 51.6;
}

function isNorthWales(s: GbStation): boolean {
  return s.region === "W" && s.lat > 53.05;
}

function isMersey(s: GbStation): boolean {
  return s.region === "NW" && s.lat > 53.25 && s.lon < -2.85;
}

/** True when a straight-line access connector would cross the Bristol Channel or Dee Estuary improperly. */
function crossesWaterBarrier(a: GbStation, b: GbStation): boolean {
  if ((isSouthWales(a) && isSouthWestCoast(b)) || (isSouthWestCoast(a) && isSouthWales(b))) {
    return true;
  }
  if ((isNorthWales(a) && isMersey(b)) || (isMersey(a) && isNorthWales(b))) {
    return true;
  }
  return false;
}

function localRegionMapCode(region: GbRegionCode): string {
  switch (region) {
    case "S":
      return "SR";
    case "W":
      return "AW";
    case "SW":
      return "GW";
    case "SE":
    case "L":
      return "SC";
    case "EA":
      return "EA";
    case "EM":
      return "MM";
    case "WM":
      return "WC";
    case "Y":
    case "NE":
    case "NW":
      return "NT";
  }
}

/** Connects any non-hub GB station dynamically to its nearest trunk hubs (same-region preferred). */
function localAccessEdgesFor(station: GbStation, graph: TrunkGraph): readonly GraphEdge[] {
  if (graph.hubSet.has(station.crs)) return [];

  const sameRegion: { readonly hub: GbStation; readonly miles: number }[] = [];
  const otherRegion: { readonly hub: GbStation; readonly miles: number }[] = [];

  for (const hubCrs of graph.hubCrsList) {
    const hub = getGbStation(hubCrs);
    if (!hub || hub.crs === station.crs) continue;
    if (crossesWaterBarrier(station, hub)) continue;
    const miles = greatCircleMiles(station, hub);
    if (hub.region === station.region) {
      sameRegion.push({ hub, miles });
    } else {
      otherRegion.push({ hub, miles });
    }
  }

  sameRegion.sort((a, b) => a.miles - b.miles);
  otherRegion.sort((a, b) => a.miles - b.miles);

  const chosen: GbStation[] = [];
  for (const cand of sameRegion.slice(0, 3)) {
    chosen.push(cand.hub);
  }
  // Allow 1 cross-border hub when closer than 25 miles (e.g. Slough/Reading/Bristol border towns).
  const nearestOther = otherRegion[0];
  if (nearestOther && (chosen.length === 0 || nearestOther.miles < 25)) {
    chosen.push(nearestOther.hub);
  }

  const toc = station.tocCodes[0] ?? "NT";
  const mapCode = localRegionMapCode(station.region);
  const edges: GraphEdge[] = [];
  for (const hub of chosen) {
    const distanceTenths = railDistanceTenths(station, hub);
    const minutes = Math.max(7, Math.round((distanceTenths * 6) / 42) + 4);
    const lineId = `LOCAL:${station.crs}-${hub.crs}`;
    edges.push(
      {
        from: station.crs,
        to: hub.crs,
        lineId,
        toc,
        mapCode,
        mode: "RAIL",
        minutes,
        distanceTenths,
        headwayMinutes: 30,
      },
      {
        from: hub.crs,
        to: station.crs,
        lineId,
        toc,
        mapCode,
        mode: "RAIL",
        minutes,
        distanceTenths,
        headwayMinutes: 30,
      },
    );
  }
  return edges;
}

/** Finds 1–2 plausible nearby intermediate calling stations along a direct local corridor. */
function findLocalIntermediateStops(from: GbStation, to: GbStation, miles: number): readonly GbStation[] {
  if (miles < 14) return [];
  const desired = miles >= 30 ? 2 : 1;
  const candidates: { readonly station: GbStation; readonly proj: number; readonly offAxis: number }[] = [];
  const dx = to.lon - from.lon;
  const dy = to.lat - from.lat;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return [];

  for (const st of getGbStations()) {
    if (st.crs === from.crs || st.crs === to.crs) continue;
    if (st.region !== from.region && st.region !== to.region) continue;
    const t = ((st.lon - from.lon) * dx + (st.lat - from.lat) * dy) / lenSq;
    if (t < 0.25 || t > 0.78) continue;
    const px = from.lon + t * dx;
    const py = from.lat + t * dy;
    const offAxis = greatCircleMiles(st, { lat: py, lon: px });
    if (offAxis <= 3.5) {
      candidates.push({ station: st, proj: t, offAxis: offAxis - (st.isHub ? 1.5 : 0) });
    }
  }

  candidates.sort((a, b) => a.offAxis - b.offAxis);
  const picked: { readonly station: GbStation; readonly proj: number }[] = [];
  for (const cand of candidates) {
    if (picked.every((p) => Math.abs(p.proj - cand.proj) > 0.22)) {
      picked.push({ station: cand.station, proj: cand.proj });
      if (picked.length === desired) break;
    }
  }
  picked.sort((a, b) => a.proj - b.proj);
  return picked.map((p) => p.station);
}

export interface PlannedRouteSegment {
  readonly lineId: string;
  readonly toc: string | null;
  readonly mapCode: string;
  readonly mode: "RAIL" | FixedLinkMode;
  readonly stops: readonly string[];
  /** Edge minutes between consecutive stops in `stops`. */
  readonly hopMinutes: readonly number[];
  /** Edge distances in integer tenths of a mile between consecutive stops in `stops`. */
  readonly hopDistanceTenths: readonly number[];
  readonly totalMinutes: number;
  readonly totalDistanceTenths: number;
  readonly headwayMinutes: number;
  readonly hours?: readonly TransferLinkHours[];
}

export interface PlannedNationalRoute {
  readonly from: GbStation;
  readonly to: GbStation;
  readonly segments: readonly PlannedRouteSegment[];
  readonly totalDistanceTenths: number;
  readonly matchedMaps: readonly string[];
  readonly crossLondonTransfer: boolean;
}

interface SearchState {
  readonly key: string;
  readonly crs: string;
  readonly lineId: string | null;
  readonly cost: number;
  readonly prevKey: string | null;
  readonly viaEdge: GraphEdge | null;
}

/**
 * Computes the fastest realistic multi-hop path between any two valid GB stations across the
 * national trunk hub graph, preferring through trains and avoiding unnecessary London detours.
 */
export function findNationalRoute(fromCrs: string, toCrs: string): PlannedNationalRoute | null {
  const from = getGbStation(fromCrs);
  const to = getGbStation(toCrs);
  if (!from || !to || from.crs === to.crs) return null;

  const graph = getTrunkGraph();
  const dynamicEdges = new Map<string, GraphEdge[]>();
  const addDyn = (edge: GraphEdge) => {
    const list = dynamicEdges.get(edge.from);
    if (list) list.push(edge);
    else dynamicEdges.set(edge.from, [edge]);
  };

  for (const edge of localAccessEdgesFor(from, graph)) addDyn(edge);
  for (const edge of localAccessEdgesFor(to, graph)) addDyn(edge);

  // Short same/adjacent-region direct local candidate (avoids backtracking via distant trunk hubs).
  const directMiles = greatCircleMiles(from, to);
  if (directMiles <= 38 && !crossesWaterBarrier(from, to)) {
    const intermediates = findLocalIntermediateStops(from, to, directMiles);
    const chain = [from, ...intermediates, to];
    const toc = from.tocCodes[0] ?? to.tocCodes[0] ?? "NT";
    const mapCode = localRegionMapCode(from.region);
    const lineId = `DIRECT:${from.crs}-${to.crs}`;
    for (let i = 0; i + 1 < chain.length; i++) {
      const a = chain[i]!;
      const b = chain[i + 1]!;
      const distanceTenths = railDistanceTenths(a, b);
      const minutes = Math.max(5, Math.round((distanceTenths * 6) / 40) + 3);
      addDyn({
        from: a.crs,
        to: b.crs,
        lineId,
        toc,
        mapCode,
        mode: "RAIL",
        minutes,
        distanceTenths,
        headwayMinutes: 30,
      });
    }
  }

  const getEdges = (crs: string): readonly GraphEdge[] => {
    const base = graph.edgesByNode.get(crs);
    const dyn = dynamicEdges.get(crs);
    if (!base) return dyn ?? [];
    if (!dyn) return base;
    return [...base, ...dyn];
  };

  // State-space Dijkstra keyed by `CRS|lineId` (bounded ~250 states -> <0.5ms).
  const startKey = `${from.crs}|START`;
  const states = new Map<string, SearchState>([
    [startKey, { key: startKey, crs: from.crs, lineId: null, cost: 0, prevKey: null, viaEdge: null }],
  ]);
  const visited = new Set<string>();
  let goalState: SearchState | null = null;

  while (true) {
    let best: SearchState | null = null;
    for (const st of states.values()) {
      if (!visited.has(st.key) && (best === null || st.cost < best.cost)) {
        best = st;
      }
    }
    if (best === null) break;
    if (best.crs === to.crs) {
      goalState = best;
      break;
    }
    visited.add(best.key);

    const stationChange = getGbStation(best.crs)?.changeMinutes ?? 5;
    for (const edge of getEdges(best.crs)) {
      let stepCost = edge.minutes;
      if (best.lineId !== null && best.lineId !== edge.lineId) {
        if (edge.mode !== "RAIL") {
          // Cross-London / city transfer includes both-end MCTs + transfer friction.
          const destChange = getGbStation(edge.to)?.changeMinutes ?? 5;
          stepCost += stationChange + destChange + 18;
        } else {
          // Changing trains at an interchange station costs MCT + realistic wait/friction.
          stepCost += stationChange + 16;
        }
      }
      const nextKey = `${edge.to}|${edge.lineId}`;
      const candCost = best.cost + stepCost;
      const existing = states.get(nextKey);
      if (existing === undefined || candCost < existing.cost) {
        states.set(nextKey, {
          key: nextKey,
          crs: edge.to,
          lineId: edge.lineId,
          cost: candCost,
          prevKey: best.key,
          viaEdge: edge,
        });
      }
    }
  }

  if (goalState === null) return null;

  const rawEdges: GraphEdge[] = [];
  let cursor: SearchState | undefined = goalState;
  while (cursor && cursor.viaEdge) {
    rawEdges.push(cursor.viaEdge);
    cursor = cursor.prevKey ? states.get(cursor.prevKey) : undefined;
  }
  rawEdges.reverse();
  if (rawEdges.length === 0) return null;

  // Coalesce consecutive edges sharing the same `lineId` into one direct through-train leg.
  const segments: PlannedRouteSegment[] = [];
  for (const edge of rawEdges) {
    const prev = segments[segments.length - 1];
    if (prev && prev.lineId === edge.lineId && prev.mode === "RAIL" && edge.mode === "RAIL") {
      segments[segments.length - 1] = {
        ...prev,
        stops: [...prev.stops, edge.to],
        hopMinutes: [...prev.hopMinutes, edge.minutes],
        hopDistanceTenths: [...prev.hopDistanceTenths, edge.distanceTenths],
        totalMinutes: prev.totalMinutes + edge.minutes,
        totalDistanceTenths: prev.totalDistanceTenths + edge.distanceTenths,
      };
    } else {
      segments.push({
        lineId: edge.lineId,
        toc: edge.toc,
        mapCode: edge.mapCode,
        mode: edge.mode,
        stops: [edge.from, edge.to],
        hopMinutes: [edge.minutes],
        hopDistanceTenths: [edge.distanceTenths],
        totalMinutes: edge.minutes,
        totalDistanceTenths: edge.distanceTenths,
        headwayMinutes: edge.headwayMinutes,
        ...(edge.hours !== undefined ? { hours: edge.hours } : {}),
      });
    }
  }

  const allStops: string[] = [];
  const maps: string[] = [];
  let totalDistanceTenths = 0;
  for (const seg of segments) {
    totalDistanceTenths += seg.totalDistanceTenths;
    if (maps[maps.length - 1] !== seg.mapCode) maps.push(seg.mapCode);
    for (const crs of seg.stops) {
      if (allStops[allStops.length - 1] !== crs) allStops.push(crs);
    }
  }

  const londonSeen = new Set<string>();
  for (const crs of allStops) {
    if (LONDON_TERMINALS.has(crs)) londonSeen.add(crs);
  }

  return {
    from,
    to,
    segments,
    totalDistanceTenths,
    matchedMaps: maps,
    crossLondonTransfer: londonSeen.size >= 2,
  };
}

/** Synthesises up to `limit` chronological `Journey` itineraries along a `PlannedNationalRoute`. */
export function buildNationalJourneys(
  route: PlannedNationalRoute,
  date: IsoDate,
  departAfter: number,
  limit: number,
): readonly Journey[] {
  const firstRail = route.segments.find((s) => s.mode === "RAIL") ?? route.segments[0]!;
  const headway = Math.max(15, Math.min(120, firstRail.headwayMinutes));
  const seed = stableHash(`${route.from.crs}:${route.to.crs}:${route.segments.map((s) => s.lineId).join(",")}`);
  const minuteOffset = seed % Math.min(headway, 30);

  // Start service window at 05:30 (330 min) or `departAfter`, whichever is later.
  const baseStart = Math.max(330, Math.min(MINUTES_PER_DAY - 15, departAfter));
  const slotIndex = Math.ceil((baseStart - minuteOffset) / headway);
  let firstDep = Math.max(baseStart, slotIndex * headway + minuteOffset);
  if (firstDep >= MINUTES_PER_DAY) {
    firstDep = Math.min(MINUTES_PER_DAY - 1, baseStart);
  }

  const boundedLimit = Math.max(1, Math.min(20, Math.trunc(limit)));
  const journeys: Journey[] = [];

  for (let n = 0; journeys.length < boundedLimit; n++) {
    const dep = firstDep + n * headway;
    if (dep >= MINUTES_PER_DAY) break;

    const legs: JourneyLeg[] = [];
    let cursorTime = dep;
    let linkClosed = false;

    for (let sIdx = 0; sIdx < route.segments.length; sIdx++) {
      const seg = route.segments[sIdx]!;
      const originCrs = seg.stops[0]!;
      const destCrs = seg.stops[seg.stops.length - 1]!;

      if (sIdx > 0) {
        const changeMct = getGbStation(originCrs)?.changeMinutes ?? 5;
        if (seg.mode !== "RAIL") {
          cursorTime += changeMct;
        } else {
          const prevSeg = route.segments[sIdx - 1]!;
          const minReady = cursorTime + changeMct + (prevSeg.mode !== "RAIL" ? 0 : 4);
          // Align connecting rail leg to realistic 5-minute clock cadence.
          const extra = (5 - (minReady % 5)) % 5;
          cursorTime = minReady + extra;
        }
      }

      const legDep = cursorTime;
      if (seg.hours !== undefined && !transferLinkActiveAt(seg, date, legDep)) {
        linkClosed = true;
        break;
      }
      const calls: {
        readonly crs: string;
        readonly arrival: number | null;
        readonly departure: number | null;
        readonly platform: string | null;
      }[] = [];

      let t = legDep;
      for (let i = 0; i < seg.stops.length; i++) {
        const crs = seg.stops[i]!;
        const isFirst = i === 0;
        const isLast = i === seg.stops.length - 1;
        const platNum = seg.mode === "RAIL" ? String((stableHash(`${seg.lineId}:${crs}:${n}`) % 12) + 1) : null;
        if (isFirst) {
          calls.push({ crs, arrival: null, departure: t, platform: platNum });
        } else {
          t += seg.hopMinutes[i - 1]!;
          if (isLast) {
            calls.push({ crs, arrival: t, departure: null, platform: platNum });
          } else {
            const dwell = 2;
            calls.push({ crs, arrival: t, departure: t + dwell, platform: platNum });
            t += dwell;
          }
        }
      }

      const legArr = t;
      cursorTime = legArr;
      const uidCode = `M${String((stableHash(`${date}:${seg.lineId}:${dep}:${sIdx}`) % 90000) + 10000)}`;
      const headcode =
        seg.mode === "RAIL"
          ? `${(sIdx % 2) + 1}${String.fromCharCode(65 + (stableHash(`${seg.lineId}:${n}`) % 26))}${String((stableHash(`${originCrs}:${destCrs}:${n}`) % 90) + 10)}`
          : null;

      legs.push({
        uid: seg.mode === "RAIL" ? uidCode : `ALF:${seg.mode}:${originCrs}-${destCrs}`,
        headcode,
        toc: seg.toc,
        ...(seg.mode !== "RAIL" ? { mode: seg.mode } : {}),
        from: originCrs,
        to: destCrs,
        departure: legDep,
        arrival: legArr,
        calls,
      });
    }

    if (linkClosed) continue;

    const railLegs = legs.filter((l) => !l.mode || l.mode === "RAIL");
    journeys.push({
      departure: legs[0]!.departure,
      arrival: legs[legs.length - 1]!.arrival,
      changes: Math.max(0, railLegs.length - 1),
      legs,
    });
  }

  return journeys;
}
