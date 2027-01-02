/**
 * Orders this device sent and has had no clear answer to.
 *
 * Each is written down before it is sent, so a lost reply, a closed page or a slow railway leaves something to ask about.
 * It is removed when there is a ticket, or a clear answer that there is none.
 */
import { computeProofChainDigest, type MandateOfflineProof, rootRequestDigest } from "@sibylline-labs/mandate";
import { type CouponType, formatGbp, orderPickupSecret, pence, type RailcardCode, saleReconcileKey, TEST_UNACCREDITED_WATERMARK_BANNER } from "@open-gbr/rail-core";
import { useSyncExternalStore } from "react";
import type { CollectedOrder, CollectOrderRequest, OrderStatus } from "../../../tis/src/contract.ts";
import { ApiError, callApi, postApi } from "./api.ts";
import type { StoredTrip, WalletTicket } from "./pwa-wallet.ts";

/** The secret collects the order's ticket for whoever holds it, so it is never shown, and never in an address. */
export interface PendingOrder extends CollectOrderRequest {
  readonly savedAtIso: string;
  readonly trip: StoredTrip;
  /** The other direction of the same basket, which was not sent because this one had no answer. */
  readonly notBought?: Pick<StoredTrip, "from" | "to">;
  /** For a change: the UTN of the ticket that the new one replaces. */
  readonly replaces?: string;
  /** For a third-party checkout: the intent waiting on this order. */
  readonly intentId?: string;
}

/** The order may still become a ticket, and the passenger's tickets page says so. */
export class OrderOpenError extends ApiError {
  constructor() {
    super(409, "order_reconciling", "We are checking your ticket with the railway. Do not pay again");
    this.name = "OrderOpenError";
  }
}

const STORAGE_KEY = "open-gbr:pending-orders:v1";
const NONE: readonly PendingOrder[] = [];
const listeners = new Set<() => void>();
let read: { readonly raw: string | null; readonly orders: readonly PendingOrder[] } = { raw: null, orders: NONE };

const isOrder = (value: unknown): value is PendingOrder => {
  const { reconcileKey, pickupSecret, savedAtIso, trip } = (value ?? {}) as Partial<PendingOrder>;
  return typeof reconcileKey === "string" && typeof pickupSecret === "string" && typeof savedAtIso === "string" && typeof trip?.from === "string";
};

export function readPendingOrders(): readonly PendingOrder[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw !== read.raw) {
      const parsed: unknown = JSON.parse(raw ?? "[]");
      read = { raw, orders: Array.isArray(parsed) ? parsed.filter(isOrder) : NONE };
    }
    return read.orders;
  } catch {
    return NONE;
  }
}

/** Whether the device kept it. */
function write(orders: readonly PendingOrder[]): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(orders));
  } catch {
    return false;
  }
  for (const listener of listeners) listener();
  return true;
}

export const forgetOrder = (reconcileKey: string): boolean =>
  write(readPendingOrders().filter((order) => order.reconcileKey !== reconcileKey));

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  // Another tab may be the one that is buying.
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
};
export const usePendingOrders = (): readonly PendingOrder[] => useSyncExternalStore(subscribe, readPendingOrders, () => NONE);

export const isForTrain = ({ trip }: PendingOrder, other: Pick<StoredTrip, "from" | "to" | "date" | "departure">): boolean =>
  trip.from === other.from && trip.to === other.to && trip.date === other.date && trip.departure === other.departure;

/** A single-adult, standard-class, no-seat-preference trip as the wallet keeps it before signing. */
export const singleAdultTrip = ({
  ticketType,
  isSplit,
  railcard,
  ...trip
}: Pick<StoredTrip, "from" | "to" | "date" | "departure" | "arrival" | "farePence"> & {
  readonly ticketType: string;
  readonly isSplit: boolean;
  readonly railcard: RailcardCode | null;
}): Omit<StoredTrip, "signer"> => ({
  ...trip,
  ticketCode: ticketType,
  ticketName: isSplit ? "Split tickets" : ticketType,
  travelClass: "standard",
  couponType: "single",
  adults: 1,
  children: 0,
  ...(railcard === null ? {} : { railcard }),
  passengerName: "",
  seats: { quiet: false, table: false, window: false, power: false },
});

