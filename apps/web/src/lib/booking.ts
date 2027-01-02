/** Buys the chosen trains and claims Delay Repay, both through the gateway to the ticketing system. */
import type { MandateOfflineProof } from "@sibylline-labs/mandate";
import { type CouponType, expandPassengerFares, pence, type Rsps3030ItineraryLeg } from "@open-gbr/rail-core";
import { postApi } from "./api.ts";
import { addDays, type PlannableSearch } from "./journey-search.ts";
import { isReplacementBus, isRide, journeyEnds, type Selection, type Train } from "./journeys.ts";
import { claimScope, issueScope, signMandate, type SignerKind } from "./mandate-signer.ts";
import { operatorName, RAIL_REPLACEMENT } from "./operators.ts";
import { orderTokens, sendOrder } from "./orders.ts";
import { hasOfflineTicket, type StoredTrip, type WalletTicket } from "./pwa-wallet.ts";
import { stationName } from "./stations.ts";

export interface SeatPreferences {
  readonly quiet: boolean;
  readonly table: boolean;
  readonly window: boolean;
  readonly power: boolean;
}

export interface CheckoutRequest {
  readonly search: PlannableSearch;
  readonly outward: Selection;
  readonly inward: Selection | null;
  readonly passengerName: string;
  readonly seats: SeatPreferences;
  readonly signer: SignerKind;
}

interface IssuedTicket {
  readonly fareDisplay: string;
  readonly eticket: { readonly utn: string; readonly barcode233: string; readonly watermarkBanner: string };
  readonly returnEticket?: { readonly barcode233: string };
}

/** One ride leg (train or rail-replacement bus) formatted as a ticket itinerary entry. */
export const rideLeg = (leg: {
  readonly fromCrs: string;
  readonly toCrs: string;
  readonly toc: string;
  readonly departs: string;
  readonly arrives: string;
  readonly replacementBus?: boolean;
}): Rsps3030ItineraryLeg => ({
  departureTime: leg.departs,
  tocName: leg.replacementBus ? `${operatorName(leg.toc)}${RAIL_REPLACEMENT}` : operatorName(leg.toc),
  fromName: stationName(leg.fromCrs, "en-GB"),
  toName: stationName(leg.toCrs, "en-GB"),
  fromCrs: leg.fromCrs,
  toCrs: leg.toCrs,
  arrivalTime: leg.arrives,
});

/** The trains (and rail-replacement buses) of a journey as a ticket lists them, without the walks or Tube transfers between. */
export const toLegs = ({ legs }: Train): NonNullable<StoredTrip["legs"]> =>
  legs
    .filter(isRide)
    .map((leg) =>
      rideLeg({
        fromCrs: leg.from.crs,
        toCrs: leg.to.crs,
        toc: leg.toc,
        departs: leg.departure.time,
        arrives: leg.arrival.time,
        replacementBus: isReplacementBus(leg),
      }),
    );

export function toTrip(request: Omit<CheckoutRequest, "outward" | "inward">, chosen: Selection, direction: "outward" | "return"): StoredTrip {
  const { search } = request;
  const outward = direction === "outward";
  const { train, fare } = chosen;
  const ends = journeyEnds(train);
  const from = ends?.from.crs ?? (outward ? search.from : search.to);
  const to = ends?.to.crs ?? (outward ? search.to : search.from);
  const day = outward ? search.date : (search.returnDate ?? search.date);
  return {
    from,
    to,
    date: addDays(day, train.departure.dayOffset),
    departure: train.departure.time,
    arrival: train.arrival.time,
    farePence: fare.totalPence,
    ticketCode: fare.ticketCode,
    ticketName: fare.description,
    travelClass: fare.travelClass,
    couponType: search.type === "open_return" ? "return" : "single",
    ...(fare.restrictionCode ? { restrictionCode: fare.restrictionCode } : {}),
    ...(fare.routeDescription ? { routeDescription: fare.routeDescription } : {}),
    legs: toLegs(train),
    adults: search.adults,
    children: search.children,
    ...(search.railcard && search.railcard !== "none" ? { railcard: search.railcard } : {}),
    passengerName: request.passengerName,
    seats: request.seats,
    signer: request.signer,
  };
}

