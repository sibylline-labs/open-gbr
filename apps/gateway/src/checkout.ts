/**
 * Purchases that other people's apps ask for. An app opens one here with its passenger's token, and only the passenger can
 * approve it, on this site's own `/ceremony` page.
 *
 * Invariants:
 *  - The price is this gateway's own. A request has no place for one, and what is not known in it is dropped.
 *  - What is issued is what was kept when the purchase was opened. An approval sends a proof and nothing else.
 *  - A purchase is spent before its proof is checked and before anything is issued, so one that is refused is over. What is
 *    not the passenger's doing (a setting, a binding, the session, the app's standing) is checked before that.
 *  - The proof is held to this site's domain and origin, and without those two settings nothing is approved. It has to be made
 *    with a passkey on the passenger's own account, for this purchase and this amount.
 *  - Once something is issued the reply says so, whatever becomes of keeping it.
 */
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { Hera, HeraError, HeraSchema } from "@sibylline-labs/hera";
import {
  CrsCode,
  formatGbp,
  mintPence,
  normalizeRailcardCode,
  type Pence,
  RailcardQuerySchema,
  TEST_UNACCREDITED_WATERMARK_BANNER,
} from "@open-gbr/rail-core";
import { type Presented, type SavedTicket, type UserId } from "../../accounts/src/contract.ts";
import { type CheckoutOrder, type ClientId, IntentId, RedirectUri } from "../../clients/src/contract.ts";
import { type IssuedTicketPayload, OPEN_GBR_DEFAULT_ORG_ID } from "../../tis/src/contract.ts";
import type { WalletTicket } from "../../web/src/lib/pwa-wallet.ts";
import { type AccountsEnv, count, namedSession } from "./accounts.ts";
import { presentedSession } from "./session.ts";
import {
  type BookingDoor,
  type BookTicketOptions,
  claimDelayRepay,
  ClockTime,
  DelayRepayClaim,
  lateService,
  readJsonBody,
  sellQuoted,
  soldFare,
  tisUnavailable,
  TravelDate,
  verifyEticketWithTis,
} from "./booking.ts";
import { lookUpCorridor } from "@open-gbr/rail-tools";
import type { GatewayClients } from "./clients.ts";
import { serveAtEdge } from "./edge.ts";
import { log } from "./log.ts";
import { buildDelayRepayScope, buildRailTicketScope, checkCeremonyProof, gatewaySigningKey } from "./mandate.ts";
import { type OAuthEnv, oauthSite } from "./oauth.ts";
import { type OrderLimitEnv, PickupSecret } from "./orders.ts";

const SERVICE = "open-gbr-gateway";
const MAX_BODY_BYTES = 65_536;
const TICKET_CODE = /^[A-Z0-9]{3}$/u;
const AGAIN = Schedule.exponential("100 millis");
/** For a call that does its work once however often it is made, and whose reply may be all that was lost. */
const UNLESS_REFUSED = { times: 2, schedule: AGAIN, while: ({ httpStatus }: { readonly httpStatus: number }) => httpStatus >= 500 };

/** The ledger tries an unclear order again after 5 seconds, and the same sale sent after that answers with its ticket. */
const ONCE_RECOVERED = { times: 3, schedule: Schedule.spaced("2500 millis"), while: ({ code }: { readonly code: string }) => code === "order_reconciling" };

/** Where an app asks. The page's own routes are below it, and only the web Worker reaches those. */
export const CHECKOUT_PATH = "/v1/checkout/intents";
export const isCheckoutPath = (pathname: string): boolean => pathname.startsWith(`${CHECKOUT_PATH}/`);

export const CheckoutCodes = HeraError.codes("open_gbr", {
  ceremony_required: {
    status: 403,
    publicMessage: `An app cannot buy or claim by itself. Open a purchase at ${CHECKOUT_PATH}, and the passenger approves it on this site`,
  },
  ceremony_unset: { status: 503, publicMessage: "Approving purchases is not set up here" },
  no_train: { status: 404, publicMessage: "No train with a fare was found for that journey" },
});

// ── opening one, for an app ───────────────────────────────────────────────────────────────────────────────────────────

