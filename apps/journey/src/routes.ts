/** Public read-only routes. No `cloudflare:workers` import, so the local server can run them too. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HeraError, fn as heraFn } from "@sibylline-labs/hera/core";
import { publicRoute } from "@sibylline-labs/hera/routes";
import {
  GB_STATION_COUNT,
  ZERO_PENCE,
  computeGroupPricing,
  evaluatePublishedJourneyWithModelFares,
  evaluateRailcardDiscount,
  evaluateRestriction,
  findFares,
  formatGbp,
  getGbStation,
  getStationGroup,
  isNationalRestrictionValid,
  isStationGroupId,
  mergeStationPairs,
  normalizeRailcardCode,
  optimizeJourneySplit,
  planJourneys,
  planNationalJourneys,
  priceTicketOptions,
  quoteNationalFares,
  rankStationPairs,
  searchGbStations,
  searchStationGroups,
  searchStations,
  shareAStation,
  stationGroupName,
  stationsOf,
  trainsOf,
  type ChosenPair,
  type DataSourceProvenance,
  type FareMatrixTier,
  type FareQuote,
  type GbStation,
  type GroupPricing,
  type IsoDate,
  type Journey,
  type JourneyFareMatrix,
  type JourneySplitResult,
  type PassengerSelection,
  type Pence,
  type PlannedNationalJourneyItem,
  type RailDataset,
  type RailcardCode,
  type RailcardDiscountResult,
  type StationPair,
  type StationTimetablePlanResult,
  type TicketOption,
  type TicketSearchType,
  addPence,
} from "@open-gbr/rail-core";
import { DEFAULT_UK_BANK_HOLIDAYS } from "@open-gbr/rail-core";
import { FaresQuery, FaresReply, JourneysQuery, JourneysReply, parseRailcardCsv, StationsQuery, StationsReply } from "./contract.ts";
import { seedJourneySource, type JourneyDatasetSource } from "./dataset.ts";

const service = "open-gbr-journey";

export class StationNotFoundError extends HeraError.define("StationNotFoundError", {
  code: "not_found",
  status: 404,
  publicMessage: "No Great Britain National Rail station has that CRS code",
  fields: { crs: Schema.String },
}) {}

export class InvalidReturnDateError extends HeraError.define("InvalidReturnDateError", {
  code: "invalid_request",
  status: 400,
  publicMessage: "Return date must be on or after the outward travel date",
  fields: { date: Schema.String, returnDate: Schema.String },
}) {}

const DEFAULT_JOURNEYS = 5;
const DEFAULT_STATIONS = 15;
const DEFAULT_FARES_DEPART_MINUTES = 600;

/** The `TravelDate` check has already accepted the text. */
function travelDate(text: string): IsoDate {
  return text as IsoDate;
}

function parseClockMinutes(text: string): number {
  const [hours = "0", minutes = "0"] = text.split(":");
  return Number(hours) * 60 + Number(minutes);
}

function clock(minutes: number): string {
  const ofDay = ((minutes % 1440) + 1440) % 1440;
  const hours = String(Math.floor(ofDay / 60)).padStart(2, "0");
  return `${hours}:${String(ofDay % 60).padStart(2, "0")}`;
}

/** Local railway time; `dayOffset` is 1 when the time falls on the morning after the search date. */
function moment(minutes: number) {
  return { time: clock(minutes), dayOffset: Math.floor(minutes / 1440) };
}

function optionalMoment(minutes: number | null) {
  return minutes === null ? null : moment(minutes);
}

function resolveRailcardSelection(
  single?: string,
  csv?: string,
): readonly RailcardCode[] {
  const codes: RailcardCode[] = [];
  if (single) {
    const norm = normalizeRailcardCode(single);
    if (norm) codes.push(norm);
  }
  if (csv) {
    for (const code of parseRailcardCsv(csv) ?? []) {
      if (codes.length < 9) codes.push(code);
    }
  }
  return codes;
}

function formatRailcardSummary(discount: RailcardDiscountResult) {
  return {
    code: discount.railcard,
    eligible: discount.eligible,
    reason: discount.reason,
    discountPence: discount.discountPence,
    minimumFarePence: discount.minimumFarePence,
    minimumFareApplied: discount.minimumFareApplied,
    julyAugustExempt: discount.julyAugustExempt,
  };
}

function fareBody(fare: FareQuote, discount?: RailcardDiscountResult) {
  const { pence, ...rest } = fare;
  if (!discount) {
    return { amountPence: pence, display: formatGbp(pence), ...rest };
  }
  return {
    amountPence: discount.discountedPence,
    display: formatGbp(discount.discountedPence),
    originalPence: discount.originalPence,
    discountPence: discount.discountPence,
    railcard: {
      code: discount.railcard,
      eligible: discount.eligible,
      reason: discount.reason,
      minimumFarePence: discount.minimumFarePence,
      minimumFareApplied: discount.minimumFareApplied,
      julyAugustExempt: discount.julyAugustExempt,
    },
    ...rest,
  };
}

function fareMatrixTierBody(tier: FareMatrixTier) {
  return {
    ticketCode: tier.ticketCode,
    description: tier.description,
    travelClass: tier.travelClass,
    kind: tier.kind,
    amountPence: tier.amountPence,
    originalPence: tier.originalPence,
    display: tier.display,
    restrictionCode: tier.restrictionCode,
    validForDeparture: tier.validForDeparture,
    railcard: tier.railcard ? formatRailcardSummary(tier.railcard) : null,
  };
}

