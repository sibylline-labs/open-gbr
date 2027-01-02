/** Hands a ticket back or swaps it for another, through the gateway. The gateway sets every amount. */
import type { Pence } from "@open-gbr/rail-core";
import { ApiError, postApi } from "./api.ts";
import { toLegs } from "./booking.ts";
import { addDays } from "./journey-search.ts";
import type { Selection } from "./journeys.ts";
import { changeScope, refundScope, signMandate, type SignerKind } from "./mandate-signer.ts";
import { changeTokens, sendOrder } from "./orders.ts";
import { hasOfflineTicket, type StoredTrip, type WalletTicket } from "./pwa-wallet.ts";

type BoughtTicket = WalletTicket & { readonly trip: StoredTrip };

interface Quote {
  readonly circumstance: "passenger_choice" | "disruption" | "abandoned_journey";
  readonly adminFeePence: Pence;
  /** What the Mandate has to cover. */
  readonly maxPence: Pence;
}

export interface RefundQuote extends Quote {
  readonly farePence: Pence;
  readonly alreadyPaidPence: Pence;
  readonly usedOutwardPence: Pence;
  readonly netPence: Pence;
}

export interface ChangeQuote extends Quote {
  readonly oldFarePence: Pence;
  readonly newFarePence: Pence;
  readonly fareDifferencePence: Pence;
  readonly totalDuePence: Pence;
}

export interface RefundAsk {
  /** The way out of a return was travelled, so only the way back is handed in. */
  readonly outwardUsed?: true;
  /** The passenger's own train, when it was cancelled or late. */
  readonly serviceId?: string;
}

export interface ChangeAsk {
  /** The day searched. A search late in the evening also lists trains that leave after midnight. */
  readonly date: string;
  readonly selection: Selection;
  readonly serviceId: string | undefined;
}

const RETRIES_MS = [500, 1_500] as const;

/**
 * Sends a signed request again when its reply was lost. The gateway answers one Mandate with one receipt, and for a change
 * that receipt holds the passenger's only copy of the new ticket. A `conflict` may be the first request still at work.
 */
async function postSigned<T>(path: string, body: unknown): Promise<T> {
  for (const wait of RETRIES_MS) {
    try {
      return (await postApi<T>(path, body)).data;
    } catch (reason) {
      if (reason instanceof ApiError && reason.status < 500 && reason.code !== "conflict") throw reason;
      await new Promise((resume) => setTimeout(resume, wait));
    }
  }
  return (await postApi<T>(path, body)).data;
}

export const quoteRefund = async ({ payloadHex }: BoughtTicket, ask: RefundAsk): Promise<RefundQuote> =>
  (await postApi<RefundQuote>("/api/tickets/refund/quote", { barcode233: payloadHex, ...ask })).data;

export async function refundTicket(
  { utn, payloadHex }: BoughtTicket,
  ask: RefundAsk,
  { maxPence }: RefundQuote,
  signer: SignerKind,
  stillHere: () => boolean,
): Promise<{ readonly netRefundPence: Pence }> {
  const mandate = await signMandate(signer, refundScope(utn, maxPence), 1, undefined, stillHere);
  return postSigned("/api/tickets/refund", { barcode233: payloadHex, ...ask, mandate });
}

const departureDay = ({ date, selection: { train } }: ChangeAsk): string => addDays(date, train.departure.dayOffset);

const changeBody = ({ payloadHex }: BoughtTicket, ask: ChangeAsk) => {
  const { selection: { train, fare }, serviceId } = ask;
  return {
    barcode233: payloadHex,
    date: departureDay(ask),
    departs: train.departure.time,
    ticketCode: fare.ticketCode,
    travelClass: fare.travelClass,
    ...(serviceId === undefined ? {} : { serviceId }),
  };
};

export const quoteChange = async (ticket: BoughtTicket, ask: ChangeAsk): Promise<ChangeQuote> =>
  (await postApi<ChangeQuote>("/api/tickets/change/quote", changeBody(ticket, ask))).data;

interface ChangeReceipt {
  readonly ticket: {
    readonly utn: string;
    readonly barcode233: string;
    readonly watermarkBanner: string;
    readonly farePence: Pence;
    readonly fareDisplay: string;
  };
}

/**
 * Swaps the ticket, and hands `keep` the new one as the wallet keeps it. The change is written down first: the ledger
 * may finish it after the reply is lost, and the new ticket is then collected on the tickets page.
 */
export async function changeTicket(
  ticket: BoughtTicket,
  ask: ChangeAsk,
  { maxPence, newFarePence }: ChangeQuote,
  signer: SignerKind,
  keep: (next: WalletTicket) => Promise<void>,
  stillHere: () => boolean,
): Promise<void> {
  const { utn, trip, corridorLabel } = ticket;
  const { train, fare } = ask.selection;
  const mandate = await signMandate(signer, changeScope(utn, `${trip.from}-${trip.to}`, maxPence), 1, undefined, stillHere);
  const { restrictionCode: _old, ...kept } = trip;
  const changed = (farePence: Pence): StoredTrip => ({
    ...kept,
    date: departureDay(ask),
    departure: train.departure.time,
    arrival: train.arrival.time,
    farePence,
    ticketCode: fare.ticketCode,
    ticketName: fare.description,
    travelClass: fare.travelClass,
    ...(fare.restrictionCode === undefined ? {} : { restrictionCode: fare.restrictionCode }),
    legs: toLegs(train),
    signer,
  });
  const order = { ...(await changeTokens(mandate)), trip: changed(newFarePence), replaces: utn };
  await sendOrder(order, async () => {
    const receipt = await postSigned<ChangeReceipt>("/api/tickets/change", { ...changeBody(ticket, ask), mandate });
    await keep({
      utn: receipt.ticket.utn,
      corridorLabel,
      fareDisplay: receipt.ticket.fareDisplay,
      watermark: receipt.ticket.watermarkBanner,
      payloadHex: receipt.ticket.barcode233,
      savedAtIso: new Date().toISOString(),
      trip: changed(receipt.ticket.farePence),
    });
    return receipt.ticket.utn;
  }, hasOfflineTicket);
}