/** Open structs, so that a price or anything else an app adds is dropped and cannot be read by mistake. */
export const CheckoutRequest = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("ticket"),
    redirectUri: RedirectUri,
    from: CrsCode,
    to: CrsCode,
    date: TravelDate,
    /** Sells the first train from then on. Without it, the cheapest of the day's first few. */
    departAfter: Schema.optionalKey(ClockTime),
    railcard: Schema.optionalKey(RailcardQuerySchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("delay_repay"),
    redirectUri: RedirectUri,
    barcode233: DelayRepayClaim.fields.barcode233,
    from: CrsCode,
    to: CrsCode,
    boardAt: DelayRepayClaim.fields.boardAt,
    alightAt: DelayRepayClaim.fields.alightAt,
    leg: DelayRepayClaim.fields.leg,
    serviceId: DelayRepayClaim.fields.serviceId,
  }),
]);
type CheckoutRequest = typeof CheckoutRequest.Type;
type Asked<K extends CheckoutRequest["kind"]> = Extract<CheckoutRequest, { kind: K }>;
type Order<K extends CheckoutOrder["kind"]> = Extract<CheckoutOrder, { kind: K }>;
interface Priced {
  readonly maxPence: Pence;
  readonly order: CheckoutOrder;
}

/** What opening one needs. No account is read or changed. */
export interface CheckoutDoor {
  readonly env: OAuthEnv;
  readonly clients: Pick<GatewayClients, "darwin" | "journey" | "registry" | "tis">;
}

const priceTicket = Hera.fn("Gateway.priceTicket")(function* (
  clients: CheckoutDoor["clients"],
  { from, to, date, departAfter, railcard }: Asked<"ticket">,
) {
  const { split: trip, train } = yield* lookUpCorridor(clients, {
    from,
    to,
    date,
    ...(departAfter === undefined ? {} : { departAfter, limit: 1 }),
    ...(railcard === undefined ? {} : { railcard }),
  });
  const { departureTime: departs, arrivalTime: arrives, fromName, toName, legs, totalPence } = trip;
  if (departs === null || arrives === null || legs.length === 0) return yield* CheckoutCodes.make("no_train");
  const ticketBand = soldFare(train, { farePence: totalPence, people: 1, kind: "single" })?.band;
  return {
    maxPence: totalPence,
    order: {
      kind: "ticket",
      from,
      fromName,
      to,
      toName,
      date,
      departs,
      arrives,
      railcard: railcard === undefined ? null : normalizeRailcardCode(railcard),
      ...(ticketBand === undefined ? {} : { ticketBand }),
      legs: legs.map((leg) => ({
        from: leg.from,
        to: leg.to,
        farePence: leg.farePence,
        ticketType: leg.ticketType,
        tocCode: leg.tocCode,
      })),
    },
  } satisfies Priced;
});

/** Darwin says how late the train is and the ticket what was paid for it, which is the most a claim can pay back. */
const priceClaim = Hera.fn("Gateway.priceClaim")(function* (
  clients: CheckoutDoor["clients"],
  { kind, barcode233, from, to, boardAt, alightAt, leg, serviceId }: Asked<"delay_repay">,
) {
  const { darwin } = clients;
  if (darwin === undefined) return yield* HeraError.serviceUnavailable("Delay Repay claims are not configured");
  const ticket = yield* verifyEticketWithTis({ clients }, { barcode233 });
  if (ticket.totalPence === undefined) return yield* HeraError.badRequest("That ticket carries no fare to refund");
  const diverted = {
    ...(boardAt === undefined ? {} : { boardAt }),
    ...(alightAt === undefined ? {} : { alightAt }),
  };
  const { service, delay } = yield* lateService(darwin, { from, to, ...diverted, leg, serviceId }, ticket);
  return {
    maxPence: ticket.totalPence,
    order: {
      kind,
      barcode233,
      utn: ticket.utn,
      from,
      to,
      ...diverted,
      leg,
      serviceId,
      departs: service.scheduledDeparture,
      delayMinutes: delay.minutes,
    },
  } satisfies Priced;
});

/** Prices what an app asks for and keeps it for its passenger. Nothing is bought here. `counted` runs before anything is priced. */
export const openCheckout = Hera.fn("Gateway.openCheckout")(function* (
  { env, clients }: CheckoutDoor,
  request: Request,
  app: { readonly clientId: ClientId; readonly passenger: UserId },
  counted: Effect.Effect<unknown, HeraError>,
) {
  const { issuer } = yield* oauthSite(env);
  const { parsed } = yield* readJsonBody(request);
  const asked = yield* HeraSchema.decode(CheckoutRequest, parsed);
  yield* counted;
  const { maxPence, order } = yield* asked.kind === "ticket" ? priceTicket(clients, asked) : priceClaim(clients, asked);
  const { intentId, expiresAt } = yield* clients.registry.openCheckout({ ...app, redirectUri: asked.redirectUri, maxPence, order });
  yield* log.info("gateway.checkout_opened", { client_id: app.clientId, kind: order.kind });
  return { intentId, ceremonyUrl: `${issuer}/ceremony?intent=${intentId}`, expiresAt, maxPence };
});

