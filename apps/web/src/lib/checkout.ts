/** A purchase that another app asks a passenger for, as the ceremony page sees it. */
import { formatGbp, type Pence, pence } from "@open-gbr/rail-core";
import { queryOptions } from "@tanstack/react-query";
import type { CheckoutView } from "../../../clients/src/contract.ts";
import type { CheckoutReceipt } from "../../../gateway/src/checkout.ts";
import { type Passenger, stillShown, writeAs } from "./account.ts";
import { callApi } from "./api.ts";
import { claimScope, issueScope, signMandate } from "./mandate-signer.ts";
import { orderTokens, sendOrder, singleAdultTrip } from "./orders.ts";
import type { StoredTrip } from "./pwa-wallet.ts";

export type Purchase = Extract<CheckoutView, { kind: "ask" }>;

export interface CeremonySearch {
  readonly intent?: string;
}
export const parseCeremonySearch = ({ intent }: Readonly<Record<string, unknown>>): CeremonySearch =>
  typeof intent === "string" && /^[0-9A-Z]{26}$/.test(intent) ? { intent } : {};

/**
 * Named like what the vault holds, so that it goes when the session does. A passkey prompt takes the focus, and reading again when it
 * comes back would show a purchase as used while its answer is on the way.
 */
export const checkoutQuery = (intent: string) =>
  queryOptions({
    queryKey: ["vault-checkout", intent],
    staleTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async () => (await callApi<CheckoutView>(`/api/checkout/intents/${intent}`)).data,
  });

export const priceOf = ({ maxPence }: Purchase): Pence => pence(maxPence);
export const displayPence = (amount: number): string => formatGbp(pence(amount));

/**
 * Asks the device for a passkey on the account, over this one purchase and its exact amount, and sends the proof. Null
 * once `stillHere` says that the session is over: nothing was sent, and nothing of the order is kept on the device.
 */
export async function approve(passenger: Passenger, intent: string, purchase: Purchase, stillHere: () => boolean): Promise<CheckoutReceipt | null> {
  const { order } = purchase;
  const most = priceOf(purchase);
  const scope = order.kind === "ticket" ? issueScope([`${order.from}-${order.to}`], most) : claimScope(order.utn, most);
  if (!(await stillShown(passenger, stillHere))) return null;
  const mandate = await signMandate("vault", scope, 1, intent, stillHere);
  const send = () => writeAs<CheckoutReceipt>(passenger, "POST", `/api/checkout/intents/${intent}/ceremony`, { mandate });
  if (order.kind !== "ticket") return stillHere() ? send() : null;
  const { from, to, date, departs: departure, arrives: arrival, railcard, legs } = order;
  const trip: StoredTrip = {
    ...singleAdultTrip({ from, to, date, departure, arrival, farePence: most, ticketType: legs[0]?.ticketType ?? "", isSplit: legs.length > 1, railcard }),
    signer: "vault",
  };
  const tokens = await orderTokens(mandate, trip);
  if (!stillHere()) return null;
  return sendOrder({ ...tokens, trip, intentId: intent }, send, (receipt) => receipt.kind !== "ticket" || receipt.saved);
}

/** Reports a recovered or refunded order for a spent checkout intent using the device's pickup secret. */
export const recoverCheckout = (passenger: Passenger, intent: string, pickupSecret: string): Promise<CheckoutView> =>
  writeAs<CheckoutView>(passenger, "POST", `/api/checkout/intents/${intent}/recover`, { pickupSecret });

/** Leaves for the app by way of this site's Worker, which knows the address. */
export const returnPath = (intent: string): string => `/ceremony/return?intent=${intent}`;
