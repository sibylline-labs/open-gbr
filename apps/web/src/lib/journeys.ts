/** Mirrors `GET /v1/journeys/search`, and turns its fares into the choices a passenger sees. */
import { useQuery } from "@tanstack/react-query";
import {
  type DataSourceProvenance,
  type GroupPricing,
  type Pence,
  type RailcardDiscountReason,
  type TicketBand,
  type TicketOption,
  isStationGroupId,
  pence,
} from "@open-gbr/rail-core";
import { callApi } from "./api.ts";
import { toApiQuery, type PlannableSearch, type TripType } from "./journey-search.ts";

export interface StationRef {
  readonly crs: string;
  readonly name: string;
}

export interface Moment {
  readonly time: string;
  readonly dayOffset: number;
}

export interface TrainCall extends StationRef {
  readonly arrival: Moment | null;
  readonly departure: Moment | null;
  readonly platform: string | null;
}

export interface TrainLeg {
  readonly trainUid: string;
  /** The operator, or `null` for a way between stations that no operator sells: the Underground, a walk, a tram. */
  readonly toc: string | null;
  /** Present for a walk, the Underground, or a bus that stands in for a train. */
  readonly mode?: string;
  readonly from: StationRef;
  readonly to: StationRef;
  readonly departure: Moment;
  readonly arrival: Moment;
  readonly calls: readonly TrainCall[];
}

export interface SplitLeg {
  readonly from: StationRef;
  readonly to: StationRef;
  readonly amountPence: Pence;
  readonly display: string;
  readonly ticket: { readonly code: string; readonly description: string };
}

export interface Train {
  readonly departure: Moment;
  readonly arrival: Moment;
  readonly durationMinutes: number;
  readonly changes: number;
  readonly legs: readonly TrainLeg[];
  readonly splitTicket: {
    readonly throughPence: Pence | null;
    readonly splitPence: Pence | null;
    readonly savingsPence: Pence;
    readonly isSplit: boolean;
    readonly legs: readonly SplitLeg[];
  };
  readonly groupPricing?: GroupPricing;
  readonly ticketOptions?: readonly TicketOption[];
}

/** A leg someone rides on a rail ticket: a train, or the bus in its place. */
export type RideLeg = TrainLeg & { readonly toc: string };
export const isRide = (leg: TrainLeg): leg is RideLeg => leg.toc !== null;
export const isReplacementBus = ({ mode, toc }: TrainLeg): boolean => mode === "BUS" && toc !== null;

/**
 * The stations at the two ends of a journey, and the way between each and the train when the train uses another
 * station. A ticket is sold between `from` and `to`, whatever was typed into the search.
 */
export function journeyEnds({ legs }: Pick<Train, "legs">) {
  const first = legs[0];
  const last = legs.at(-1);
  const rides = legs.filter(isRide);
  const boards = rides[0];
  const alights = rides.at(-1);
  if (!first || !last || !boards || !alights) return null;
  return {
    from: first.from,
    to: last.to,
    boards,
    alights,
    ...(first === boards ? {} : { linkBefore: first }),
    ...(last === alights ? {} : { linkAfter: last }),
  };
}

/** Something about the stations or times found that a passenger should be told. */
export interface ServiceAdvisory {
  readonly code: "diverted" | "alternative_station" | "no_later_trains";
  readonly direction: "outward" | "return";
  readonly end: "origin" | "destination";
  readonly asked: StationRef;
  readonly used: readonly StationRef[];
  readonly lastDeparture?: Moment;
}

export interface JourneyResults {
  readonly dataSource?: DataSourceProvenance;
  /** Present when the trains back come from a different source from the trains out. */
  readonly returnDataSource?: DataSourceProvenance;
  readonly from: StationRef;
  readonly to: StationRef;
  readonly date: string;
  readonly journeys: readonly Train[];
  readonly returnJourneys?: readonly Train[];
  readonly advisories?: readonly ServiceAdvisory[];
}

export const SPLIT_FARE = "split";

/** One fare that can be bought for one train, priced for everyone travelling. */
export interface FareChoice {
  readonly id: string;
  readonly band: TicketBand | "split";
  readonly travelClass: "standard" | "first";
  readonly totalPence: Pence;
  /** The same party with no Railcard. */
  readonly undiscountedPence: Pence;
  /** Why the chosen Railcard takes nothing off this fare, else `null`. */
  readonly railcardExclusion: RailcardDiscountReason | null;
  readonly savingPence: Pence;
  readonly ticketCode: string;
  readonly description: string;
  readonly restrictionCode?: string;
  readonly routeDescription?: string;
  readonly adultUnitPence?: Pence;
  readonly fullAdultUnitPence?: Pence;
  readonly childUnitPence?: Pence;
  readonly coveredAdults?: number;
  readonly childRailcardApplied?: boolean;
}

