/** Hands a ticket back or swaps it for another, through the gateway. The gateway sets every amount. */
import type { Pence } from "@open-gbr/rail-core";
import type { ChatChangeLeg } from "../../../chat/src/contract.ts";
import { ApiError, postApi } from "./api.ts";
import { claimRoute, rideLeg, toLegs } from "./booking.ts";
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
  /** Where the train actually departed, when diverted to a terminal linked to the ticket's origin. */
  readonly boardAt?: string;
  /** Where the train actually arrived, when diverted to a terminal linked to the ticket's destination. */
  readonly alightAt?: string;
}

function divertedBoard(trip: Pick<StoredTrip, "from" | "to" | "legs">, leg: "outward" | "return") {
  const { boardAt, alightAt } = claimRoute(trip, leg);
  return {
    ...(boardAt === undefined ? {} : { boardAt }),
    ...(alightAt === undefined ? {} : { alightAt }),
  };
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

export const quoteRefund = async ({ payloadHex, trip }: BoughtTicket, ask: RefundAsk): Promise<RefundQuote> =>
  (
    await postApi<RefundQuote>("/api/tickets/refund/quote", {
      barcode233: payloadHex,
      ...divertedBoard(trip, ask.outwardUsed ? "return" : "outward"),
      ...ask,
    })
  ).data;

export async function refundTicket(
  { utn, payloadHex, trip }: BoughtTicket,
  ask: RefundAsk,
  { maxPence }: RefundQuote,
  signer: SignerKind,
  stillHere: () => boolean,
): Promise<{ readonly netRefundPence: Pence }> {
  const send = await signForRefund(
    { utn, payloadHex },
    { ...divertedBoard(trip, ask.outwardUsed ? "return" : "outward"), ...ask },
    maxPence,
    signer,
    stillHere,
  );
  return send();
}

/** Signs a refund once for up to `maxPence`. What comes back sends that one proof, safe to retry if the reply is lost. */
export async function signForRefund(
  { utn, payloadHex }: Pick<BoughtTicket, "utn" | "payloadHex">,
  ask: RefundAsk,
  maxPence: Pence,
  signer: SignerKind,
  stillHere: () => boolean,
): Promise<() => Promise<{ readonly netRefundPence: Pence }>> {
  const mandate = await signMandate(signer, refundScope(utn, maxPence), 1, undefined, stillHere);
  return () => postSigned("/api/tickets/refund", { barcode233: payloadHex, ...ask, mandate });
}

export interface ChatChangeDetails {
  readonly date: string;
  readonly departs: string;
  readonly arrives: string;
  readonly ticketCode: string;
  readonly ticketName: string;
  readonly travelClass: "standard" | "first";
  readonly newFarePence: Pence;
  readonly serviceId: string | null;
  readonly boardAt?: string;
  readonly alightAt?: string;
  readonly restrictionCode?: string;
  readonly legs?: readonly ChatChangeLeg[];
}

interface ReplacementDetails {
  readonly date: string;
  readonly departs: string;
  readonly arrives: string;
  readonly ticketCode: string;
  readonly ticketName: string;
  readonly travelClass: "standard" | "first";
  readonly newFarePence: Pence;
  readonly serviceId: string | undefined;
  readonly boardAt?: string;
  readonly alightAt?: string;
  readonly restrictionCode?: string;
  readonly routeDescription?: string;
  readonly legs?: NonNullable<StoredTrip["legs"]>;
}

/** Shared ticket-change signer & Slide 11 sender used by both `/tickets` (`changeTicket`) and chat (`signForChatChange`). */
async function prepareChange(
  ticket: BoughtTicket,
  next: ReplacementDetails,
  maxPence: Pence,
  signer: SignerKind,
  stillHere: () => boolean,
): Promise<(keep: (created: WalletTicket) => Promise<void>) => Promise<WalletTicket>> {
  const { utn, trip, corridorLabel, payloadHex } = ticket;
  const mandate = await signMandate(signer, changeScope(utn, `${trip.from}-${trip.to}`, maxPence), 1, undefined, stillHere);
  const { restrictionCode: _old, routeDescription: _oldRoute, legs: _oldLegs, ...kept } = trip;
  const changed = (farePence: Pence): StoredTrip => ({
    ...kept,
    date: next.date,
    departure: next.departs,
    arrival: next.arrives,
    farePence,
    ticketCode: next.ticketCode,
    ticketName: next.ticketName,
    travelClass: next.travelClass,
    ...(next.restrictionCode === undefined ? {} : { restrictionCode: next.restrictionCode }),
    ...(next.routeDescription === undefined ? {} : { routeDescription: next.routeDescription }),
    ...(next.legs === undefined || next.legs.length === 0 ? {} : { legs: next.legs }),
    signer,
  });
  const tokens = await changeTokens(mandate);
  const body = {
    barcode233: payloadHex,
    date: next.date,
    departs: next.departs,
    ticketCode: next.ticketCode,
    travelClass: next.travelClass,
    ...(next.serviceId === undefined ? {} : { serviceId: next.serviceId }),
    ...(next.boardAt === undefined ? {} : { boardAt: next.boardAt }),
    ...(next.alightAt === undefined ? {} : { alightAt: next.alightAt }),
    mandate,
  };
  return async (keep) => {
    let created!: WalletTicket;
    await sendOrder(
      { ...tokens, trip: changed(next.newFarePence), replaces: utn },
      async () => {
        const receipt = await postSigned<ChangeReceipt>("/api/tickets/change", body);
        created = {
          utn: receipt.ticket.utn,
          corridorLabel,
          fareDisplay: receipt.ticket.fareDisplay,
          watermark: receipt.ticket.watermarkBanner,
          payloadHex: receipt.ticket.barcode233,
          ...(receipt.ticket.returnBarcode233 === undefined ? {} : { returnPayloadHex: receipt.ticket.returnBarcode233 }),
          savedAtIso: new Date().toISOString(),
          trip: changed(receipt.ticket.farePence),
        };
        await keep(created);
        return receipt.ticket.utn;
      },
      hasOfflineTicket,
    );
    return created;
  };
}

/** Signs a ticket change from the concierge once and sends it under a Slide 11 pending order. */
export async function signForChatChange(
  ticket: BoughtTicket,
  change: ChatChangeDetails,
  maxPence: Pence,
  signer: SignerKind,
  stillHere: () => boolean,
): Promise<(keep: (next: WalletTicket) => Promise<void>) => Promise<WalletTicket>> {
  const legs = change.legs?.map((leg) =>
    rideLeg({
      fromCrs: leg.from,
      toCrs: leg.to,
      toc: leg.operator,
      departs: leg.departs,
      arrives: leg.arrives,
      ...(leg.replacementBus ? { replacementBus: true } : {}),
    }),
  );
  return prepareChange(
    ticket,
    {
      date: change.date,
      departs: change.departs,
      arrives: change.arrives,
      ticketCode: change.ticketCode,
      ticketName: change.ticketName,
      travelClass: change.travelClass,
      newFarePence: change.newFarePence,
      serviceId: change.serviceId ?? undefined,
      ...(change.boardAt === undefined ? {} : { boardAt: change.boardAt }),
      ...(change.alightAt === undefined ? {} : { alightAt: change.alightAt }),
      ...(change.restrictionCode === undefined ? {} : { restrictionCode: change.restrictionCode }),
      ...(legs === undefined || legs.length === 0 ? {} : { legs }),
    },
    maxPence,
    signer,
    stillHere,
  );
}

const departureDay = ({ date, selection: { train } }: ChangeAsk): string => addDays(date, train.departure.dayOffset);

const changeBody = ({ payloadHex, trip }: BoughtTicket, ask: ChangeAsk) => {
  const { selection: { train, fare }, serviceId } = ask;
  return {
    barcode233: payloadHex,
    date: departureDay(ask),
    departs: train.departure.time,
    ticketCode: fare.ticketCode,
    travelClass: fare.travelClass,
    ...(serviceId === undefined ? {} : { serviceId }),
    ...divertedBoard(trip, "outward"),
  };
};

export const quoteChange = async (ticket: BoughtTicket, ask: ChangeAsk): Promise<ChangeQuote> =>
  (await postApi<ChangeQuote>("/api/tickets/change/quote", changeBody(ticket, ask))).data;

interface ChangeReceipt {
  readonly ticket: {
    readonly utn: string;
    readonly barcode233: string;
    readonly returnBarcode233?: string;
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
  const { train, fare } = ask.selection;
  const send = await prepareChange(
    ticket,
    {
      date: departureDay(ask),
      departs: train.departure.time,
      arrives: train.arrival.time,
      ticketCode: fare.ticketCode,
      ticketName: fare.description,
      travelClass: fare.travelClass,
      newFarePence,
      serviceId: ask.serviceId,
      ...divertedBoard(ticket.trip, "outward"),
      ...(fare.restrictionCode === undefined ? {} : { restrictionCode: fare.restrictionCode }),
      ...(fare.routeDescription === undefined ? {} : { routeDescription: fare.routeDescription }),
      legs: toLegs(train),
    },
    maxPence,
    signer,
    stillHere,
  );
  await send(keep);
}