/**
 * Expands a party selection into one `StoredTrip` per passenger (`adult` or `child`), each carrying its own exact
 * integer-pence fare and applicable Railcard so every passenger receives their own RSPS3030 barcode (Section 3.8).
 */
export function toPassengerTrips(
  request: Omit<CheckoutRequest, "outward" | "inward">,
  chosen: Selection,
  direction: "outward" | "return",
): readonly StoredTrip[] {
  const base = toTrip(request, chosen, direction);
  const { fare } = chosen;
  if (
    fare.adultUnitPence === undefined ||
    fare.fullAdultUnitPence === undefined ||
    fare.childUnitPence === undefined ||
    fare.coveredAdults === undefined ||
    fare.childRailcardApplied === undefined
  ) {
    return [base];
  }
  const { railcard: _baseRailcard, ...withoutRailcard } = base;
  const passengers = expandPassengerFares({
    adults: base.adults,
    children: base.children,
    railcard: base.railcard ?? null,
    adultUnitPence: fare.adultUnitPence,
    fullAdultUnitPence: fare.fullAdultUnitPence,
    childUnitPence: fare.childUnitPence,
    coveredAdults: fare.coveredAdults,
    childRailcardApplied: fare.childRailcardApplied,
  });
  return passengers.map((passenger, index): StoredTrip => ({
    ...withoutRailcard,
    farePence: passenger.farePence,
    adults: passenger.passengerType === "adult" ? 1 : 0,
    children: passenger.passengerType === "child" ? 1 : 0,
    ...(passengers.length > 1 ? { passengerIndex: index } : {}),
    ...(passenger.railcard === null ? {} : { railcard: passenger.railcard }),
  }));
}

/** What buys a trip. The gateway prices the fare again for this train and everyone named here, and sells at no other price. */
export const issueRequest = (trip: StoredTrip, mandate: MandateOfflineProof) => ({
  from: trip.from,
  to: trip.to,
  date: trip.date,
  departAfter: trip.departure,
  farePence: trip.farePence,
  ticketCode: trip.ticketCode,
  travelClass: trip.travelClass,
  couponType: trip.couponType satisfies CouponType,
  adults: trip.adults,
  children: trip.children,
  ...(trip.passengerIndex === undefined ? {} : { passengerIndex: trip.passengerIndex }),
  ...(trip.railcard ? { railcard: trip.railcard } : {}),
  mandate,
});

async function issueTicket(trip: StoredTrip, mandate: MandateOfflineProof, basketId?: string): Promise<WalletTicket> {
  const { data } = await postApi<IssuedTicket>("/api/tickets/issue", issueRequest(trip, mandate));
  return {
    utn: data.eticket.utn,
    corridorLabel: `${trip.from} -> ${trip.to}`,
    fareDisplay: data.fareDisplay,
    watermark: data.eticket.watermarkBanner,
    payloadHex: data.eticket.barcode233,
    ...(data.returnEticket === undefined ? {} : { returnPayloadHex: data.returnEticket.barcode233 }),
    savedAtIso: new Date().toISOString(),
    ...(basketId === undefined ? {} : { basketId }),
    trip,
  };
}

/** Writes the order down before it is sent, and keeps it written down until `keep` has left the ticket on the device. */
const placeTicket = async (
  trip: StoredTrip,
  mandate: MandateOfflineProof,
  keep: (ticket: WalletTicket) => Promise<void>,
  notBought?: StoredTrip,
  basketId?: string,
): Promise<WalletTicket> =>
  sendOrder(
    { ...(await orderTokens(mandate, trip)), trip, ...(notBought ? { notBought } : {}) },
    async () => {
      const ticket = await issueTicket(trip, mandate, basketId);
      await keep(ticket);
      return ticket;
    },
    ({ utn }) => hasOfflineTicket(utn),
  );

