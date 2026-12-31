/** Mirrors `GET /v1/journeys/search`, and turns its fares into the choices a passenger sees. */
import { useQuery } from "@tanstack/react-query";
import {
  type DataSourceProvenance,
  type GroupPricing,
  type Pence,
  type RailcardDiscountReason,
  type TicketBand,
  type TicketOption,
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
  readonly toc: string;
  /** Present for a walk, a bus or the Underground. */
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

export interface JourneyResults {
  readonly dataSource?: DataSourceProvenance;
  /** Present when the trains back come from a different source from the trains out. */
  readonly returnDataSource?: DataSourceProvenance;
  readonly from: StationRef;
  readonly to: StationRef;
  readonly date: string;
  readonly journeys: readonly Train[];
  readonly returnJourneys?: readonly Train[];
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
    });
  }
  return [...cheapest.values()].toSorted((a, b) => a.totalPence - b.totalPence);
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

/** What the address asks for, else the cheapest fare on the first train that has one. */
export function selectFare(
  trains: readonly Train[],
  trip: TripType,
  time: string | undefined,
  fareId: string | undefined,
): Selection | null {
  const named = trains.find((train) => train.departure.time === time);
  for (const train of named ? [named, ...trains] : trains) {
    const choices = fareChoices(train, trip);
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