function fareMatrixBody(matrix: JourneyFareMatrix) {
  return {
    standard: {
      advance: fareMatrixTierBody(matrix.standard.advance),
      offPeak: fareMatrixTierBody(matrix.standard.offPeak),
      anytime: fareMatrixTierBody(matrix.standard.anytime),
    },
    first: {
      advance: fareMatrixTierBody(matrix.first.advance),
      offPeak: fareMatrixTierBody(matrix.first.offPeak),
      anytime: fareMatrixTierBody(matrix.first.anytime),
    },
  };
}

type StationNameResolver = (crs: string) => { readonly crs: string; readonly name: string };

function datasetStationResolver(dataset: RailDataset): StationNameResolver {
  return (crs: string) => ({
    crs,
    name: dataset.stations.get(crs)?.name ?? getGbStation(crs)?.name ?? crs,
  });
}

function gbStationResolver(): StationNameResolver {
  return (crs: string) => ({
    crs,
    name: getGbStation(crs)?.name ?? crs,
  });
}

function splitTicketBody(resolveName: StationNameResolver, split: JourneySplitResult) {
  const throughPence: Pence | null = split.throughPence;
  const splitPence: Pence | null = split.splitPence;
  const savingsPence: Pence = split.savingsPence;
  const bookingFeePence: Pence = split.bookingFeePence;

  return {
    throughPence,
    throughDisplay: throughPence !== null ? formatGbp(throughPence) : null,
    splitPence,
    splitDisplay: splitPence !== null ? formatGbp(splitPence) : null,
    savingsPence,
    savingsDisplay: formatGbp(savingsPence),
    bookingFeePence,
    bookingFeeDisplay: formatGbp(bookingFeePence),
    isSplit: split.isSplit,
    splitStations: split.splitStations,
    railcard: split.railcard,
    routeing: {
      permitted: split.routeing.permitted,
      reason: split.routeing.reason,
      matchedMaps: split.routeing.matchedMaps,
      crossLondonTransfer: split.routeing.crossLondonTransfer,
      malteseCrossRequired: split.routeing.malteseCrossRequired,
    },
    legs: split.legs.map((leg) => ({
      from: resolveName(leg.from),
      to: resolveName(leg.to),
      amountPence: leg.farePence,
      originalPence: leg.originalPence,
      display: formatGbp(leg.farePence),
      ticket: leg.ticket,
      route: leg.route,
      toc: leg.toc,
      restriction: {
        code: leg.restriction.code,
        valid: leg.restriction.valid,
        reason: leg.restriction.reason,
        description: leg.restriction.description,
      },
      railcard: leg.railcard ? formatRailcardSummary(leg.railcard) : null,
    })),
  };
}

function journeyBody(
  resolveName: StationNameResolver,
  journey: Journey,
  split: JourneySplitResult,
  extras?: {
    readonly fareMatrix?: JourneyFareMatrix;
    readonly groupPricing?: GroupPricing;
    readonly ticketOptions?: readonly TicketOption[];
  },
) {
  return {
    departure: moment(journey.departure),
    arrival: moment(journey.arrival),
    durationMinutes: journey.arrival - journey.departure,
    changes: journey.changes,
    legs: journey.legs.map((leg) => ({
      trainUid: leg.uid,
      toc: leg.toc,
      ...(leg.mode && leg.mode !== "RAIL" ? { mode: leg.mode } : {}),
      ...(leg.association ? { association: leg.association } : {}),
      from: resolveName(leg.from),
      to: resolveName(leg.to),
      departure: moment(leg.departure),
      arrival: moment(leg.arrival),
      calls: leg.calls.map((call) => ({
        ...resolveName(call.crs),
        arrival: optionalMoment(call.arrival),
        departure: optionalMoment(call.departure),
        platform: call.platform,
      })),
    })),
    splitTicket: splitTicketBody(resolveName, split),
    ...(extras?.fareMatrix ? { fareMatrix: fareMatrixBody(extras.fareMatrix) } : {}),
    ...(extras?.groupPricing ? { groupPricing: extras.groupPricing } : {}),
    ticketOptions: extras?.ticketOptions ?? [],
  };
}


/** What the published timetable shows that a passenger should be told. */
function advisoriesOf(
  plan: StationTimetablePlanResult,
  direction: "outward" | "return",
  asked: { readonly from: string; readonly to: string },
): NonNullable<(typeof JourneysReply.Type)["advisories"]> {
  const place = gbStationResolver();
  const last = plan.latest;
  return [
    ...plan.diversions.map(({ end, asked: crs, used, usuallyDirect }) => ({
      code: usuallyDirect ? ("diverted" as const) : ("alternative_station" as const),
      direction,
      end,
      asked: place(crs),
      used: used.map(place),
    })),
    ...(last
      ? [
          {
            code: "no_later_trains" as const,
            direction,
            end: "origin" as const,
            asked: place(asked.from),
            used: [place(trainsOf(last)[0]?.from ?? asked.from)],
            lastDeparture: moment(last.departure),
          },
        ]
      : []),
  ];
}

function coverage({ validFrom, validTo }: RailDataset) {
  return { validFrom, validTo };
}

function isLseRegion(station: GbStation | undefined): boolean {
  return station !== undefined && (station.region === "L" || station.region === "SE" || station.region === "EA");
}

const requireGbStation = heraFn("Journey.requireGbStation")(function* (crs: string) {
  const station = getGbStation(crs);
  if (!station) return yield* new StationNotFoundError({ crs });
  return station;
});

