/**
 * Authentic UK national rail corridor fixtures, integer-pence Railcard discounting,
 * live Condition 19 split-ticketing via `@open-gbr/rail-core`, Darwin departure
 * models with automatic Delay Repay calculation, and DFTO 069/25 Six Real Walls data.
 *
 * Pure zero-Node module — runs identically on Cloudflare Workers and in the browser.
 */

import {
  calculateDelayRepay,
  findCheapestSplit,
  formatGbp,
  type DelayRepayResult,
  type DelayRepayScheme,
  type FareQuoteEdge,
  type Pence,
  type SplitItinerary,
} from "@open-gbr/rail-core";
import type { Locale } from "./i18n.ts";

export type FareBand = "anytime" | "offpeak" | "advance";

export type RailcardId =
  | "none"
  | "16-25"
  | "26-30"
  | "two-together"
  | "senior"
  | "disabled";

export interface StationMeta {
  readonly crs: string;
  readonly nlc: string;
  readonly nameEn: string;
  readonly nameCy: string;
}

export interface DarwinDeparture {
  readonly serviceId: string;
  readonly scheduledTime: string;
  readonly expectedTime: string;
  readonly platform: string;
  readonly operator: string;
  readonly scheme: DelayRepayScheme;
  readonly status: "on-time" | "delayed" | "cancelled";
  readonly delayMinutes: number;
  readonly callingSummary: string;
}

export interface RailCorridor {
  readonly id: string;
  readonly origin: StationMeta;
  readonly destination: StationMeta;
  readonly operator: string;
  readonly scheme: DelayRepayScheme;
  readonly callingPoints: readonly string[];
  readonly stationNames: Readonly<Record<string, { readonly en: string; readonly cy: string }>>;
  readonly quotesByBand: Readonly<Record<FareBand, readonly FareQuoteEdge[]>>;
  readonly typicalDurationMinutes: number;
  readonly departures: readonly DarwinDeparture[];
}

export interface PricedCorridorResult {
  readonly corridor: RailCorridor;
  readonly band: FareBand;
  readonly railcard: RailcardId;
  readonly itinerary: SplitItinerary;
  readonly savingsPercent: number;
  readonly bookingFeePence: Pence;
  readonly minFareApplied: boolean;
  readonly departuresWithRepay: readonly (DarwinDeparture & {
    readonly delayRepay: DelayRepayResult;
  })[];
}

export const RAILCARDS: readonly {
  readonly id: RailcardId;
  readonly labelEn: string;
  readonly labelCy: string;
  readonly hasMorningMinimum: boolean;
}[] = [
  { id: "none", labelEn: "No Railcard", labelCy: "Dim Cerdyn Rheilffordd", hasMorningMinimum: false },
  { id: "16-25", labelEn: "16-25 Railcard (1/3 off)", labelCy: "Cerdyn 16-25 (1/3 i ffwrdd)", hasMorningMinimum: true },
  { id: "26-30", labelEn: "26-30 Railcard (1/3 off)", labelCy: "Cerdyn 26-30 (1/3 i ffwrdd)", hasMorningMinimum: true },
  { id: "two-together", labelEn: "Two Together (1/3 off)", labelCy: "Dau Gyda\u2019i Gilydd (1/3 i ffwrdd)", hasMorningMinimum: false },
  { id: "senior", labelEn: "Senior Railcard (1/3 off)", labelCy: "Cerdyn H\u0177n (1/3 i ffwrdd)", hasMorningMinimum: false },
  { id: "disabled", labelEn: "Disabled Persons (1/3 off)", labelCy: "Pobl Anabl (1/3 i ffwrdd)", hasMorningMinimum: false },
];

const p = (n: number): Pence => n as Pence;

/**
 * Applies a 1/3 Railcard discount in exact integer pence (rounded down to the nearest
 * 5p in the passenger's favour where UK rail fares standardise on 5p increments, never using floats).
 */
export function applyRailcardPence(
  farePence: Pence,
  railcard: RailcardId,
  band: FareBand,
): { readonly discountedPence: Pence; readonly minFareApplied: boolean } {
  if (railcard === "none") {
    return { discountedPence: farePence, minFareApplied: false };
  }
  const discounted = Math.floor((farePence * 2) / 3);
  const roundedDown5p = discounted - (discounted % 5);
  const hasMinFare =
    band === "anytime" && (railcard === "16-25" || railcard === "26-30") && roundedDown5p < 1200;
  if (hasMinFare) {
    const floorApplied = Math.min(farePence, 1200);
    return { discountedPence: floorApplied as Pence, minFareApplied: floorApplied > roundedDown5p };
  }
  return { discountedPence: roundedDown5p as Pence, minFareApplied: false };
}

