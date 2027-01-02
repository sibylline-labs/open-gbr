/**
 * Corridor facts for the seed pack. `packages/rail-core/README.md` gives the source of every value
 * and lists the identifiers that are synthetic.
 */
import type { DistanceLink } from "../routeing.ts";

/** TIPLOC, CRS, NLC, name, OS grid easting and northing (0.1 km), minimum change time. */
export const STATIONS = [
  ["PADTON", "PAD", "3087", "LONDON PADDINGTON", 15266, 61812, 15],
  ["RDNGSTN", "RDG", "3149", "READING", 14715, 61738, 7],
  ["DIDCOTP", "DID", "3030", "DIDCOT PARKWAY", 14525, 61905, 5],
  ["SDON", "SWI", "3333", "SWINDON", 14149, 61851, 5],
  ["CHIPNHM", "CPM", "3267", "CHIPPENHAM", 13920, 61737, 5],
  ["BATHSPA", "BTH", "3271", "BATH SPA", 13752, 61643, 7],
  ["BRSTPWY", "BPW", "3230", "BRISTOL PARKWAY", 13624, 61795, 7],
  ["BRSTLTM", "BRI", "3231", "BRISTOL TEMPLE MEADS", 13597, 61724, 10],
  ["FILTNEW", "FIT", "3235", "FILTON ABBEY WOOD", 13610, 61785, 5],
  ["NWPTRTG", "NWP", "3674", "NEWPORT (S WALES)", 13307, 61882, 5],
  ["CRDFCEN", "CDF", "3899", "CARDIFF CENTRAL", 13181, 61758, 7],
  ["KNGX", "KGX", "6121", "LONDON KINGS CROSS", 15303, 61830, 15],
  ["PBRO", "PBO", "6133", "PETERBOROUGH", 15187, 62989, 8],
  ["NEWANG", "NNG", "", "NEWARK NORTH GATE", 14804, 63545, 7],
  ["DONC", "DON", "", "DONCASTER", 14571, 64031, 7],
  ["YORK", "YRK", "8263", "YORK", 14596, 64517, 8],
  ["DLTN", "DAR", "7877", "DARLINGTON", 14294, 65140, 7],
  ["DRHM", "DHM", "7745", "DURHAM", 14270, 65428, 5],
  ["NWCSTLE", "NCL", "7728", "NEWCASTLE", 14246, 65638, 8],
  ["ALNMOTH", "ALM", "", "ALNMOUTH", 14231, 66110, 5],
  ["BRWCKUT", "BWK", "", "BERWICK-UPON-TWEED", 13994, 66534, 5],
  ["EDINBUR", "EDB", "9328", "EDINBURGH", 13259, 66739, 10],
  ["EUSTON", "EUS", "1444", "LONDON EUSTON", 15295, 61826, 15],
  ["MKNSCEN", "MKC", "1378", "MILTON KEYNES CENTRAL", 14841, 62380, 5],
  ["RUGBY", "RUG", "", "RUGBY", 14511, 62759, 5],
  ["NNTN", "NUN", "", "NUNEATON", 14364, 62921, 5],
  ["STAFFRD", "STA", "", "STAFFORD", 13918, 63229, 5],
  ["STOKEOT", "SOT", "", "STOKE-ON-TRENT", 13879, 63456, 5],
  ["CREWE", "CRE", "1243", "CREWE", 13711, 63548, 10],
  ["MACLSFD", "MAC", "", "MACCLESFIELD", 13919, 63736, 5],
  ["WLMSL", "WML", "2774", "WILMSLOW", 13850, 63811, 5],
  ["STKP", "SPT", "2771", "STOCKPORT", 13892, 63898, 5],
  ["MNCRPIC", "MAN", "2968", "MANCHESTER PICCADILLY", 13847, 63978, 10],
] as const;

/** Mondays to Fridays, 13 December 2026 to 15 May 2027. */
export const TIMETABLE_PERIOD = { from: "261213", to: "270515", daysRun: "1111100" } as const;

/** Holiday periods (`yymmdd`) when the published weekday timetable does not apply. */
export const NOT_RUNNING = [
  ["261224", "270103"],
  ["270326", "270329"],
  ["270503", "270503"],
] as const;