/** What asks about an order and collects its ticket. The gateway works out the same from the same proof. */
export async function orderTokens(
  mandate: MandateOfflineProof,
  { from, to, farePence, couponType, passengerIndex }: Pick<StoredTrip, "from" | "to" | "farePence" | "passengerIndex"> & { readonly couponType: CouponType },
): Promise<CollectOrderRequest> {
  const reconcileKey = saleReconcileKey({
    chainDigest: await computeProofChainDigest(mandate),
    crsRoute: `${from}-${to}`,
    farePence,
    couponType,
    ...(passengerIndex === undefined ? {} : { passengerIndex }),
  });
  return { reconcileKey, pickupSecret: await orderPickupSecret(mandate, reconcileKey) };
}

/** The same for a change, whose key is the one the gateway gives every change. */
export async function changeTokens(mandate: MandateOfflineProof): Promise<CollectOrderRequest> {
  const reconcileKey = `change:${await rootRequestDigest(mandate.root.request)}`;
  return { reconcileKey, pickupSecret: await orderPickupSecret(mandate, reconcileKey) };
}

/**
 * A clear no: the order was not taken, and will not be. The price is checked before the order is looked for, so a fare
 * that has since gone is no answer about an order that was already sent once.
 */
const isRefusal = (reason: unknown, isResend: boolean): boolean =>
  reason instanceof ApiError &&
  reason.status < 500 &&
  reason.code !== "order_reconciling" &&
  !(isResend && reason.code === "no_such_fare");

/** Sends an order that is written down first, and keeps it written down until there is a clear no or a ticket that is `safe`. */
export async function sendOrder<T>(order: Omit<PendingOrder, "savedAtIso">, send: () => Promise<T>, safe: (answer: T) => boolean): Promise<T> {
  const { reconcileKey } = order;
  const pending = readPendingOrders();
  const others = pending.filter((held) => held.reconcileKey !== reconcileKey);
  const isResend = others.length < pending.length;
  const kept = write([{ ...order, savedAtIso: new Date().toISOString() }, ...others]);
  try {
    const answer = await send();
    if (safe(answer)) forgetOrder(reconcileKey);
    return answer;
  } catch (reason) {
    if (isRefusal(reason, isResend)) forgetOrder(reconcileKey);
    else if (kept) throw new OrderOpenError();
    throw reason;
  }
}

/** What the page knows of an order. `unknown`: the ticketing system has never heard of it. */
export type OrderNews = Pick<CollectedOrder, "ticket"> & { readonly status: OrderStatus["status"] | "unknown" };

const askStatus = async (reconcileKey: string): Promise<OrderNews["status"]> => {
  try {
    return (await callApi<OrderStatus>(`/api/orders/${encodeURIComponent(reconcileKey)}/status`)).data.status;
  } catch (reason) {
    if (reason instanceof ApiError && reason.code === "order_not_found") return "unknown";
    throw reason;
  }
};

/** Where the order stands, with its ticket once it has one. A ticket that could not be collected is an error, so the order is kept. */
export async function fetchOrder({ reconcileKey, pickupSecret }: CollectOrderRequest): Promise<OrderNews> {
  const status = await askStatus(reconcileKey);
  if (status !== "issued" && status !== "resolved_retry") return { status, ticket: null };
  return (await postApi<CollectedOrder>("/api/orders/pickup", { reconcileKey, pickupSecret })).data;
}

/** The ticket as the wallet keeps it. */
export const toWalletTicket = (
  { trip }: PendingOrder,
  { utn, barcode233, returnBarcode233, totalPence }: NonNullable<OrderNews["ticket"]>,
): WalletTicket => ({
  utn,
  corridorLabel: `${trip.from} -> ${trip.to}`,
  fareDisplay: formatGbp(pence(totalPence)),
  watermark: TEST_UNACCREDITED_WATERMARK_BANNER,
  payloadHex: barcode233,
  ...(returnBarcode233 === undefined ? {} : { returnPayloadHex: returnBarcode233 }),
  savedAtIso: new Date().toISOString(),
  trip,
});