/** Prices the modelled network's fares for each planned train, singles and returns alike. */
const nationalJourneyBodies = heraFn("Journey.nationalJourneyBodies")(function* (input: {
  readonly items: readonly PlannedNationalJourneyItem[];
  readonly from: GbStation;
  readonly to: GbStation;
  readonly date: IsoDate;
  readonly passengers: PassengerSelection;
}) {
  const { from, to, date, passengers } = input;
  const fares = yield* quoteNationalFares({ from: from.crs, to: to.crs, date });
  const bodies = [];
  for (const item of input.items) {
    // A ticket is valid by the time of the train, not of the Tube to it.
    const departureMinutes = trainsOf(item.journey)[0]?.departure ?? item.journey.departure;
    const ticketOptions = yield* priceTicketOptions({
      fares,
      date,
      departureMinutes,
      passengers,
      originCrs: from.crs,
      inNetworkArea: isLseRegion(from) && isLseRegion(to),
      allows: (code) =>
        Effect.succeed(
          isNationalRestrictionValid(code, date, departureMinutes, DEFAULT_UK_BANK_HOLIDAYS),
        ),
    });
    bodies.push(
      journeyBody(gbStationResolver(), item.journey, item.splitTicket, {
        fareMatrix: item.fareMatrix,
        groupPricing: item.groupPricing,
        ticketOptions,
      }),
    );
  }
  return bodies;
});

const evaluateDatasetJourneys = heraFn("Journey.evaluateDatasetJourneys")(function* (input: {
  readonly dataset: RailDataset;
  readonly journeys: readonly Journey[];
  readonly fromCrs: string;
  readonly toCrs: string;
  readonly date: IsoDate;
  readonly passengers: PassengerSelection;
}) {
  const primaryRailcard = input.passengers.railcards[0];
  const fares = findFares(input.dataset, input.fromCrs, input.toCrs, input.date);
  const inNetworkArea =
    isLseRegion(getGbStation(input.fromCrs)) && isLseRegion(getGbStation(input.toCrs));
  const resolveName = datasetStationResolver(input.dataset);
  const evaluated = [];

  for (const journey of input.journeys) {
    const split = yield* optimizeJourneySplit({
      dataset: input.dataset,
      journey,
      date: input.date,
      ...(primaryRailcard ? { railcard: primaryRailcard } : {}),
    });

    let groupPricing: GroupPricing | undefined;
    if (split.splitPence !== null && split.throughPence !== null) {
      const splitUndiscounted = split.legs.reduce(
        (acc, leg) => addPence(acc, leg.originalPence),
        ZERO_PENCE,
      );
      const throughUndiscounted = split.throughFare?.originalPence ?? split.throughPence;
      const fromGb = getGbStation(journey.legs[0]?.from ?? "");
      const toGb = getGbStation(journey.legs[journey.legs.length - 1]?.to ?? "");
      const inLse = isLseRegion(fromGb) && isLseRegion(toGb);
      groupPricing = yield* computeGroupPricing({
        passengers: input.passengers,
        railcardResults: split.legs.map((leg) => leg.railcard),
        splitUnitPence: split.splitPence,
        throughUnitPence: split.throughPence,
        splitUndiscountedUnitPence: splitUndiscounted,
        throughUndiscountedUnitPence: throughUndiscounted,
        date: input.date,
        departureMinutes: journey.departure,
        ticketCode: split.throughFare?.ticket.code ?? split.legs[0]?.ticket.code ?? "SOS",
        travelClass: "standard",
        inNetworkArea: inLse,
        whollyInLondonSouthEast: inLse,
        bankHolidays: DEFAULT_UK_BANK_HOLIDAYS,
      });
    }

    const calls = journey.legs.flatMap((leg) => leg.calls);
    const ticketOptions = yield* priceTicketOptions({
      fares,
      date: input.date,
      departureMinutes: journey.departure,
      passengers: input.passengers,
      originCrs: input.fromCrs,
      inNetworkArea,
      feedData: input.dataset.railcardData,
      allows: (code) =>
        Effect.map(
          evaluateRestriction({
            restrictionCode: code,
            date: input.date,
            direction: "outward",
            calls,
            table: input.dataset.restrictionTable,
            bankHolidays: DEFAULT_UK_BANK_HOLIDAYS,
          }),
          (result) => result.valid,
        ),
    });

    evaluated.push(
      journeyBody(resolveName, journey, split, {
        ...(groupPricing ? { groupPricing } : {}),
        ticketOptions,
      }),
    );
  }
  return evaluated;
});

/**
 * The seed pack times some trains it holds no fares for, such as Cardiff to Paddington. The network
 * model answers for those, so a passenger never sees a train they cannot buy. A live feed always wins.
 */
const sellsFares = heraFn("Journey.sellsFares")(function* (
  source: JourneyDatasetSource,
  fromCrs: string,
  toCrs: string,
  date: IsoDate,
) {
  if (source.kind !== "seed") return true;
  return findFares(yield* source.faresDataset(fromCrs, date), fromCrs, toCrs, date).length > 0;
});

const priceFareList = heraFn("Journey.priceFareList")(function* (input: {
  readonly fares: readonly FareQuote[];
  readonly fromCrs: string;
  readonly toCrs: string;
  readonly date: IsoDate;
  readonly departureMinutes: number;
  readonly railcard?: RailcardCode;
  readonly feedData?: RailDataset["railcardData"];
}) {
  if (!input.railcard) {
    return input.fares.map((fare) => fareBody(fare));
  }
  const fromGb = getGbStation(input.fromCrs);
  const toGb = getGbStation(input.toCrs);
  const inLse = isLseRegion(fromGb) && isLseRegion(toGb);
  const priced = [];
  for (const fare of input.fares) {
    const discount = yield* evaluateRailcardDiscount({
      railcard: input.railcard,
      farePence: fare.pence,
      date: input.date,
      departureMinutes: input.departureMinutes,
      ticketCode: fare.ticket.code,
      travelClass: fare.ticket.travelClass,
      routeCode: fare.route.code,
      originCrs: input.fromCrs,
      inNetworkArea: inLse,
      whollyInLondonSouthEast: inLse,
      ...(input.feedData ? { feedData: input.feedData } : {}),
    });
    priced.push(fareBody(fare, discount));
  }
  return priced;
});