/** Train operator, then public calls as `CRS departure` or `CRS arrival/departure`. */
export const TRAINS = [
  // Great Western: London - Bristol / South Wales
  ["GW", "PAD 0818, RDG 0843, SWI 0907/0910, BPW 0933, NWP 0955, CDF 1012"],
  ["GW", "PAD 0900, RDG 0925, DID 0939, SWI 0954/0958, CPM 1011, BTH 1024, BRI 1036"],
  ["GW", "PAD 0918, RDG 0943, SWI 1009/1011, BPW 1034, NWP 1053, CDF 1107"],
  ["GW", "PAD 1000, RDG 1025, DID 1038, SWI 1053/1056, CPM 1108, BTH 1118/1122, BRI 1135"],
  ["GW", "PAD 1016, RDG 1041, DID 1055, SWI 1109/1112, BPW 1133/1136, NWP 1155, CDF 1210"],
  ["GW", "BTH 1138, BRI 1154/1158, FIT 1205, NWP 1232, CDF 1248"],
  ["GW", "BRI 1130, BTH 1143, CPM 1156, SWI 1208/1211, DID 1228, RDG 1240, PAD 1308"],
  ["GW", "CDF 1150, NWP 1203, BPW 1225, SWI 1247/1249, DID 1305, RDG 1317, PAD 1346"],
  // East Coast: London - Edinburgh
  ["GR", "KGX 0803, PBO 0852, NNG 0920, DON 0942/0943, YRK 1003/1006, DAR 1034, NCL 1100/1103, BWK 1145, EDB 1230"],
  ["GR", "KGX 0830, YRK 1016/1019, NCL 1108/1112, EDB 1237"],
  ["GR", "KGX 0903, PBO 0951, NNG 1019, DON 1041/1043, YRK 1103/1106, DAR 1134, NCL 1200/1203, ALM 1227, EDB 1332"],
  ["XC", "DON 0959, YRK 1020/1026, DAR 1054, DHM 1111, NCL 1127"],
  ["GR", "EDB 0800, NCL 0921/0924, YRK 1014/1017, KGX 1217"],
  // West Coast: London - Manchester
  ["VT", "EUS 0833, STA 0950, CRE 1009/1010, WML 1025, SPT 1035, MAN 1044"],
  ["VT", "EUS 0841, MKC 0913, CRE 1023"],
  ["VT", "EUS 0853, MKC 0924, RUG 0947, SOT 1026, MAC 1042, SPT 1056, MAN 1105"],
  ["VT", "EUS 0932, STA 1050, CRE 1109/1111, WML 1125, SPT 1135, MAN 1144"],
  ["VT", "MAN 0834, SPT 0844, SOT 0910, NUN 0943, EUS 1042"],
] as const;

export const LONDON_TERMINALS = { nlc: "1072", members: ["PAD", "KGX", "EUS"] } as const;

export const ROUTES = [
  ["00000", "ANY PERMITTED"],
  ["99901", "VIA YORK"],
  ["99902", "VIA PETERBOROUGH"],
  ["99903", "VIA NEWPORT"],
] as const;

/** Ticket code, description, class (`1` first, `2` standard), single or return. */
export const TICKETS = [
  ["FDS", "ANYTIME DAY 1ST", "1", "S"],
  ["FOS", "ANYTIME 1ST S", "1", "S"],
  ["SDS", "ANYTIME DAY S", "2", "S"],
  ["SOS", "ANYTIME S", "2", "S"],
  ["CDS", "OFF-PEAK DAY S", "2", "S"],
  ["SVS", "OFF-PEAK S", "2", "S"],
  ["SSS", "SUPER OFFPEAK S", "2", "S"],
  ["SOR", "ANYTIME R", "2", "R"],
  ["SVR", "OFF-PEAK R", "2", "R"],
] as const;