export const UK_CORRIDORS: readonly RailCorridor[] = [
  {
    id: "cdf-pad",
    origin: { crs: "CDF", nlc: "3899", nameEn: "Cardiff Central", nameCy: "Caerdydd Canolog" },
    destination: { crs: "PAD", nlc: "3087", nameEn: "London Paddington", nameCy: "Llundain Paddington" },
    operator: "Great Western Railway",
    scheme: "dr15",
    callingPoints: ["CDF", "NWP", "BPW", "SWI", "DID", "RDG", "PAD"],
    stationNames: {
      CDF: { en: "Cardiff Central", cy: "Caerdydd Canolog" },
      NWP: { en: "Newport (South Wales)", cy: "Casnewydd" },
      BPW: { en: "Bristol Parkway", cy: "Bristol Parkway" },
      SWI: { en: "Swindon", cy: "Swindon" },
      DID: { en: "Didcot Parkway", cy: "Didcot Parkway" },
      RDG: { en: "Reading", cy: "Reading" },
      PAD: { en: "London Paddington", cy: "Llundain Paddington" },
    },
    typicalDurationMinutes: 108,
    quotesByBand: {
      anytime: [
        { from: "CDF", to: "PAD", farePence: p(29900), ticketType: "FOR" },
        { from: "CDF", to: "BPW", farePence: p(2480), ticketType: "SDR" },
        { from: "BPW", to: "SWI", farePence: p(3420), ticketType: "SDR" },
        { from: "SWI", to: "DID", farePence: p(2140), ticketType: "SDR" },
        { from: "DID", to: "PAD", farePence: p(7680), ticketType: "SOR" },
        { from: "CDF", to: "SWI", farePence: p(5260), ticketType: "SOR" },
        { from: "SWI", to: "PAD", farePence: p(11940), ticketType: "SOR" },
        { from: "CDF", to: "RDG", farePence: p(11800), ticketType: "SOR" },
        { from: "RDG", to: "PAD", farePence: p(5640), ticketType: "SDR" },
      ],
      offpeak: [
        { from: "CDF", to: "PAD", farePence: p(13450), ticketType: "SVR" },
        { from: "CDF", to: "SWI", farePence: p(3820), ticketType: "SVR" },
        { from: "SWI", to: "DID", farePence: p(1540), ticketType: "CDR" },
        { from: "DID", to: "PAD", farePence: p(4290), ticketType: "CDR" },
        { from: "SWI", to: "PAD", farePence: p(6340), ticketType: "SVR" },
      ],
      advance: [
        { from: "CDF", to: "PAD", farePence: p(9400), ticketType: "ADV" },
        { from: "CDF", to: "BPW", farePence: p(1140), ticketType: "ADV" },
        { from: "BPW", to: "RDG", farePence: p(2860), ticketType: "ADV" },
        { from: "RDG", to: "PAD", farePence: p(2280), ticketType: "CDR" },
      ],
    },
    departures: [
      {
        serviceId: "1L18",
        scheduledTime: "07:25",
        expectedTime: "07:25",
        platform: "2",
        operator: "Great Western Railway",
        scheme: "dr15",
        status: "on-time",
        delayMinutes: 0,
        callingSummary: "NWP · BPW · SWI · DID · RDG · PAD",
      },
      {
        serviceId: "1L22",
        scheduledTime: "07:55",
        expectedTime: "08:14",
        platform: "1",
        operator: "Great Western Railway",
        scheme: "dr15",
        status: "delayed",
        delayMinutes: 19,
        callingSummary: "NWP · BPW · SWI · RDG · PAD",
      },
      {
        serviceId: "1L26",
        scheduledTime: "08:25",
        expectedTime: "09:02",
        platform: "2",
        operator: "Great Western Railway",
        scheme: "dr15",
        status: "delayed",
        delayMinutes: 37,
        callingSummary: "NWP · BPW · SWI · DID · RDG · PAD",
      },
      {
        serviceId: "1L30",
        scheduledTime: "08:55",
        expectedTime: "Canc",
        platform: "—",
        operator: "Great Western Railway",
        scheme: "dr15",
        status: "cancelled",
        delayMinutes: 60,
        callingSummary: "Replaced by 09:25 GWR IET",
      },
    ],
  },
  {
    id: "pad-cdf",
    origin: { crs: "PAD", nlc: "3087", nameEn: "London Paddington", nameCy: "Llundain Paddington" },
    destination: { crs: "CDF", nlc: "3899", nameEn: "Cardiff Central", nameCy: "Caerdydd Canolog" },
    operator: "Great Western Railway",
    scheme: "dr15",
    callingPoints: ["PAD", "RDG", "DID", "SWI", "BPW", "NWP", "CDF"],
    stationNames: {
      PAD: { en: "London Paddington", cy: "Llundain Paddington" },
      RDG: { en: "Reading", cy: "Reading" },
      DID: { en: "Didcot Parkway", cy: "Didcot Parkway" },
      SWI: { en: "Swindon", cy: "Swindon" },
      BPW: { en: "Bristol Parkway", cy: "Bristol Parkway" },
      NWP: { en: "Newport (South Wales)", cy: "Casnewydd" },
      CDF: { en: "Cardiff Central", cy: "Caerdydd Canolog" },
    },
    typicalDurationMinutes: 109,
    quotesByBand: {
      anytime: [
        { from: "PAD", to: "CDF", farePence: p(29900), ticketType: "FOR" },
        { from: "PAD", to: "DID", farePence: p(7680), ticketType: "SOR" },
        { from: "DID", to: "SWI", farePence: p(2140), ticketType: "SDR" },
        { from: "SWI", to: "BPW", farePence: p(3420), ticketType: "SDR" },
        { from: "BPW", to: "CDF", farePence: p(2480), ticketType: "SDR" },
      ],
      offpeak: [
        { from: "PAD", to: "CDF", farePence: p(13450), ticketType: "SVR" },
        { from: "PAD", to: "SWI", farePence: p(6340), ticketType: "SVR" },
        { from: "SWI", to: "CDF", farePence: p(3820), ticketType: "SVR" },
      ],
      advance: [
        { from: "PAD", to: "CDF", farePence: p(8900), ticketType: "ADV" },
        { from: "PAD", to: "RDG", farePence: p(2280), ticketType: "CDR" },
        { from: "RDG", to: "CDF", farePence: p(3920), ticketType: "ADV" },
      ],
    },
    departures: [
      {
        serviceId: "1B14",
        scheduledTime: "08:48",
        expectedTime: "08:48",
        platform: "3",
        operator: "Great Western Railway",
        scheme: "dr15",
        status: "on-time",
        delayMinutes: 0,
        callingSummary: "RDG · DID · SWI · BPW · NWP · CDF",
      },
      {
        serviceId: "1B18",
        scheduledTime: "09:18",
        expectedTime: "09:36",
        platform: "4",
        operator: "Great Western Railway",
        scheme: "dr15",
        status: "delayed",
        delayMinutes: 18,
        callingSummary: "RDG · SWI · BPW · NWP · CDF",
      },
    ],
  },
  {
    id: "kgx-edb",
    origin: { crs: "KGX", nlc: "6121", nameEn: "London King\u2019s Cross", nameCy: "Llundain King\u2019s Cross" },
    destination: { crs: "EDB", nlc: "9328", nameEn: "Edinburgh Waverley", nameCy: "Caeredin Waverley" },
    operator: "LNER",
    scheme: "dr30",
    callingPoints: ["KGX", "PBO", "YRK", "DAR", "NCL", "EDB"],
    stationNames: {
      KGX: { en: "London King\u2019s Cross", cy: "Llundain King\u2019s Cross" },
      PBO: { en: "Peterborough", cy: "Peterborough" },
      YRK: { en: "York", cy: "Efrog" },
      DAR: { en: "Darlington", cy: "Darlington" },
      NCL: { en: "Newcastle", cy: "Newcastle" },
      EDB: { en: "Edinburgh Waverley", cy: "Caeredin Waverley" },
    },
    typicalDurationMinutes: 262,
    quotesByBand: {
      anytime: [
        { from: "KGX", to: "EDB", farePence: p(38800), ticketType: "SOR" },
        { from: "KGX", to: "YRK", farePence: p(16400), ticketType: "SOR" },
        { from: "YRK", to: "NCL", farePence: p(4890), ticketType: "SOR" },
        { from: "NCL", to: "EDB", farePence: p(5960), ticketType: "SOR" },
      ],
      offpeak: [
        { from: "KGX", to: "EDB", farePence: p(19450), ticketType: "SVR" },
        { from: "KGX", to: "PBO", farePence: p(5420), ticketType: "SVR" },
        { from: "PBO", to: "NCL", farePence: p(6980), ticketType: "SVR" },
        { from: "NCL", to: "EDB", farePence: p(4210), ticketType: "SVR" },
      ],
      advance: [
        { from: "KGX", to: "EDB", farePence: p(11800), ticketType: "ADV" },
        { from: "KGX", to: "YRK", farePence: p(4950), ticketType: "ADV" },
        { from: "YRK", to: "EDB", farePence: p(3840), ticketType: "ADV" },
      ],
    },
    departures: [
      {
        serviceId: "1S08",
        scheduledTime: "08:00",
        expectedTime: "08:00",
        platform: "1",
        operator: "LNER",
        scheme: "dr30",
        status: "on-time",
        delayMinutes: 0,
        callingSummary: "YRK · DAR · NCL · EDB",
      },
      {
        serviceId: "1S10",
        scheduledTime: "09:00",
        expectedTime: "09:42",
        platform: "2",
        operator: "LNER",
        scheme: "dr30",
        status: "delayed",
        delayMinutes: 42,
        callingSummary: "PBO · YRK · NCL · EDB",
      },
    ],
  },
  {
    id: "eus-man",
    origin: { crs: "EUS", nlc: "1444", nameEn: "London Euston", nameCy: "Llundain Euston" },
    destination: { crs: "MAN", nlc: "2968", nameEn: "Manchester Piccadilly", nameCy: "Manceinion Piccadilly" },
    operator: "Avanti West Coast",
    scheme: "dr15",
    callingPoints: ["EUS", "MKC", "SOT", "MAC", "SPT", "MAN"],
    stationNames: {
      EUS: { en: "London Euston", cy: "Llundain Euston" },
      MKC: { en: "Milton Keynes Central", cy: "Milton Keynes Canolog" },
      SOT: { en: "Stoke-on-Trent", cy: "Stoke-on-Trent" },
      MAC: { en: "Macclesfield", cy: "Macclesfield" },
      SPT: { en: "Stockport", cy: "Stockport" },
      MAN: { en: "Manchester Piccadilly", cy: "Manceinion Piccadilly" },
    },
    typicalDurationMinutes: 127,
    quotesByBand: {
      anytime: [
        { from: "EUS", to: "MAN", farePence: p(36940), ticketType: "SOR" },
        { from: "EUS", to: "MKC", farePence: p(5240), ticketType: "SDR" },
        { from: "MKC", to: "SOT", farePence: p(8920), ticketType: "SOR" },
        { from: "SOT", to: "MAN", farePence: p(2860), ticketType: "SDR" },
      ],
      offpeak: [
        { from: "EUS", to: "MAN", farePence: p(11380), ticketType: "SVR" },
        { from: "EUS", to: "SOT", farePence: p(6940), ticketType: "SVR" },
        { from: "SOT", to: "MAN", farePence: p(1980), ticketType: "CDR" },
      ],
      advance: [
        { from: "EUS", to: "MAN", farePence: p(7650), ticketType: "ADV" },
        { from: "EUS", to: "MKC", farePence: p(2140), ticketType: "ADV" },
        { from: "MKC", to: "MAN", farePence: p(3620), ticketType: "ADV" },
      ],
    },
    departures: [
      {
        serviceId: "1H12",
        scheduledTime: "08:20",
        expectedTime: "08:20",
        platform: "6",
        operator: "Avanti West Coast",
        scheme: "dr15",
        status: "on-time",
        delayMinutes: 0,
        callingSummary: "MKC · SOT · MAC · SPT · MAN",
      },
      {
        serviceId: "1H16",
        scheduledTime: "08:40",
        expectedTime: "09:04",
        platform: "7",
        operator: "Avanti West Coast",
        scheme: "dr15",
        status: "delayed",
        delayMinutes: 24,
        callingSummary: "SOT · MAC · SPT · MAN",
      },
    ],
  },
  {
    id: "bhm-bri",
    origin: { crs: "BHM", nlc: "1127", nameEn: "Birmingham New Street", nameCy: "Birmingham New Street" },
    destination: { crs: "BRI", nlc: "3231", nameEn: "Bristol Temple Meads", nameCy: "Bryste Temple Meads" },
    operator: "CrossCountry",
    scheme: "dr30",
    callingPoints: ["BHM", "CNM", "BPW", "BRI"],
    stationNames: {
      BHM: { en: "Birmingham New Street", cy: "Birmingham New Street" },
      CNM: { en: "Cheltenham Spa", cy: "Cheltenham Spa" },
      BPW: { en: "Bristol Parkway", cy: "Bristol Parkway" },
      BRI: { en: "Bristol Temple Meads", cy: "Bryste Temple Meads" },
    },
    typicalDurationMinutes: 86,
    quotesByBand: {
      anytime: [
        { from: "BHM", to: "BRI", farePence: p(11480), ticketType: "SOR" },
        { from: "BHM", to: "CNM", farePence: p(3620), ticketType: "SDR" },
        { from: "CNM", to: "BRI", farePence: p(2940), ticketType: "SDR" },
      ],
      offpeak: [
        { from: "BHM", to: "BRI", farePence: p(6940), ticketType: "SVR" },
        { from: "BHM", to: "CNM", farePence: p(2580), ticketType: "CDR" },
        { from: "CNM", to: "BRI", farePence: p(2210), ticketType: "CDR" },
      ],
      advance: [
        { from: "BHM", to: "BRI", farePence: p(4200), ticketType: "ADV" },
        { from: "BHM", to: "CNM", farePence: p(1420), ticketType: "ADV" },
        { from: "CNM", to: "BRI", farePence: p(1380), ticketType: "ADV" },
      ],
    },
    departures: [
      {
        serviceId: "1V48",
        scheduledTime: "09:12",
        expectedTime: "09:12",
        platform: "9B",
        operator: "CrossCountry",
        scheme: "dr30",
        status: "on-time",
        delayMinutes: 0,
        callingSummary: "CNM · BPW · BRI",
      },
      {
        serviceId: "1V52",
        scheduledTime: "09:42",
        expectedTime: "10:15",
        platform: "8A",
        operator: "CrossCountry",
        scheme: "dr30",
        status: "delayed",
        delayMinutes: 33,
        callingSummary: "CNM · BPW · BRI",
      },
    ],
  },
];

