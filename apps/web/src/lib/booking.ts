/** Buys the chosen trains and claims Delay Repay, both through the gateway to the ticketing system. */
import { type CouponType, pence } from "@open-gbr/rail-core";
import { postApi } from "./api.ts";
import { addDays, type PlannableSearch } from "./journey-search.ts";
import { isReplacementBus, isRide, journeyEnds, type Selection, type Train } from "./journeys.ts";
import { claimScope, issueScope, signMandate, type SignerKind } from "./mandate-signer.ts";
import { operatorName } from "./operators.ts";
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
}

/** The trains (and rail-replacement buses) of a journey as a ticket lists them, without the walks or Tube transfers between. */
export const toLegs = ({ legs }: Train): NonNullable<StoredTrip["legs"]> =>
  legs
    .filter(isRide)
    .map((leg) => ({
      departureTime: leg.departure.time,
      tocName: isReplacementBus(leg) ? `${operatorName(leg.toc)} (rail replacement bus)` : operatorName(leg.toc),
      fromName: stationName(leg.from.crs, "en-GB"),
      toName: stationName(leg.to.crs, "en-GB"),
      fromCrs: leg.from.crs,
      toCrs: leg.to.crs,
      arrivalTime: leg.arrival.time,
    }));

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
    legs: toLegs(train),
    adults: search.adults,
    children: search.children,
    ...(search.railcard && search.railcard !== "none" ? { railcard: search.railcard } : {}),
    passengerName: request.passengerName,
    seats: request.seats,
    signer: request.signer,
  };
}

/** One signature covers every ticket in the basket. The first that is refused, or has no clear answer, stops the rest. */
export async function buyTickets(
  request: CheckoutRequest,
  onIssued: (ticket: WalletTicket) => Promise<void>,
): Promise<void> {
  const trips = [
    toTrip(request, request.outward, "outward"),
    ...(request.inward ? [toTrip(request, request.inward, "return")] : []),
  ];
  const cap = pence(Math.max(...trips.map((trip) => trip.farePence)));
  const scope = issueScope(trips.map(({ from, to }) => `${from}-${to}`), cap);
  const mandate = await signMandate(request.signer, scope, trips.length);

  for (const [at, trip] of trips.entries()) {
    const notBought = trips[at + 1];
    await sendOrder({ ...(await orderTokens(mandate, trip)), trip, ...(notBought ? { notBought } : {}) }, async () => {
      const { data } = await postApi<IssuedTicket>("/api/tickets/issue", {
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
        ...(trip.railcard ? { railcard: trip.railcard } : {}),
        mandate,
      });
      await onIssued({
        utn: data.eticket.utn,
        corridorLabel: `${trip.from} -> ${trip.to}`,
        fareDisplay: data.fareDisplay,
        watermark: data.eticket.watermarkBanner,
        payloadHex: data.eticket.barcode233,
        savedAtIso: new Date().toISOString(),
        trip,
      });
      return data.eticket.utn;
    }, hasOfflineTicket);
  }
}

export interface ClaimReceipt {
  readonly eligible: boolean;
  readonly duplicate: boolean;
  readonly refundDisplay: string;
  readonly cumulativePaidDisplay: string;
}

export async function claimDelayRepay(
  ticket: WalletTicket & { readonly trip: StoredTrip },
  leg: "outward" | "return",
  serviceId: string,
  signer: SignerKind = ticket.trip.signer,
): Promise<ClaimReceipt> {
  const { trip, utn, payloadHex } = ticket;
  const [from, to] = leg === "outward" ? [trip.from, trip.to] : [trip.to, trip.from];
  const mandate = await signMandate(signer, claimScope(utn, trip.farePence), 1);
  const { data } = await postApi<ClaimReceipt>("/api/tickets/delay-repay", {
    barcode233: payloadHex,
    from,
    to,
    leg,
    serviceId,
    mandate,
  });
  return data;
}