/** Origin and destination NLC, route, fare setter, then `ticket pence [restriction]`. */
export const FLOWS = [
  ["1072", "3149", "00000", "GWR", "FDS 5720, SDS 3200, CDS 2710 O9, SVR 3700 FP"],
  ["1072", "3333", "00000", "GWR", "FDS 13930, SOR 17580, SDS 8790, SVR 8280 YC, SVS 5010 YC, SSS 3670 YU"],
  ["1072", "3267", "00000", "GWR", "FDS 17110, SOR 22680, SDS 11340, SVR 9490 YC, SVS 5610 YC, SSS 4030 YU"],
  ["1072", "3271", "00000", "GWR", "FDS 19030, SOR 25860, SDS 12930, SVR 10470 YC, SVS 6360 YC, SSS 4380 YU"],
  ["1072", "3230", "00000", "GWR", "FDS 19660, SOR 27740, SDS 13870, SVR 10470 YC, SVS 6360 YC, SSS 4500 YU"],
  ["1072", "3231", "00000", "GWR", "FDS 19660, SOR 27740, SDS 13870, SVR 10470 YC, SVS 6360 YC, SSS 4500 YU"],
  ["1072", "3674", "00000", "GWR", "FDS 20300, SOR 29420, SDS 14710, SVR 12760 WW, SVS 7570 WW, SSS 5510 YW"],
  ["1072", "3899", "00000", "GWR", "FDS 20930, SOR 29900, SDS 14950, SVR 13710 WW, SVS 8150 WW, SSS 6020 YW"],
  ["3899", "3149", "00000", "GWR", "FDS 17110, SOR 26240, SDS 13120, SVR 11700 WV, SVS 6810 WV, SSS 4930 YV"],
  ["3899", "3230", "99903", "GWR", "FDS 2500, SOR 2600, SDS 1540"],
  ["1072", "6133", "00000", "IEC", "FDS 10620, SDS 7700, SSS 3280 9D"],
  ["1072", "8263", "00000", "IEC", "FOS 29140, SOS 17250, SSS 7500 9D"],
  ["1072", "7745", "00000", "IEC", "FOS 31680, SOS 19990, SSS 9190 9D"],
  ["1072", "7728", "99902", "IEC", "FOS 31820, SOS 20080"],
  ["1072", "9328", "99901", "IEC", "FOS 32730, SOS 20480"],
  ["1072", "1378", "00000", "LBR", "FDS 4270, SDS 2590, CDS 2420 JD, SVR 4020 JD"],
  ["1072", "1243", "00000", "IWC", "FOS 23650, SOR 29700, SOS 14850, SVR 10380 9I, SVS 7260 9I"],
  ["1072", "2771", "00000", "IWC", "FOS 28000, SOR 38600, SOS 19300, SVR 11350 9I, SVS 7940 9I"],
  ["1072", "2774", "00000", "IWC", "FOS 25800, SOR 36600, SOS 18300, SVR 11080 9I, SVS 7750 9I"],
  ["1072", "2968", "00000", "IWC", "FOS 28000, SOR 38600, SOS 19300, SVR 11400 9I, SVS 7980 9I"],
  // Intermediate corridor flows for NRCoT Condition 14 split-ticketing (BPW -> CDF stays absent).
  ["3333", "3899", "00000", "GWR", "SDS 4120, SVS 2990 WV, SSS 2410 YV"],
  ["8263", "7745", "00000", "XCC", "SDS 2650, CDS 2140 JD"],
  ["6133", "9328", "00000", "IEC", "SOS 11500"],
  ["8263", "9328", "00000", "IEC", "SOS 7200"],
  ["1243", "2968", "00000", "IWC", "SDS 1840, CDS 1420 JD"],
] as const;

const PEAK = "PEAK TRAVEL RESTRICTIONS APPLY MON-FRI";

/** Code, description, outward text, return text. */
export const RESTRICTIONS = [
  ["9I", "OFF-PEAK", "NO DEP FROM EUS PRE 0926 OR 1501-1844 Mon-Thurs", "NO ARR IN LDN EUS PRE 1130 Mon-Thurs"],
  ["9D", "SUPER OFF-PEAK ECML", "NO DEP FROM KGX PRE 0930 OR 1500-1859 Mon-Fri", "NO ARR IN KGX PRE 1115 Mon-Fri"],
  ["FP", "OFF-PEAK RETURN", "NO DEP FROM PAD PRE 0930 Mon-Fri", PEAK],
  ["JD", "OFF-PEAK DAY", "NO DEP PRE 0930 Mon-Fri", PEAK],
  ["O9", "OFF-PEAK DAY SINGLE", "NO DEP FROM PAD PRE 0930 Mon-Fri", PEAK],
  ["WV", "OP SOUTH WALES TO LSE", PEAK, PEAK],
  ["WW", "OP LSE TO SOUTH WALES", PEAK, PEAK],
  ["YC", "OFF-PEAK GWR", "NO DEP FROM PAD PRE 0930 Mon-Fri", PEAK],
  ["YU", "SOP LSE TO ENGLAND (E of NTA)", PEAK, PEAK],
  ["YV", "SUPER OFF-PEAK", PEAK, PEAK],
  ["YW", "SUPER OFF-PEAK", PEAK, PEAK],
] as const;

/**
 * RSPS5045 time restriction definitions (`TR` + `TD`) for every seed restriction code:
 * `[code, seq, dir, fromHhmm, toHhmm, applies, crs, minFareOnly, daysMask]`.
 */
