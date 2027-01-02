/**
 * What an app asks a passenger to buy. The gateway has already priced it, and read the passenger's id from the app's token
 * when it is opened and from a live session after that.
 *
 * Invariants:
 *  - The app is read from its own object each time, never from memory: it has to be active, and the address the passenger goes
 *    back to has to be one it registers now.
 *  - Nobody is sent to an address before the purchase went through, and then only to the one it was opened with.
 */
import { Hera } from "@sibylline-labs/hera";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Clock } from "effect";
import {
  type ByCheckout,
  type CheckoutClosed,
  type CheckoutOpened,
  type CheckoutOrderKey,
  type CheckoutSettled,
  type CheckoutView,
  type ClientId,
  ClientsCodes,
  IntentId,
  isLoopback,
  type NewCheckout,
  type SpentCheckout,
} from "./contract.ts";
import { loopbackAllowed } from "./developers.ts";
import type { ClientsEnv } from "./env.ts";
import { checkoutIntent, registeredClient } from "./namer.ts";

/** The app's name, or why it may not ask for this now. */
const standing = Hera.fn("clients.checkoutStanding")(function* (env: ClientsEnv, clientId: ClientId, redirectUri: string) {
  const app = yield* registeredClient(env, clientId).credentials({});
  if (app === null || app.status !== "active" || app.details.mode !== "spa") return "app_not_active" as const;
  const known = app.details.redirectUris.includes(redirectUri) && (!isLoopback(redirectUri) || loopbackAllowed(env));
  return known ? { name: app.details.name } : ("redirect_not_registered" as const);
});

export const openCheckout = Hera.fn("clients.openCheckout")(function* (env: ClientsEnv, checkout: typeof NewCheckout.Type) {
  const app = yield* standing(env, checkout.clientId, checkout.redirectUri);
  if (typeof app === "string") return yield* ClientsCodes.make(app);
  const intentId = IntentId.make(HeraSchema.mintUlid(yield* Clock.currentTimeMillis));
  const { expiresAt } = yield* checkoutIntent(env, intentId).open(checkout);
  return { intentId, expiresAt: new Date(expiresAt).toISOString() } satisfies CheckoutOpened;
});

const closed = (reason: CheckoutClosed, back: string | null = null): CheckoutView => ({ kind: "closed", reason, back });

export const checkoutView = Hera.fn("clients.checkoutView")(function* (
  env: ClientsEnv,
  { intentId, passenger }: typeof ByCheckout.Type,
) {
  const held = yield* checkoutIntent(env, intentId).read({ passenger });
  const { status, clientId, redirectUri, maxPence, utn } = held;
  const app = yield* standing(env, clientId, redirectUri);
  if (status === "settled" && utn !== null) {
    const reference = new URLSearchParams({ intent: intentId, utn });
    return closed("settled", typeof app === "string" ? null : `${redirectUri}${redirectUri.includes("?") ? "&" : "?"}${reference}`);
  }
  if (status === "refunded") {
    const reference = new URLSearchParams({ intent: intentId, status: "refunded" });
    return closed("refunded", typeof app === "string" ? null : `${redirectUri}${redirectUri.includes("?") ? "&" : "?"}${reference}`);
  }
  if (status !== "open") return closed("used");
  if (held.expired) return closed("expired");
  if (typeof app === "string") return closed("app_not_active");
  let order: Extract<CheckoutView, { kind: "ask" }>["order"];
  if (held.order.kind === "ticket") order = held.order;
  else {
    const { barcode233: _, ...shown } = held.order;
    order = shown;
  }
  return {
    kind: "ask",
    name: app.name,
    returnsTo: new URL(redirectUri).origin,
    expiresAt: new Date(held.expiresAt).toISOString(),
    maxPence,
    order,
  } satisfies CheckoutView;
});

export const spendCheckout = Hera.fn("clients.spendCheckout")(function* (
  env: ClientsEnv,
  { intentId, passenger }: typeof ByCheckout.Type,
) {
  const intent = checkoutIntent(env, intentId);
  const { clientId, redirectUri } = yield* intent.read({ passenger });
  if (typeof (yield* standing(env, clientId, redirectUri)) === "string") return yield* ClientsCodes.make("app_not_active");
  return (yield* intent.spend({ passenger })) satisfies SpentCheckout;
});

export const recordCheckoutOrder = (env: ClientsEnv, { intentId, passenger, reconcileKey }: typeof CheckoutOrderKey.Type) =>
  checkoutIntent(env, intentId).recordOrder({ passenger, reconcileKey });

export const checkoutOrder = (env: ClientsEnv, { intentId, passenger }: typeof ByCheckout.Type) =>
  checkoutIntent(env, intentId).order({ passenger });

export const settleCheckout = (env: ClientsEnv, { intentId, passenger, utn }: typeof CheckoutSettled.Type) =>
  checkoutIntent(env, intentId).settle({ passenger, utn });

export const refundCheckout = (env: ClientsEnv, { intentId, passenger }: typeof ByCheckout.Type) =>
  checkoutIntent(env, intentId).refund({ passenger });