// ── approving one, for the web Worker ─────────────────────────────────────────────────────────────────────────────────

/** What an approved purchase came to. */
export type CheckoutReceipt =
  | {
      readonly kind: "ticket";
      readonly utn: string;
      /** The ticket as the vault takes it. */
      readonly ticket: SavedTicket;
      /** Whether the vault has it. When it has not, this reply holds the passenger's only copy. */
      readonly saved: boolean;
    }
  | {
      readonly kind: "delay_repay";
      readonly utn: string;
      readonly eligible: boolean;
      readonly duplicate: boolean;
      readonly refundDisplay: string;
      readonly cumulativePaidDisplay: string;
    };

interface CeremonyDoor {
  readonly env: AccountsEnv & BookingDoor["env"] & OrderLimitEnv;
  readonly clients: Pick<GatewayClients, "accounts" | "darwin" | "journey" | "registry" | "tis">;
}
type CeremonyOptions = Omit<BookTicketOptions, "httpRequest" | "rawBody">;

/** The ticket with the notes that the wallet page reads: one adult, in no particular seat. */
function ticketRow(order: Order<"ticket">, farePence: Pence, { utn, barcode }: IssuedTicketPayload, at: Date): SavedTicket {
  const { from, to, date, departs, arrives, railcard, legs } = order;
  const notes = {
    corridorLabel: `${from} -> ${to}`,
    fareDisplay: formatGbp(farePence),
    watermark: TEST_UNACCREDITED_WATERMARK_BANNER,
    savedAtIso: at.toISOString(),
    trip: {
      from,
      to,
      date,
      departure: departs,
      arrival: arrives,
      farePence,
      ticketCode: legs[0]?.ticketType ?? "",
      ticketName: legs.length > 1 ? "Split tickets" : (legs[0]?.ticketType ?? ""),
      travelClass: "standard",
      couponType: "single",
      adults: 1,
      children: 0,
      ...(railcard === null ? {} : { railcard }),
      passengerName: "",
      seats: { quiet: false, table: false, window: false, power: false },
      signer: "vault",
    },
  } satisfies Omit<WalletTicket, "utn" | "payloadHex">;
  return {
    utn,
    barcode233: barcode.payload,
    originCrs: from,
    destCrs: to,
    travelDate: date,
    farePence,
    meta: JSON.stringify(notes),
  };
}

/** The 3-character fares ticket code on the first priced leg, or `undefined` when it is not one. */
const ticketCodeOf = (legs: Order<"ticket">["legs"]): string | undefined => {
  const code = legs[0]?.ticketType;
  return code !== undefined && TICKET_CODE.test(code) ? code : undefined;
};

const settleOrder = Hera.fn("Gateway.settleOrder")(function* (
  { env, clients }: CeremonyDoor,
  { order, maxPence, mandate, session, options }: {
    readonly order: CheckoutOrder;
    readonly maxPence: Pence;
    readonly mandate: unknown;
    readonly session: Presented;
    readonly options: CeremonyOptions;
  },
) {
  const booking = { env, clients };
  if (order.kind === "delay_repay") {
    const { kind, utn, barcode233, leg, serviceId } = order;
    const [from, to] = [yield* HeraSchema.decode(CrsCode, order.from), yield* HeraSchema.decode(CrsCode, order.to)];
    const boardAt = order.boardAt === undefined ? undefined : yield* HeraSchema.decode(CrsCode, order.boardAt);
    const alightAt = order.alightAt === undefined ? undefined : yield* HeraSchema.decode(CrsCode, order.alightAt);
    const paid = yield* claimDelayRepay(
      booking,
      {
        barcode233,
        from,
        to,
        ...(boardAt === undefined ? {} : { boardAt }),
        ...(alightAt === undefined ? {} : { alightAt }),
        leg,
        serviceId,
        mandate,
      },
      options,
    ).pipe(Effect.retry(UNLESS_REFUSED));
    const { eligible, duplicate, refundDisplay, cumulativePaidDisplay } = paid;
    return { kind, utn, eligible, duplicate, refundDisplay, cumulativePaidDisplay } satisfies CheckoutReceipt;
  }
  const legs = yield* Effect.forEach(order.legs, (leg) =>
    Effect.map(mintPence(leg.farePence), (farePence) => ({ ...leg, farePence, fareDisplay: formatGbp(farePence) })),
  );
  const ticketCode = ticketCodeOf(order.legs);
  const { issued } = yield* sellQuoted(
    booking,
    {
      from: yield* HeraSchema.decode(CrsCode, order.from),
      to: yield* HeraSchema.decode(CrsCode, order.to),
      travelDate: order.date,
      farePence: maxPence,
      legs,
      couponType: "single",
      scheme: "dr15",
      departureTime: order.departs,
      travelClass: "standard",
      ...(ticketCode === undefined ? {} : { ticketCode }),
      ...(order.ticketBand === undefined ? {} : { ticketBand: order.ticketBand }),
      names: { originName: order.fromName, destinationName: order.toName },
      party: { adults: 1, children: 0, railcard: order.railcard },
    },
    mandate,
    options,
  ).pipe(Effect.retry(UNLESS_REFUSED), Effect.retry(ONCE_RECOVERED));
  const ticket = ticketRow(order, maxPence, issued, new Date());
  const saved = yield* clients.accounts.importTickets({ presented: session, import: { tickets: [ticket] } }).pipe(
    Effect.retry(UNLESS_REFUSED),
    Effect.as(true),
    Effect.catch(({ code }) => Effect.as(log.warn("gateway.checkout_unsaved", { step: "vault", code }), false)),
  );
  return { kind: "ticket", utn: ticket.utn, ticket, saved } satisfies CheckoutReceipt;
});