export const RESTRICTION_TIMES = [
  ["9I", "0001", "O", "0000", "0925", "D", "EUS", "N", "YYYYNNN"],
  ["9I", "0002", "O", "1501", "1844", "D", "EUS", "N", "YYYYNNN"],
  ["9I", "0003", "R", "0000", "1129", "A", "EUS", "N", "YYYYNNN"],
  ["9D", "0001", "O", "0000", "0929", "D", "KGX", "N", "YYYYYNN"],
  ["9D", "0002", "O", "1500", "1859", "D", "KGX", "N", "YYYYYNN"],
  ["FP", "0001", "O", "0000", "0929", "D", "PAD", "N", "YYYYYNN"],
  ["JD", "0001", "O", "0000", "0929", "D", "   ", "N", "YYYYYNN"],
  ["O9", "0001", "O", "0000", "0929", "D", "PAD", "N", "YYYYYNN"],
  ["WV", "0001", "O", "0000", "0929", "D", "   ", "N", "YYYYYNN"],
  ["WW", "0001", "O", "0000", "0929", "D", "PAD", "N", "YYYYYNN"],
  ["YC", "0001", "O", "0000", "0929", "D", "PAD", "N", "YYYYYNN"],
  ["YU", "0001", "O", "0000", "0959", "D", "PAD", "N", "YYYYYNN"],
  ["YV", "0001", "O", "0000", "0959", "D", "   ", "N", "YYYYYNN"],
  ["YW", "0001", "O", "0000", "0959", "D", "PAD", "N", "YYYYYNN"],
] as const;

/** Seed railcards: `[code, description, pricePence, adultStatus, childStatus, adultPermille, childPermille]`. */
export const SEED_RAILCARDS = [
  ["YNG", "16-25 RAILCARD", "00003000", "030", "030", "334", "334"],
  ["TSU", "26-30 RAILCARD", "00003000", "031", "031", "334", "334"],
  ["2TR", "TWO TOGETHER", "00003000", "032", "032", "334", "334"],
  ["NEW", "NETWORK RAILCARD", "00003000", "033", "034", "334", "600"],
  ["SRN", "SENIOR RAILCARD", "00003000", "035", "035", "334", "334"],
  ["FAM", "FAMILY & FRIENDS", "00003000", "036", "037", "334", "600"],
] as const;

/** RSPS5047 corridor routeing stations (`crs,rp1,rp2,rp3,rp4,group`). */
export const ROUTEING_STATIONS = [
  "PAD,,,,,G01",
  "KGX,,,,,G01",
  "EUS,,,,,G01",
  "RDG,,,,,",
  "DID,,,,,",
  "SWI,,,,,",
  "CPM,SWI,BTH,,,",
  "BTH,,,,,",
  "BPW,,,,,",
  "BRI,,,,,",
  "FIT,BRI,BPW,,,",
  "NWP,,,,,",
  "CDF,,,,,",
  "PBO,,,,,",
  "NNG,PBO,DON,,,",
  "DON,,,,,",
  "YRK,,,,,",
  "DAR,,,,,",
  "DHM,DAR,NCL,,,",
  "NCL,,,,,",
  "ALM,NCL,EDB,,,",
  "BWK,NCL,EDB,,,",
  "EDB,,,,,",
  "MKC,,,,,",
  "RUG,,,,,",
  "NUN,,,,,",
  "STA,,,,,",
  "SOT,,,,,",
  "CRE,,,,,",
  "MAC,SOT,SPT,,,",
  "WML,CRE,SPT,,,",
  "SPT,,,,,",
  "MAN,,,,,",
] as const;

/** Bidirectional RSPS5047 map links `[from, to, map]`. */
export const ROUTEING_MAP_LINKS = [
  // Great Western (Map GW)
  ["G01", "RDG", "GW"],
  ["RDG", "DID", "GW"],
  ["DID", "SWI", "GW"],
  ["RDG", "SWI", "GW"],
  ["SWI", "CPM", "GW"],
  ["CPM", "BTH", "GW"],
  ["BTH", "BRI", "GW"],
  ["BRI", "FIT", "GW"],
  ["FIT", "NWP", "GW"],
  ["SWI", "BPW", "GW"],
  ["BPW", "NWP", "GW"],
  ["NWP", "CDF", "GW"],
  // East Coast (Map EC)
  ["G01", "PBO", "EC"],
  ["PBO", "NNG", "EC"],
  ["NNG", "DON", "EC"],
  ["DON", "YRK", "EC"],
  ["G01", "YRK", "EC"],
  ["YRK", "DAR", "EC"],
  ["DAR", "DHM", "EC"],
  ["DHM", "NCL", "EC"],
  ["YRK", "NCL", "EC"],
  ["NCL", "ALM", "EC"],
  ["ALM", "EDB", "EC"],
  ["NCL", "BWK", "EC"],
  ["BWK", "EDB", "EC"],
  ["NCL", "EDB", "EC"],
  // West Coast (Map WC)
  ["G01", "MKC", "WC"],
  ["MKC", "RUG", "WC"],
  ["RUG", "NUN", "WC"],
  ["RUG", "SOT", "WC"],
  ["NUN", "SOT", "WC"],
  ["SOT", "MAC", "WC"],
  ["MAC", "SPT", "WC"],
  ["G01", "STA", "WC"],
  ["STA", "CRE", "WC"],
  ["MKC", "CRE", "WC"],
  ["CRE", "WML", "WC"],
  ["WML", "SPT", "WC"],
  ["SPT", "MAN", "WC"],
] as const;