type BetweenStations<Query> = Omit<Query, "from" | "to"> & { readonly from: string; readonly to: string };

const isCitySearch = ({ from, to }: { readonly from: string; readonly to: string }): boolean => isStationGroupId(from) || isStationGroupId(to);

const placeOf = (code: string) => {
  const group = getStationGroup(code);
  return { crs: code, name: group ? stationGroupName(group) : (getGbStation(code)?.name ?? code) };
};

/** The fares between two stations, from the best source that has them. */
const findPairFares = heraFn("Journey.findFares")(function* (source: JourneyDatasetSource, query: BetweenStations<typeof FaresQuery.Type>) {
  const date = travelDate(query.date);
  const railcardCodes = resolveRailcardSelection(query.railcard, query.railcards);
  const primaryRailcard = railcardCodes[0];
  const departureMinutes = query.departAt
    ? parseClockMinutes(query.departAt)
    : query.time
      ? parseClockMinutes(query.time)
      : DEFAULT_FARES_DEPART_MINUTES;
  const ticketType: TicketSearchType | undefined = query.ticketType;

  // Always read live snapshot first when bound so broken R2/KV stores fail closed 503.
  const dataset = yield* source.faresDataset(query.from, date);
  const dsFrom = dataset.stations.get(query.from);
  const dsTo = dataset.stations.get(query.to);

  if (dsFrom && dsTo) {
    const rawFares = findFares(dataset, dsFrom.crs, dsTo.crs, date);
    const filtered =
      ticketType === "single"
        ? rawFares.filter((f) => f.ticket.kind === "single")
        : ticketType === "return" || ticketType === "open_return"
          ? rawFares.filter((f) => f.ticket.kind === "return")
          : rawFares;

    // Live RDM snapshot always wins when both stations are present in the live snapshot.
    // Seed corridor wins when it has exact published RSPS5045 fares for this pair.
    if (source.kind !== "seed" || filtered.length > 0) {
      const dataSource: DataSourceProvenance =
        source.kind !== "seed" ? "rdm-live-snapshot" : "exact-corridor-timetable";
      const priced = yield* priceFareList({
        fares: filtered,
        fromCrs: dsFrom.crs,
        toCrs: dsTo.crs,
        date,
        departureMinutes,
        ...(primaryRailcard ? { railcard: primaryRailcard } : {}),
        feedData: dataset.railcardData,
      });
      return {
        dataSource,
        from: { crs: dsFrom.crs, name: dsFrom.name },
        to: { crs: dsTo.crs, name: dsTo.name },
        date: query.date,
        ...(primaryRailcard ? { railcard: primaryRailcard } : {}),
        fares: priced,
      };
    }
  }

  // Layer national network model beneath live RDM snapshots and exact 3-corridor flows.
  const gbFrom = yield* requireGbStation(query.from);
  const gbTo = yield* requireGbStation(query.to);
  const modelledFares = yield* quoteNationalFares({
    from: gbFrom.crs,
    to: gbTo.crs,
    date,
    ...(ticketType ? { ticketType } : {}),
  });
  const priced = yield* priceFareList({
    fares: modelledFares,
    fromCrs: gbFrom.crs,
    toCrs: gbTo.crs,
    date,
    departureMinutes,
    ...(primaryRailcard ? { railcard: primaryRailcard } : {}),
  });

  return {
    dataSource: "national-network-model" as const satisfies DataSourceProvenance,
    from: { crs: gbFrom.crs, name: gbFrom.name },
    to: { crs: gbTo.crs, name: gbTo.name },
    date: query.date,
    ...(primaryRailcard ? { railcard: primaryRailcard } : {}),
    fares: priced,
  };
});

