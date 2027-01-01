/**
 * Orders this device sent and has had no clear answer to.
 *
 * Each is written down before it is sent, so a lost reply, a closed page or a slow railway leaves something to ask about.
 * It is removed when there is a ticket, or a clear answer that there is none.
 */
import { computeProofChainDigest, type MandateOfflineProof } from "@sibylline-labs/mandate";
import { type CouponType, formatGbp, pence, saleReconcileKey, TEST_UNACCREDITED_WATERMARK_BANNER } from "@open-gbr/rail-core";
import { useSyncExternalStore } from "react";
import type { OrderStatus } from "../../../tis/src/contract.ts";
import { ApiError, callApi } from "./api.ts";
import type { StoredTrip, WalletTicket } from "./pwa-wallet.ts";

export interface PendingOrder {
  /** Opens the order to whoever holds it, so it is never shown. */
  readonly reconcileKey: string;
  readonly savedAtIso: string;
  readonly trip: StoredTrip;
  /** The other direction of the same basket, which was not sent because this one had no answer. */
  readonly notBought?: Pick<StoredTrip, "from" | "to">;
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
  const { reconcileKey, savedAtIso, trip } = (value ?? {}) as Partial<PendingOrder>;
  return typeof reconcileKey === "string" && typeof savedAtIso === "string" && typeof trip?.from === "string";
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

export async function orderKey(
  mandate: MandateOfflineProof,
  { from, to, farePence, couponType }: Pick<StoredTrip, "from" | "to" | "farePence"> & { readonly couponType: CouponType },
): Promise<string> {
  return saleReconcileKey({ chainDigest: await computeProofChainDigest(mandate), crsRoute: `${from}-${to}`, farePence, couponType });
}

/** A clear no: the order was not taken, and will not be. */
const isRefusal = (reason: unknown): boolean =>
  reason instanceof ApiError && reason.status < 500 && reason.code !== "order_reconciling";

/** Sends an order that is written down first, and keeps it written down unless the answer is clear. */
export async function sendOrder<T>(order: Omit<PendingOrder, "savedAtIso">, send: () => Promise<T>): Promise<T> {
  const { reconcileKey } = order;
  const others = readPendingOrders().filter((kept) => kept.reconcileKey !== reconcileKey);
  const kept = write([{ ...order, savedAtIso: new Date().toISOString() }, ...others]);
  try {
    const answer = await send();
    forgetOrder(reconcileKey);
    return answer;
  } catch (reason) {
    if (isRefusal(reason)) forgetOrder(reconcileKey);
    else if (kept) throw new OrderOpenError();
    throw reason;
  }
}

/** What the page knows of an order. `unknown`: the ticketing system has never heard of it. */
export type OrderNews = Pick<OrderStatus, "ticket"> & { readonly status: OrderStatus["status"] | "unknown" };

export async function fetchOrderStatus(reconcileKey: string): Promise<OrderNews> {
  try {
    return (await callApi<OrderStatus>(`/api/orders/${encodeURIComponent(reconcileKey)}/status`)).data;
  } catch (reason) {
    if (reason instanceof ApiError && reason.code === "order_not_found") return { status: "unknown", ticket: null };
    throw reason;
  }
}

/** The ticket as the wallet keeps it. */
export const toWalletTicket = ({ trip }: PendingOrder, { utn, barcode233, totalPence }: NonNullable<OrderNews["ticket"]>): WalletTicket => ({
  utn,
  corridorLabel: `${trip.from} -> ${trip.to}`,
  fareDisplay: formatGbp(pence(totalPence)),
  watermark: TEST_UNACCREDITED_WATERMARK_BANNER,
  payloadHex: barcode233,
  savedAtIso: new Date().toISOString(),
  trip,
});