/** RSPS5047 permitted routes (`from,to,map1[,map2]`). */
export const PERMITTED_ROUTES = [
  "G01,CDF,GW",
  "G01,BRI,GW",
  "G01,SWI,GW",
  "SWI,CDF,GW",
  "G01,EDB,EC",
  "G01,NCL,EC",
  "G01,YRK,EC",
  "G01,DAR,EC",
  "G01,PBO,EC",
  "PBO,EDB,EC",
  "YRK,EDB,EC",
  "YRK,NCL,EC",
  "G01,MAN,WC",
  "G01,CRE,WC",
  "CRE,MAN,WC",
  // Cross-London via LO between Great Western, East Coast, and West Coast corridors.
  "CDF,EDB,LO",
  "BRI,EDB,LO",
  "CDF,MAN,LO",
] as const;

/** Approximate NRT corridor distances in exact integer hundredths of a mile. */
export const CORRIDOR_DISTANCE_LINKS: readonly DistanceLink[] = [
  // Great Western
  { from: "PAD", to: "RDG", hundredthsOfMile: 3598 },
  { from: "RDG", to: "DID", hundredthsOfMile: 1715 },
  { from: "DID", to: "SWI", hundredthsOfMile: 2418 },
  { from: "SWI", to: "CPM", hundredthsOfMile: 1665 },
  { from: "CPM", to: "BTH", hundredthsOfMile: 1295 },
  { from: "BTH", to: "BRI", hundredthsOfMile: 1148 },
  { from: "BRI", to: "FIT", hundredthsOfMile: 478 },
  { from: "FIT", to: "NWP", hundredthsOfMile: 2150 },
  { from: "SWI", to: "BPW", hundredthsOfMile: 3440 },
  { from: "BPW", to: "NWP", hundredthsOfMile: 2150 },
  { from: "NWP", to: "CDF", hundredthsOfMile: 1175 },
  // East Coast
  { from: "KGX", to: "PBO", hundredthsOfMile: 7635 },
  { from: "PBO", to: "NNG", hundredthsOfMile: 4375 },
  { from: "NNG", to: "DON", hundredthsOfMile: 3588 },
  { from: "DON", to: "YRK", hundredthsOfMile: 3245 },
  { from: "YRK", to: "DAR", hundredthsOfMile: 4410 },
  { from: "DAR", to: "DHM", hundredthsOfMile: 2212 },
  { from: "DHM", to: "NCL", hundredthsOfMile: 1410 },
  { from: "NCL", to: "ALM", hundredthsOfMile: 3478 },
  { from: "ALM", to: "BWK", hundredthsOfMile: 3220 },
  { from: "BWK", to: "EDB", hundredthsOfMile: 5752 },
  // West Coast
  { from: "EUS", to: "MKC", hundredthsOfMile: 4985 },
  { from: "MKC", to: "RUG", hundredthsOfMile: 3270 },
  { from: "RUG", to: "NUN", hundredthsOfMile: 1455 },
  { from: "NUN", to: "STA", hundredthsOfMile: 3640 },
  { from: "NUN", to: "SOT", hundredthsOfMile: 4820 },
  { from: "STA", to: "CRE", hundredthsOfMile: 2450 },
  { from: "SOT", to: "MAC", hundredthsOfMile: 1990 },
  { from: "MAC", to: "SPT", hundredthsOfMile: 1175 },
  { from: "CRE", to: "WML", hundredthsOfMile: 1900 },
  { from: "WML", to: "SPT", hundredthsOfMile: 625 },
  { from: "SPT", to: "MAN", hundredthsOfMile: 585 },
];