/** Signs for one trip at its own fare. What comes back sends that one proof, as often as it is called: one proof sells one ticket. */
export async function signForTrip(
  trip: StoredTrip,
  stillHere: () => boolean,
): Promise<(keep: (ticket: WalletTicket) => Promise<void>) => Promise<WalletTicket>> {
  const mandate = await signMandate(trip.signer, issueScope([`${trip.from}-${trip.to}`], trip.farePence), 1, undefined, stillHere);
  return (keep) => placeTicket(trip, mandate, keep);
}

/** One signature covers every passenger and direction in the basket. The first that is refused, or has no clear answer, stops the rest. */
export async function buyTickets(
  request: CheckoutRequest,
  onIssued: (ticket: WalletTicket) => Promise<void>,
  stillHere: () => boolean,
): Promise<void> {
  const trips = [
    ...toPassengerTrips(request, request.outward, "outward"),
    ...(request.inward ? toPassengerTrips(request, request.inward, "return") : []),
  ];
  const cap = pence(Math.max(...trips.map((trip) => trip.farePence)));
  const scope = issueScope(trips.map(({ from, to }) => `${from}-${to}`), cap);
  const mandate = await signMandate(request.signer, scope, trips.length, undefined, stillHere);
  const basketId = trips.length > 1 ? crypto.randomUUID() : undefined;

  for (const [at, trip] of trips.entries()) await placeTicket(trip, mandate, onIssued, trips[at + 1], basketId);
}

export interface ClaimReceipt {
  readonly eligible: boolean;
  readonly duplicate: boolean;
  readonly refundDisplay: string;
  readonly cumulativePaidDisplay: string;
}

/**
 * The sold route and actual boarding/alighting stations for one leg of a ticket.
 * On an outward leg whose trains were diverted to a linked terminal, `trip.legs` names the
 * stations the trains actually used while `trip.from` and `trip.to` remain the sold route.
 */
export function claimRoute(
  trip: Pick<StoredTrip, "from" | "to" | "legs">,
  leg: "outward" | "return",
): {
  readonly from: string;
  readonly to: string;
  readonly boardAt?: string;
  readonly alightAt?: string;
} {
  const [from, to] = leg === "outward" ? [trip.from, trip.to] : [trip.to, trip.from];
  if (leg !== "outward" || !trip.legs || trip.legs.length === 0) return { from, to };
  const first = trip.legs[0]?.fromCrs;
  const last = trip.legs.at(-1)?.toCrs;
  const boardAt = first && first !== from ? first : undefined;
  const alightAt = last && last !== to ? last : undefined;
  return {
    from,
    to,
    ...(boardAt === undefined ? {} : { boardAt }),
    ...(alightAt === undefined ? {} : { alightAt }),
  };
}

/** Signs a claim on one ticket, for up to its fare. What comes back sends that one proof. */
export async function signForClaim(
  ticket: WalletTicket & { readonly trip: StoredTrip },
  leg: "outward" | "return",
  serviceId: string,
  signer: SignerKind,
  stillHere: () => boolean,
  boardRoute?: { readonly from: string; readonly to: string },
): Promise<() => Promise<ClaimReceipt>> {
  const { trip, utn, payloadHex, returnPayloadHex } = ticket;
  const barcode233 = leg === "return" && returnPayloadHex !== undefined ? returnPayloadHex : payloadHex;
  const route = claimRoute(trip, leg);
  const { from, to } = route;
  const boardAt = boardRoute ? (boardRoute.from !== from ? boardRoute.from : undefined) : route.boardAt;
  const alightAt = boardRoute ? (boardRoute.to !== to ? boardRoute.to : undefined) : route.alightAt;
  const mandate = await signMandate(signer, claimScope(utn, trip.farePence), 1, undefined, stillHere);
  return async () =>
    (
      await postApi<ClaimReceipt>("/api/tickets/delay-repay", {
        barcode233,
        from,
        to,
        ...(boardAt === undefined ? {} : { boardAt }),
        ...(alightAt === undefined ? {} : { alightAt }),
        leg,
        serviceId,
        mandate,
      })
    ).data;
}

export const claimDelayRepay = async (...claim: Parameters<typeof signForClaim>): Promise<ClaimReceipt> =>
  (await signForClaim(...claim))();