/** The journeys between two stations, from the best source that has them. */
const searchPair = heraFn("Journey.searchJourneys")(function* (
  source: JourneyDatasetSource,
  query: BetweenStations<typeof JourneysQuery.Type>,
  /** How to search the published timetable, when the pair was chosen for a city. */
  chosen: Partial<Pick<ChosenPair, "cityEnds" | "readInterchanges">> = {},
) {
  const date = travelDate(query.date);
  const returnDate = query.returnDate ? travelDate(query.returnDate) : undefined;
  if (returnDate !== undefined && returnDate < date) {
    return yield* new InvalidReturnDateError({ date, returnDate });
  }

  const departAfterText = query.departAfter ?? query.time ?? "00:00";
  const departAfterMinutes = parseClockMinutes(departAfterText);
  const returnTimeMinutes = query.returnTime ? parseClockMinutes(query.returnTime) : undefined;
  const limit = Number(query.limit ?? DEFAULT_JOURNEYS);
  const adults = Number(query.adults ?? 1);
  const children = Number(query.children ?? 0);
  const railcardCodes = resolveRailcardSelection(query.railcard, query.railcards);
  const primaryRailcard = railcardCodes[0];
  const ticketType: TicketSearchType =
    query.ticketType ?? (returnDate !== undefined ? "return" : "single");
  const passengers: PassengerSelection = {
    adults,
    children,
    railcards: railcardCodes,
  };

  // Always load timetable dataset first so broken live R2/KV bindings fail closed 503.
  const ttDataset = yield* source.timetableDataset(date);
  const dsFrom = ttDataset.stations.get(query.from);
  const dsTo = ttDataset.stations.get(query.to);

  if (dsFrom && dsTo) {
    const journeys = planJourneys(ttDataset, {
      from: dsFrom.crs,
      to: dsTo.crs,
      date,
      departAfter: departAfterMinutes,
      limit,
    });

    if (journeys.length > 0 && (yield* sellsFares(source, dsFrom.crs, dsTo.crs, date))) {
      const dataSource: DataSourceProvenance =
        source.kind !== "seed" ? "rdm-live-snapshot" : "exact-corridor-timetable";
      const fareOrigins = new Set<string>([dsFrom.crs]);
      for (const journey of journeys) {
        for (const leg of journey.legs) {
          for (const call of leg.calls) fareOrigins.add(call.crs);
        }
      }
      const dataset = yield* source.journeyFaresDataset(date, [...fareOrigins]);
      const evaluatedJourneys = yield* evaluateDatasetJourneys({
        dataset,
        journeys,
        fromCrs: dsFrom.crs,
        toCrs: dsTo.crs,
        date,
        passengers,
      });

      const rawFares = findFares(dataset, dsFrom.crs, dsTo.crs, date);
      const selectedFares =
        ticketType === "single"
          ? rawFares.filter(({ ticket }) => ticket.kind === "single")
          : rawFares.some(({ ticket }) => ticket.kind === "return")
            ? rawFares.filter(({ ticket }) => ticket.kind === "return")
            : rawFares.filter(({ ticket }) => ticket.kind === "single");

      const fareList = yield* priceFareList({
        fares: selectedFares,
        fromCrs: dsFrom.crs,
        toCrs: dsTo.crs,
        date,
        departureMinutes: journeys[0]?.departure ?? departAfterMinutes,
        ...(primaryRailcard ? { railcard: primaryRailcard } : {}),
        feedData: dataset.railcardData,
      });

      // Optional return leg planning when `ticketType=return` or `returnDate` is requested.
      let returnJourneys: readonly ReturnType<typeof journeyBody>[] | undefined;
      let returnDataSource: DataSourceProvenance = dataSource;
      if (ticketType === "return" || returnDate !== undefined) {
        const retDate = returnDate ?? date;
        const retAfter = returnTimeMinutes ?? Math.min(1380, (journeys[0]?.arrival ?? departAfterMinutes) + 60);
        const retTt = retDate === date ? ttDataset : yield* source.timetableDataset(retDate);
        const retRaw = planJourneys(retTt, {
          from: dsTo.crs,
          to: dsFrom.crs,
          date: retDate,
          departAfter: retAfter,
          limit,
        });
        if (retRaw.length > 0 && (yield* sellsFares(source, dsTo.crs, dsFrom.crs, retDate))) {
          const retOrigins = new Set<string>([dsTo.crs]);
          for (const j of retRaw) {
            for (const l of j.legs) {
              for (const c of l.calls) retOrigins.add(c.crs);
            }
          }
          const retDataset = yield* source.journeyFaresDataset(retDate, [...retOrigins]);
          returnJourneys = yield* evaluateDatasetJourneys({
            dataset: retDataset,
            journeys: retRaw,
            fromCrs: dsTo.crs,
            toCrs: dsFrom.crs,
            date: retDate,
            passengers,
          });
        } else {
          returnDataSource = "national-network-model";
          const modelledReturn = yield* planNationalJourneys({
            from: dsTo.crs,
            to: dsFrom.crs,
            date: retDate,
            departAfter: retAfter,
            limit,
            ticketType: "single",
            adults,
            children,
            railcards: railcardCodes,
          });
          returnJourneys = modelledReturn
            ? yield* nationalJourneyBodies({
                items: modelledReturn.journeys,
                from: modelledReturn.from,
                to: modelledReturn.to,
                date: retDate,
                passengers,
              })
            : [];
        }
      }

      return {
        dataSource,
        from: { crs: dsFrom.crs, name: dsFrom.name },
        to: { crs: dsTo.crs, name: dsTo.name },
        date: query.date,
        ticketType,
        passengers,
        timetable: coverage(dataset),
        journeys: evaluatedJourneys,
        ...(returnJourneys !== undefined ? { returnJourneys } : {}),
        ...(returnDataSource === dataSource ? {} : { returnDataSource }),
        fares: fareList,
      };
    }
  }

  // Layer nationwide UK multi-hop network planner beneath live RDM snapshots & 3-corridor pack.
  const gbFrom = yield* requireGbStation(query.from);
  const gbTo = yield* requireGbStation(query.to);

  if (gbFrom.crs === gbTo.crs) {
    return {
      dataSource: "national-network-model" as const satisfies DataSourceProvenance,
      from: { crs: gbFrom.crs, name: gbFrom.name },
      to: { crs: gbTo.crs, name: gbTo.name },
      date: query.date,
      ticketType,
      passengers,
      timetable: { validFrom: date, validTo: date },
      journeys: [],
      fares: [],
    };
  }

  // Layer 3: Real published National Rail timetable from R2 (honestly priced with modelled fares
  // until full RSPS5045 fares are loaded into RDM_SNAPSHOT_R2).
  if (source.stationTimetable) {
    const published = yield* source.stationTimetable.planJourneys({
      from: gbFrom.crs,
      to: gbTo.crs,
      date,
      departAfter: departAfterMinutes,
      limit,
      ...chosen,
    });
    if (published !== null) {
      const items: PlannedNationalJourneyItem[] = [];
      for (const journey of published.journeys) {
        items.push(
          yield* evaluatePublishedJourneyWithModelFares({
            journey,
            from: gbFrom,
            to: gbTo,
            date,
            passengers,
          }),
        );
      }
      const evaluatedJourneys = yield* nationalJourneyBodies({
        items,
        from: gbFrom,
        to: gbTo,
        date,
        passengers,
      });

      const advisories = [...advisoriesOf(published, "outward", { from: gbFrom.crs, to: gbTo.crs })];
      let returnJourneys: readonly ReturnType<typeof journeyBody>[] | undefined;
      if (ticketType === "return" || returnDate !== undefined) {
        const retDate = returnDate ?? date;
        const retAfter =
          returnTimeMinutes ??
          Math.min(1380, (published.journeys[0]?.arrival ?? departAfterMinutes) + 60);
        const publishedRet = yield* source.stationTimetable.planJourneys({
          from: gbTo.crs,
          to: gbFrom.crs,
          date: retDate,
          departAfter: retAfter,
          limit,
        });
        if (publishedRet !== null) {
          advisories.push(...advisoriesOf(publishedRet, "return", { from: gbTo.crs, to: gbFrom.crs }));
          const retItems: PlannedNationalJourneyItem[] = [];
          for (const journey of publishedRet.journeys) {
            retItems.push(
              yield* evaluatePublishedJourneyWithModelFares({
                journey,
                from: gbTo,
                to: gbFrom,
                date: retDate,
                passengers,
              }),
            );
          }
          returnJourneys = yield* nationalJourneyBodies({
            items: retItems,
            from: gbTo,
            to: gbFrom,
            date: retDate,
            passengers,
          });
        } else {
          const modelledReturn = yield* planNationalJourneys({
            from: gbTo.crs,
            to: gbFrom.crs,
            date: retDate,
            departAfter: retAfter,
            limit,
            ticketType: "single",
            adults,
            children,
            railcards: railcardCodes,
          });
          returnJourneys = modelledReturn
            ? yield* nationalJourneyBodies({
                items: modelledReturn.journeys,
                from: modelledReturn.from,
                to: modelledReturn.to,
                date: retDate,
                passengers,
              })
            : [];
        }
      }

      const rawFares = yield* quoteNationalFares({
        from: gbFrom.crs,
        to: gbTo.crs,
        date,
        ticketType,
      });
      const fareList = yield* priceFareList({
        fares: rawFares,
        fromCrs: gbFrom.crs,
        toCrs: gbTo.crs,
        date,
        departureMinutes: published.journeys[0]?.departure ?? departAfterMinutes,
        ...(primaryRailcard ? { railcard: primaryRailcard } : {}),
      });

      return {
        dataSource: "published-timetable-modelled-fares" as const satisfies DataSourceProvenance,
        from: { crs: gbFrom.crs, name: gbFrom.name },
        to: { crs: gbTo.crs, name: gbTo.name },
        date: query.date,
        ticketType,
        passengers,
        timetable: {
          validFrom: published.manifest.validFrom,
          validTo: published.manifest.validTo,
        },
        journeys: evaluatedJourneys,
        ...(returnJourneys !== undefined ? { returnJourneys } : {}),
        ...(advisories.length > 0 ? { advisories } : {}),
        fares: fareList,
      };
    }
  }

  const planned = yield* planNationalJourneys({
    from: gbFrom.crs,
    to: gbTo.crs,
    date,
    departAfter: departAfterMinutes,
    limit,
    ticketType,
    adults,
    children,
    railcards: railcardCodes,
    ...(returnDate !== undefined ? { returnDate } : {}),
    ...(returnTimeMinutes !== undefined ? { returnTime: returnTimeMinutes } : {}),
  });

  const evaluatedJourneys = planned
    ? yield* nationalJourneyBodies({ items: planned.journeys, from: gbFrom, to: gbTo, date, passengers })
    : [];
  const returnJourneys = planned?.returnJourneys
    ? yield* nationalJourneyBodies({
        items: planned.returnJourneys,
        from: gbTo,
        to: gbFrom,
        date: returnDate ?? date,
        passengers,
      })
    : undefined;
  const rawFares = planned?.fares ?? [];
  const fareList = yield* priceFareList({
    fares: rawFares,
    fromCrs: gbFrom.crs,
    toCrs: gbTo.crs,
    date,
    departureMinutes: planned?.journeys[0]?.journey.departure ?? departAfterMinutes,
    ...(primaryRailcard ? { railcard: primaryRailcard } : {}),
  });

  return {
    dataSource: "national-network-model" as const satisfies DataSourceProvenance,
    from: { crs: gbFrom.crs, name: gbFrom.name },
    to: { crs: gbTo.crs, name: gbTo.name },
    date: query.date,
    ticketType,
    passengers,
    timetable: { validFrom: date, validTo: returnDate ?? date },
    journeys: evaluatedJourneys,
    ...(returnJourneys !== undefined ? { returnJourneys } : {}),
    fares: fareList,
  };
});