export function priceCorridor(
  corridorId: string,
  band: FareBand,
  railcard: RailcardId,
): PricedCorridorResult {
  const corridor = UK_CORRIDORS.find((c) => c.id === corridorId) ?? UK_CORRIDORS[0]!;
  const rawQuotes = corridor.quotesByBand[band];

  let anyMinFare = false;
  const discountedQuotes: FareQuoteEdge[] = rawQuotes.map((edge) => {
    const res = applyRailcardPence(edge.farePence, railcard, band);
    if (res.minFareApplied) anyMinFare = true;
    return { ...edge, farePence: res.discountedPence };
  });

  const itinerary = findCheapestSplit(corridor.callingPoints, discountedQuotes);
  if (!itinerary) {
    throw new Error(`No itinerary resolved for corridor ${corridor.id}`);
  }

  const through = itinerary.throughPence ?? itinerary.totalPence;
  const savingsPercent =
    through > 0 ? Math.floor((itinerary.savingsPence * 100) / through) : 0;

  const isReturn = band !== "advance";
  const singleLegPence = (
    isReturn ? Math.floor((itinerary.totalPence + 1) / 2) : itinerary.totalPence
  ) as Pence;

  const departuresWithRepay = corridor.departures.map((dep) => ({
    ...dep,
    delayRepay: calculateDelayRepay({
      delayMinutes: dep.delayMinutes,
      singleLegPence,
      isReturnTicket: isReturn,
      scheme: dep.scheme,
    }),
  }));

  return {
    corridor,
    band,
    railcard,
    itinerary,
    savingsPercent,
    bookingFeePence: p(0),
    minFareApplied: anyMinFare,
    departuresWithRepay,
  };
}

