/** Prices every published fare for one train and one travelling party. Integer pence throughout. */
import * as Effect from "effect/Effect";
import { fn as heraFn } from "@sibylline-labs/hera/core";
import type { FareQuote } from "./dataset.ts";
import type { IsoDate } from "./feeds/fixed-width.ts";
import { formatGbp, mintPence, type Pence } from "./money.ts";
import { computeGroupPricing, type PassengerSelection, type RailcardEffect } from "./network/fares.ts";
import { evaluateRailcardDiscount } from "./railcards.ts";
import { DEFAULT_UK_BANK_HOLIDAYS } from "./restrictions.ts";

export const TICKET_BANDS = ["advance", "offPeak", "anytime"] as const;
export type TicketBand = (typeof TICKET_BANDS)[number];

/** One fare a passenger could buy for a given train. */
export interface TicketOption extends RailcardEffect {
  /** Stable within a search: the ticket and route codes. */
  readonly id: string;
  readonly ticketCode: string;
  readonly description: string;
  readonly band: TicketBand;
  readonly travelClass: "standard" | "first";
  readonly kind: "single" | "return";
  readonly restrictionCode: string | null;
  /** False when the restriction code bars this departure. It must not be sold for this train. */
  readonly validForDeparture: boolean;
  /** One adult, after any Railcard. */
  readonly amountPence: Pence;
  /** One adult at full undiscounted fare. */
  readonly originalPence: Pence;
  /** One child, after any applicable Railcard or statutory 50% discount. */
  readonly childUnitPence: Pence;
  /** How many adults in the party receive the Railcard discount (`0..adults`). */
  readonly coveredAdults: number;
  /** True when a presented Railcard (`FAM`/`NEW`) reduced the child fare below 50%. */
  readonly childRailcardApplied: boolean;
  /** Fares-feed route wording (e.g. `ANY PERMITTED`, `VIA YORK`). */
  readonly routeDescription: string;
  /** Everyone travelling. */
  readonly partyTotalPence: Pence;
  readonly partyTotalDisplay: string;
}

export function ticketBand({ code, description }: Pick<FareQuote["ticket"], "code" | "description">): TicketBand {
  if (/ADVANCE/i.test(description) || code === "ADV" || code === "FAP") return "advance";
  return /OFF-?\s?PEAK/i.test(description) ? "offPeak" : "anytime";
}

/** Singles and returns, cheapest first. `allows` decides whether a restriction code lets this train be used. */
export const priceTicketOptions = heraFn("RailCore.priceTicketOptions")(function* <E>(input: {
  readonly fares: readonly FareQuote[];
  readonly date: IsoDate;
  readonly departureMinutes: number;
  readonly passengers: PassengerSelection;
  readonly originCrs: string;
  readonly inNetworkArea: boolean;
  readonly feedData?: NonNullable<Parameters<typeof evaluateRailcardDiscount>[0]["feedData"]>;
  readonly allows: (restrictionCode: string | null) => Effect.Effect<boolean, E>;
}) {
  const { date, departureMinutes, passengers, inNetworkArea } = input;
  const railcard = passengers.railcards[0];
  const options: TicketOption[] = [];

  for (const fare of input.fares) {
    const { code, description, travelClass, kind } = fare.ticket;
    if (kind === "season" || travelClass === "undefined") continue;
    const band = ticketBand(fare.ticket);
    const original = yield* mintPence(fare.pence);
    const discount = railcard
      ? yield* evaluateRailcardDiscount({
          railcard,
          farePence: original,
          date,
          departureMinutes,
          ticketCode: code,
          travelClass,
          routeCode: fare.route.code,
          isAdvance: band === "advance",
          originCrs: input.originCrs,
          inNetworkArea,
          whollyInLondonSouthEast: inNetworkArea,
          bankHolidays: DEFAULT_UK_BANK_HOLIDAYS,
          ...(input.feedData ? { feedData: input.feedData } : {}),
        })
      : null;
    const amountPence = discount?.discountedPence ?? original;
    const party = yield* computeGroupPricing({
      passengers,
      railcardResults: [discount],
      splitUnitPence: amountPence,
      throughUnitPence: amountPence,
      splitUndiscountedUnitPence: original,
      throughUndiscountedUnitPence: original,
      date,
      departureMinutes,
      ticketCode: code,
      travelClass,
      inNetworkArea,
      whollyInLondonSouthEast: inNetworkArea,
      bankHolidays: DEFAULT_UK_BANK_HOLIDAYS,
    });
    const restrictionCode = fare.restriction?.code ?? null;
    options.push({
      id: `${code}-${fare.route.code}`,
      ticketCode: code,
      description,
      band,
      travelClass,
      kind,
      restrictionCode,
      validForDeparture: yield* input.allows(restrictionCode),
      amountPence,
      originalPence: original,
      childUnitPence: party.childUnitPence,
      coveredAdults: party.coveredAdults,
      childRailcardApplied: party.childRailcardApplied,
      routeDescription: fare.route.description,
      partyTotalPence: party.totalPence,
      partyTotalDisplay: formatGbp(party.totalPence),
      undiscountedPartyTotalPence: party.undiscountedPartyTotalPence,
      railcardApplied: party.railcardApplied,
      railcardExclusion: party.railcardExclusion,
    });
  }
  return options.toSorted((a, b) => a.partyTotalPence - b.partyTotalPence);
});