/** From the surest to the least sure. A reply that mixes them is labelled with the least sure. */
const SOURCES_BY_TRUST = ["rdm-live-snapshot", "exact-corridor-timetable", "published-timetable-modelled-fares", "national-network-model"] as const satisfies readonly DataSourceProvenance[];
const leastSure = (sources: readonly DataSourceProvenance[]): DataSourceProvenance =>
  SOURCES_BY_TRUST.findLast((source) => sources.includes(source)) ?? "national-network-model";

type FaresBody = typeof FaresReply.Type;
type JourneysBody = typeof JourneysReply.Type;
type JourneyBody = JourneysBody["journeys"][number];

/** The fares between the quickest pairs of stations of two cities, cheapest first. */
const findCityFares = heraFn("Journey.findCityFares")(function* (source: JourneyDatasetSource, query: typeof FaresQuery.Type) {
  const { from, to } = query;
  for (const crs of [...stationsOf(from), ...stationsOf(to)]) yield* requireGbStation(crs);
  const pairs = shareAStation(from, to) ? [] : rankStationPairs(stationsOf(from), stationsOf(to));
  const replies: FaresBody[] = [];
  for (const pair of pairs) replies.push(yield* findPairFares(source, { ...query, ...pair }));
  const railcard = replies[0]?.railcard;
  return {
    dataSource: leastSure(replies.map(({ dataSource }) => dataSource)),
    from: placeOf(from),
    to: placeOf(to),
    date: query.date,
    ...(railcard ? { railcard } : {}),
    fares: replies
      .flatMap((reply) => reply.fares.map((fare) => ({ ...fare, from: reply.from, to: reply.to })))
      .toSorted((a, b) => a.amountPence - b.amountPence),
  };
});