export function stationLabel(
  corridor: RailCorridor,
  crs: string,
  locale: Locale,
): string {
  const entry = corridor.stationNames[crs];
  if (!entry) return crs;
  return locale === "cy-GB" ? entry.cy : entry.en;
}

export interface RealWall {
  readonly number: number;
  readonly kind: "commercial" | "domain";
  readonly titleEn: string;
  readonly titleCy: string;
  readonly summaryEn: string;
  readonly summaryCy: string;
}

export const SIX_REAL_WALLS: readonly RealWall[] = [
  {
    number: 1,
    kind: "commercial",
    titleEn: "RDG TIS Accreditation & RSPS3001 Signing Keys",
    titleCy: "Achrediad TIS RDG ac Allweddi Llofnodi RSPS3001",
    summaryEn:
      "Station barriers validate Type 06 Aztec signatures against RSP production keys tied to a 2-char IssuingSystemID (6\u201318 months accreditation). Open GBR implements the FOIA RSPS3001 bitfields behind RspSigningPort with strict ZZ test watermarks.",
    summaryCy:
      "Mae rhwystrau gorsaf yn dilysu llofnodion Aztec Math 06 yn erbyn allweddi cynhyrchu RSP. Mae Open GBR yn gweithredu meysydd bit FOIA RSPS3001 gyda dyfrnodau prawf ZZ llym.",
  },
  {
    number: 2,
    kind: "commercial",
    titleEn: "RARS2 Seat Quotas, RCS (RSPS2001) & ToD (CTR)",
    titleCy: "Cwotâu Seddi RARS2, RCS (RSPS2001) a ToD (CTR)",
    summaryEn:
      "Open Rail Data Marketplace gives timetables, permanent fares, routes, and live Darwin — not live Advance seat buckets or TVM collection codes. Open GBR isolates them behind Pragma 2.0 doors backed by 1,000-seed fault-injected twins.",
    summaryCy:
      "Mae data agored yn rhoi amserlenni, prisiau, a Darwin byw — nid bwcedi seddi Advance byw. Mae Open GBR yn eu hynysu y tu ôl i ddrysau Pragma 2.0 ac efelychwyr DST.",
  },
  {
    number: 3,
    kind: "commercial",
    titleEn: "LENNON Clearing & PCI Card Acquiring",
    titleCy: "Clirio LENNON a Phrosesu Cardiau PCI",
    summaryEn:
      "National rail revenue clears across 14+ TOCs, TfW, ScotRail, and open-access operators via nightly LENNON files alongside PCI-DSS acquiring. Open GBR enforces integer Minted<Pence> conservation and zero PCI custody in web/gateway tiers.",
    summaryCy:
      "Mae refeniw rheilffyrdd yn clirio ar draws 14+ TOC trwy ffeiliau LENNON bob nos. Mae Open GBR yn gorfodi ceiniogau cyfanrif Minted<Pence> a dim data PCI yn yr haen we.",
  },
  {
    number: 4,
    kind: "domain",
    titleEn: "UK Fares & Routeing Guide Legacy Rules (RSPS5045)",
    titleCy: "Rheolau Etifeddol Prisiau a Chymorth Llwybro (RSPS5045)",
    summaryEn:
      "Map chains, shortest-route + 3 miles, negative/positive easements, Maltese Cross transfers, 2-char restriction codes, Railcard minimum fares, and NRCoT Condition 19 splits — modeled as pure, auditable Effect + TypeScript.",
    summaryCy:
      "Cadwyni map, llwybr byrraf + 3 milltir, codau cyfyngu 2-nod, prisiau isaf Cerdyn Rheilffordd, a hollti Amod 19 — wedi\u2019u modelu mewn TypeScript pur y gellir ei archwilio.",
  },
  {
    number: 5,
    kind: "domain",
    titleEn: "National Disruption Peak Scale",
    titleCy: "Graddfa Uchaf Aflonyddwch Cenedlaethol",
    summaryEn:
      "When storms hit the West Coast or Great Western Main Line, hundreds of thousands poll departures and claim Delay Repay at once. Immutable edge fare snapshots plus sharded Durable Objects keep UK edge latency sub-50ms.",
    summaryCy:
      "Pan fydd storm yn taro\u2019r brif linell, mae cannoedd o filoedd yn gwirio ymadawiadau a Thalu am Oedi ar unwaith. Mae storfa ymyl a Durable Objects yn cadw oedi islaw 50ms.",
  },
  {
    number: 6,
    kind: "domain",
    titleEn: "GDS Service Standard, WCAG 2.2 AA, Cymraeg & Tunnels",
    titleCy: "Safon Gwasanaeth GDS, WCAG 2.2 AA, Cymraeg a Thwneli",
    summaryEn:
      "Offline-first PWA ticket caching survives zero-signal underground barriers; verified WCAG 2.2 AA contrast & landmarks plus full en-GB / cy-GB localisation serve every passenger equitably.",
    summaryCy:
      "Mae storio tocynnau PWA all-lein yn gweithio mewn twneli heb signal; mae cyferbyniad WCAG 2.2 AA a chefnogaeth lawn en-GB / cy-GB yn gwasanaethu pob teithiwr.",
  },
];

export { formatGbp };