/** Spends a purchase, checks the passenger's proof for it, and issues it. */
const approve = Hera.fn("Gateway.approveCheckout")(function* (
  door: CeremonyDoor,
  { session, intentId, mandate, options }: {
    readonly session: Presented;
    readonly intentId: IntentId;
    readonly mandate: unknown;
    readonly options: CeremonyOptions;
  },
) {
  const { accounts, darwin, registry, tis } = door.clients;
  if (options.expectedRpId === undefined || options.expectedOrigin === undefined) return yield* CheckoutCodes.make("ceremony_unset");
  if (tis === undefined) return yield* tisUnavailable();
  if (darwin === undefined) return yield* HeraError.serviceUnavailable("Delay Repay claims are not configured");
  yield* gatewaySigningKey(door.env.SESSION_SIGNING_KEY);
  yield* gatewaySigningKey(door.env.TIS_ATTESTATION_KEY);
  const { userId: passenger } = yield* accounts.account(session);
  const signers = yield* accounts.passkeySigners(session);

  const { clientId, maxPence: kept, order } = yield* registry.spendCheckout({ intentId, passenger });
  const maxPence = yield* mintPence(kept);
  const scope =
    order.kind === "ticket"
      ? buildRailTicketScope({ crsRoute: `${order.from}-${order.to}`, maxPence })
      : buildDelayRepayScope({ utn: order.utn, maxPence });
  yield* checkCeremonyProof(mandate, { intentId, scope, signers });
  let orderBound = false;
  const recordOrder = (reconcileKey: string) =>
    orderBound
      ? Effect.void
      : registry.recordCheckoutOrder({ intentId, passenger, reconcileKey }).pipe(
          Effect.retry({ times: 2, schedule: AGAIN }),
          Effect.tap(() => Effect.sync(() => { orderBound = true; })),
          Effect.catch(({ code }) => log.warn("gateway.checkout_unsaved", { step: "order", code })),
        );
  const receipt = yield* settleOrder(door, { order, maxPence, mandate, session, options: { ...options, recordOrder } });
  yield* log.info("gateway.checkout_issued", { client_id: clientId, kind: receipt.kind });
  yield* registry.settleCheckout({ intentId, passenger, utn: receipt.utn }).pipe(
    Effect.retry({ times: 2, schedule: AGAIN }),
    Effect.catch(({ code }) => log.warn("gateway.checkout_unsaved", { step: "intent", code })),
  );
  return receipt;
});