const minutesOf = ({ time, dayOffset }: { readonly time: string; readonly dayOffset: number }): number =>
  dayOffset * 1440 + parseClockMinutes(time);

/** The least the whole party can pay for a journey, on the kind of ticket searched for. */
function cheapestPence({ ticketOptions, groupPricing }: JourneyBody, kind: "single" | "return"): number | null {
  const prices = ticketOptions.filter((option) => option.kind === kind && option.validForDeparture).map((option) => option.partyTotalPence);
  if (kind === "single" && groupPricing) prices.push(groupPricing.totalPence);
  return prices.length > 0 ? Math.min(...prices) : null;
}

type Advisory = NonNullable<JourneysBody["advisories"]>[number];

/** Says each thing once, whichever pairs it was found for, and in the name of the city where one was asked for. */
function mergeAdvisories(found: readonly Advisory[], from: string, to: string, anyJourney: boolean): readonly Advisory[] {
  const merged = new Map<string, Advisory>();
  for (const advisory of found) {
    if (advisory.code === "no_later_trains" && anyJourney) continue;
    const asked = placeOf(advisory.end === "origin" ? from : to);
    const key = `${advisory.code}:${advisory.end}`;
    const known = merged.get(key);
    if (!known) merged.set(key, { ...advisory, asked });
    else if (advisory.lastDeparture && known.lastDeparture) {
      if (minutesOf(advisory.lastDeparture) > minutesOf(known.lastDeparture)) merged.set(key, { ...advisory, asked });
    } else {
      const used = [...known.used, ...advisory.used.filter(({ crs }) => !known.used.some((place) => place.crs === crs))];
      merged.set(key, { ...known, used });
    }
  }
  return [...merged.values()];
}

/** One direction between two cities: the best of the journeys between their stations. */
const searchCitiesOneWay = heraFn("Journey.searchCitiesOneWay")(function* (
  source: JourneyDatasetSource,
  query: Omit<typeof JourneysQuery.Type, "returnDate" | "returnTime">,
) {
  const { from, to } = query;
  const ends = { from: stationsOf(from), to: stationsOf(to) };
  const departAfter = parseClockMinutes(query.departAfter ?? query.time ?? "00:00");
  const limit = Number(query.limit ?? DEFAULT_JOURNEYS);
  const chosen = source.stationTimetable
    ? yield* source.stationTimetable.stationPairs({ ...ends, date: travelDate(query.date), departAfter })
    : null;
  const pairs: readonly (StationPair & Partial<ChosenPair>)[] = chosen ?? rankStationPairs(ends.from, ends.to);
  // The way back is a search of its own, so each pair is searched as a single. Its journeys carry return fares too.
  const ticketType = query.ticketType === "open_return" ? "open_return" : "single";
  const kind = ticketType === "single" ? "single" : "return";
  const replies: JourneysBody[] = [];
  for (const { from: origin, to: destination, ...how } of pairs) {
    replies.push(yield* searchPair(source, { ...query, ticketType, from: origin, to: destination }, how));
  }
  // A train that serves two stations of a city is shown for the principal one.
  const byPrincipal = replies.toSorted(
    (a, b) => ends.from.indexOf(a.from.crs) - ends.from.indexOf(b.from.crs) || ends.to.indexOf(a.to.crs) - ends.to.indexOf(b.to.crs),
  );
  const shown = mergeStationPairs(
    byPrincipal.map((reply) =>
      reply.journeys.map((journey) => ({
        reply,
        journey,
        departure: minutesOf(journey.departure),
        arrival: minutesOf(journey.arrival),
        changes: journey.changes,
        pence: cheapestPence(journey, kind),
        trains: journey.legs.flatMap(({ toc, trainUid }) => (toc === null ? [] : [trainUid])).join(),
      })),
    ),
    limit,
  );
  const used = shown.length > 0 ? replies.filter((reply) => shown.some((each) => each.reply === reply)) : replies;
  return {
    dataSource: leastSure(used.map(({ dataSource }) => dataSource)),
    timetable: used[0]?.timetable ?? { validFrom: query.date, validTo: query.date },
    journeys: shown.map(({ journey }) => journey),
    advisories: mergeAdvisories(used.flatMap(({ advisories = [] }) => advisories), from, to, shown.length > 0),
    used,
  };
});