/** Cheapest first. An open return is sold as a return ticket; every other trip is made of singles. */
export function fareChoices(train: Train, trip: TripType): readonly FareChoice[] {
  const kind = trip === "open_return" ? "return" : "single";
  const cheapest = new Map<string, FareChoice>();
  for (const option of train.ticketOptions ?? []) {
    const cell = `${option.travelClass}:${option.band}`;
    if (option.kind !== kind || !option.validForDeparture || cheapest.has(cell)) continue;
    cheapest.set(cell, {
      id: option.id,
      band: option.band,
      travelClass: option.travelClass,
      totalPence: option.partyTotalPence,
      undiscountedPence: option.undiscountedPartyTotalPence,
      railcardExclusion: option.railcardExclusion,
      savingPence: pence(0),
      ticketCode: option.ticketCode,
      description: option.description,
      ...(option.restrictionCode ? { restrictionCode: option.restrictionCode } : {}),
      ...(option.routeDescription ? { routeDescription: option.routeDescription } : {}),
      adultUnitPence: option.amountPence,
      fullAdultUnitPence: option.originalPence,
      childUnitPence: option.childUnitPence,
      coveredAdults: option.coveredAdults,
      childRailcardApplied: option.childRailcardApplied,
    });
  }
  const { splitTicket, groupPricing } = train;
  if (kind === "single" && splitTicket.isSplit && groupPricing) {
    cheapest.set(SPLIT_FARE, {
      id: SPLIT_FARE,
      band: "split",
      travelClass: "standard",
      totalPence: groupPricing.totalPence,
      undiscountedPence: groupPricing.undiscountedPartyTotalPence,
      railcardExclusion: groupPricing.railcardExclusion,
      savingPence: groupPricing.savingsTotalPence,
      ticketCode: splitTicket.legs[0]?.ticket.code ?? "SOS",
      description: "Split tickets",
      adultUnitPence: groupPricing.adultUnitPence,
      fullAdultUnitPence: groupPricing.fullAdultUnitPence,
      childUnitPence: groupPricing.childUnitPence,
      coveredAdults: groupPricing.coveredAdults,
      childRailcardApplied: groupPricing.childRailcardApplied,
    });
  }
  return [...cheapest.values()].toSorted((a, b) => a.totalPence - b.totalPence);
}

/** True only when the split fare saves money and costs strictly less than every other valid fare on this train. */
export function splitIsBestDeal(choices: readonly FareChoice[]): boolean {
  const split = choices.find(({ id }) => id === SPLIT_FARE);
  if (!split || split.savingPence <= 0) return false;
  return choices.every((choice) => choice.id === SPLIT_FARE || split.totalPence < choice.totalPence);
}

/**
 * Why a class has no Advance fare on a train. Only the live quota system (RARS2) knows how many Advance
 * seats are left, so a train that sells singles in that class but returned no Advance may still have some.
 * An open return is never sold as an Advance.
 */
export function advanceNeedsQuota(train: Train, trip: TripType, travelClass: FareChoice["travelClass"]): boolean {
  if (trip === "open_return") return false;
  const singles = (train.ticketOptions ?? []).filter(
    (option) => option.kind === "single" && option.travelClass === travelClass,
  );
  return singles.length > 0 && singles.every(({ band }) => band !== "advance");
}

export interface Selection {
  readonly train: Train;
  readonly fare: FareChoice;
}

/** True when a search leaves it to the trains which stations to use. */
export const isCitySearch = ({ from, to }: Pick<PlannableSearch, "from" | "to">): boolean => isStationGroupId(from) || isStationGroupId(to);

/**
 * How the address names a train. Two terminals of one city can each have a train at the same minute, so after a search
 * for a city the stations are part of it.
 */
export function trainKey(train: Train, search: Pick<PlannableSearch, "from" | "to">): string {
  const ends = journeyEnds(train);
  const { time } = train.departure;
  return ends && isCitySearch(search) ? `${time}@${ends.from.crs}-${ends.to.crs}` : time;
}

/** What the address asks for, else the cheapest fare on the first train that has one. */
export function selectFare(
  trains: readonly Train[],
  search: Pick<PlannableSearch, "from" | "to" | "type">,
  key: string | undefined,
  fareId: string | undefined,
): Selection | null {
  const named = trains.find((train) => trainKey(train, search) === key);
  for (const train of named ? [named, ...trains] : trains) {
    const choices = fareChoices(train, search.type);
    const fare = choices.find(({ id }) => train === named && id === fareId) ?? choices[0];
    if (fare) return { train, fare };
  }
  return null;
}

export const useJourneys = (search: PlannableSearch | null) => {
  const query = search ? toApiQuery(search) : "";
  return useQuery({
    queryKey: ["journeys", query],
    enabled: search !== null,
    queryFn: ({ signal }) => callApi<JourneyResults>(`/api/journeys/search?${query}`, { signal }),
  });
};