/** Re-reads a spent intent whose sale did not finish inline, and settles or refunds it once the ledger answers. */
const recover = Hera.fn("Gateway.recoverCheckout")(function* (
  { env, clients }: CeremonyDoor,
  request: Request,
  { session, intentId, pickupSecret }: {
    readonly session: Presented;
    readonly intentId: IntentId;
    readonly pickupSecret: string;
  },
) {
  const { userId: passenger } = yield* clients.accounts.account(session);
  const linked = yield* clients.registry.checkoutOrder({ intentId, passenger });
  if (linked.status !== "spent" || linked.reconcileKey === null) {
    return yield* clients.registry.checkoutView({ intentId, passenger });
  }
  const { tis } = clients;
  if (tis === undefined) return yield* tisUnavailable();
  yield* count(request, env.ORDER_LIMIT, "/v1/orders/");
  const collected = yield* tis.collectOrder(OPEN_GBR_DEFAULT_ORG_ID, { reconcileKey: linked.reconcileKey, pickupSecret });
  if ((collected.status === "issued" || collected.status === "resolved_retry") && collected.ticket !== null) {
    yield* clients.registry.settleCheckout({ intentId, passenger, utn: collected.ticket.utn }).pipe(
      Effect.retry({ times: 2, schedule: AGAIN }),
    );
  } else if (collected.status === "resolved_refund") {
    yield* clients.registry.refundCheckout({ intentId, passenger }).pipe(
      Effect.retry({ times: 2, schedule: AGAIN }),
    );
  }
  return yield* clients.registry.checkoutView({ intentId, passenger });
});

/** Closes a spent intent as refunded when the ledger says so, without needing the buyer's pickup secret. */
const checkRefunded = Hera.fn("Gateway.checkRefundedCheckout")(function* (
  { env, clients }: CeremonyDoor,
  request: Request,
  intentId: IntentId,
  passenger: UserId,
) {
  const view = yield* clients.registry.checkoutView({ intentId, passenger });
  if (view.kind !== "closed" || view.reason !== "used" || clients.tis === undefined) return view;
  const linked = yield* clients.registry.checkoutOrder({ intentId, passenger }).pipe(
    Effect.catch(() => Effect.succeed(null)),
  );
  if (linked === null || linked.status !== "spent" || linked.reconcileKey === null) return view;
  const order = yield* count(request, env.ORDER_LIMIT, "/v1/orders/").pipe(
    Effect.andThen(clients.tis.orderStatus(OPEN_GBR_DEFAULT_ORG_ID, linked.reconcileKey)),
    Effect.catch(() => Effect.succeed(null)),
  );
  if (order?.status !== "resolved_refund") return view;
  yield* clients.registry.refundCheckout({ intentId, passenger }).pipe(
    Effect.retry({ times: 2, schedule: AGAIN }),
    Effect.catch(({ code }) => log.warn("gateway.checkout_unsaved", { step: "intent", code })),
  );
  return yield* clients.registry.checkoutView({ intentId, passenger });
});

export function makeCheckoutRoutes(door: CeremonyDoor, options: CeremonyOptions) {
  const { env, clients } = door;
  const params = Schema.Struct({ id: IntentId });
  return serveAtEdge(
    Hera.router([
      Hera.publicRoute({
        name: "Gateway.checkoutView",
        method: "GET",
        path: `${CHECKOUT_PATH}/:id`,
        service: SERVICE,
        params,
        handler: ({ request, params: { id: intentId } }) =>
          Effect.gen(function* () {
            yield* count(request, env.SIGN_IN_LIMIT, "ceremony");
            const { userId: passenger } = yield* clients.accounts.account(yield* presentedSession(request));
            return yield* checkRefunded(door, request, intentId, passenger);
          }),
      }),
      Hera.publicRoute({
        name: "Gateway.approveCheckout",
        method: "POST",
        path: `${CHECKOUT_PATH}/:id/ceremony`,
        service: SERVICE,
        params,
        maxBodyBytes: MAX_BODY_BYTES,
        body: HeraSchema.closedStruct({ mandate: Schema.Unknown }),
        handler: ({ request, body: { mandate }, params: { id: intentId } }) =>
          Effect.gen(function* () {
            yield* count(request, env.SIGN_IN_LIMIT, "ceremony");
            const session = yield* namedSession(request);
            return yield* approve(door, { session, intentId, mandate, options });
          }),
      }),
      Hera.publicRoute({
        name: "Gateway.recoverCheckout",
        method: "POST",
        path: `${CHECKOUT_PATH}/:id/recover`,
        service: SERVICE,
        params,
        maxBodyBytes: MAX_BODY_BYTES,
        body: HeraSchema.closedStruct({ pickupSecret: PickupSecret }),
        handler: ({ request, body: { pickupSecret }, params: { id: intentId } }) =>
          Effect.gen(function* () {
            yield* count(request, env.SIGN_IN_LIMIT, "ceremony");
            const session = yield* namedSession(request);
            return yield* recover(door, request, { session, intentId, pickupSecret });
          }),
      }),
    ]),
  );
}