/** Journeys between two cities, or a city and a station. Each names the real stations it runs between. */
const searchCities = heraFn("Journey.searchCities")(function* (source: JourneyDatasetSource, query: typeof JourneysQuery.Type) {
  const { from, to, returnDate, returnTime, ...rest } = query;
  if (returnDate !== undefined && returnDate < query.date) {
    return yield* new InvalidReturnDateError({ date: query.date, returnDate });
  }
  for (const crs of [...stationsOf(from), ...stationsOf(to)]) yield* requireGbStation(crs);
  const ticketType: TicketSearchType = query.ticketType ?? (returnDate !== undefined ? "return" : "single");
  const asked = {
    from: placeOf(from),
    to: placeOf(to),
    date: query.date,
    ticketType,
    passengers: {
      adults: Number(query.adults ?? 1),
      children: Number(query.children ?? 0),
      railcards: resolveRailcardSelection(query.railcard, query.railcards),
    },
  };
  if (shareAStation(from, to)) {
    return {
      ...asked,
      dataSource: "national-network-model" as const satisfies DataSourceProvenance,
      timetable: { validFrom: query.date, validTo: query.date },
      journeys: [],
      fares: [],
    };
  }

  const { advisories: outwardAdvisories, used, ...outward } = yield* searchCitiesOneWay(source, { ...rest, from, to, ticketType });
  let inward: Effect.Success<ReturnType<typeof searchCitiesOneWay>> | undefined;
  if (ticketType === "return" || returnDate !== undefined) {
    const first = outward.journeys[0];
    const arrival = first ? minutesOf(first.arrival) : parseClockMinutes(query.departAfter ?? query.time ?? "00:00");
    const { departAfter: _departAfter, ...wayBack } = rest;
    inward = yield* searchCitiesOneWay(source, {
      ...wayBack,
      from: to,
      to: from,
      date: returnDate ?? query.date,
      time: returnTime ?? clock(Math.min(1380, arrival + 60)),
      ticketType,
    });
  }
  const fares: FaresBody["fares"][number][] = [];
  for (const reply of used) {
    const { railcard, railcards } = query;
    const sold =
      ticketType === "return"
        ? yield* findPairFares(source, {
            from: reply.from.crs,
            to: reply.to.crs,
            date: query.date,
            ticketType,
            ...(reply.journeys[0] ? { departAt: reply.journeys[0].departure.time } : {}),
            ...(railcard ? { railcard } : {}),
            ...(railcards ? { railcards } : {}),
          })
        : reply;
    fares.push(...sold.fares.map((fare) => ({ ...fare, from: reply.from, to: reply.to })));
  }
  const advisories = [
    ...outwardAdvisories,
    ...(inward?.advisories ?? []).map((advisory) => ({ ...advisory, direction: "return" as const })),
  ];
  return {
    ...asked,
    ...outward,
    fares,
    ...(inward ? { returnJourneys: inward.journeys } : {}),
    ...(inward && inward.dataSource !== outward.dataSource ? { returnDataSource: inward.dataSource } : {}),
    ...(advisories.length > 0 ? { advisories } : {}),
  };
});

/** Builds the public read-only journey routes bound to a zero-key seed or live snapshot source. */
export function makeJourneyRoutes(getSource: () => JourneyDatasetSource) {
  const stations = publicRoute({
    name: "Journey.stations",
    method: "GET",
    path: "/v1/stations",
    service,
    strictQuery: true,
    query: StationsQuery,
    handler: ({ query }) =>
      heraFn("Journey.searchStations")(function* () {
        const source = getSource();
        const limit = Number(query.limit ?? DEFAULT_STATIONS);
        const q = (query.q ?? "").trim();

        // Live RDM snapshot bindings always win (and fail closed 503 if broken/corrupt).
        if (source.kind !== "seed") {
          const dataset = yield* source.stationsDataset();
          const list =
            q.length > 0
              ? [
                  ...searchStationGroups(q).filter(({ memberCrs }) => memberCrs.every((crs) => dataset.stations.has(crs))),
                  ...searchStations(dataset, q, limit),
                ].slice(0, limit)
              : [...dataset.stations.values()]
                  .toSorted((a, b) => a.name.localeCompare(b.name))
                  .slice(0, limit);
          return {
            dataSource: "rdm-live-snapshot" as const satisfies DataSourceProvenance,
            stations: list,
          };
        }

        return {
          dataSource: "national-network-model" as const satisfies DataSourceProvenance,
          totalStations: GB_STATION_COUNT,
          stations: searchGbStations(q, limit),
        };
      })().pipe(Effect.map((reply): typeof StationsReply.Type => reply)),
  });

  const fares = publicRoute({
    name: "Journey.fares",
    method: "GET",
    path: "/v1/fares",
    service,
    strictQuery: true,
    query: FaresQuery,
    handler: ({ query }) =>
      isCitySearch(query)
        ? Effect.map(findCityFares(getSource(), query), (reply): typeof FaresReply.Type => reply)
        : Effect.map(findPairFares(getSource(), query), (reply): typeof FaresReply.Type => reply),
  });

  const search = publicRoute({
    name: "Journey.search",
    method: "GET",
    path: "/v1/journeys/search",
    service,
    strictQuery: true,
    query: JourneysQuery,
    handler: ({ query }) =>
      isCitySearch(query)
        ? Effect.map(searchCities(getSource(), query), (reply): typeof JourneysReply.Type => reply)
        : Effect.map(searchPair(getSource(), query), (reply): typeof JourneysReply.Type => reply),
  });

  const health = publicRoute({
    name: "Journey.health",
    method: "GET",
    path: "/healthz",
    service,
    handler: () =>
      Effect.map(getSource().snapshotMeta(), (snapshot) => ({
        ok: true,
        service,
        snapshot,
        stationsIndexed: GB_STATION_COUNT,
      })),
  });

  return {
    healthRoute: health,
    stationsRoute: stations,
    faresRoute: fares,
    journeySearchRoute: search,
    routes: [health, stations, fares, search] as const,
  };
}

const defaultRoutes = makeJourneyRoutes(() => seedJourneySource);
export const healthRoute = defaultRoutes.healthRoute;
export const stationsRoute = defaultRoutes.stationsRoute;
export const faresRoute = defaultRoutes.faresRoute;
export const journeySearchRoute = defaultRoutes.journeySearchRoute;
export const journeyRoutes = [...defaultRoutes.routes];
