/**
 * Where an order stands, for whoever holds its key, and its ticket, for its buyer.
 *
 * Invariants:
 *  - A key is in the accounts and in this address, so its answer has no ticket. The secret that collects one comes in a body.
 *  - Every question is counted by network before the ledger is asked, and refused when it cannot be counted.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, type HeraRateLimitBinding, HeraSchema } from "@sibylline-labs/hera";
import { type CollectOrderRequest, OPEN_GBR_DEFAULT_ORG_ID } from "../../tis/src/contract.ts";
import { count } from "./accounts.ts";
import { type BookingDoor, tisUnavailable } from "./booking.ts";
import { serveAtEdge } from "./edge.ts";

export interface OrderLimitEnv {
  readonly ORDER_LIMIT?: HeraRateLimitBinding;
}

export const OrderKey = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9:_-]{16,256}$/u));
export const PickupSecret = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const Pickup = HeraSchema.closedStruct({ reconcileKey: OrderKey, pickupSecret: PickupSecret });
export const OrderQuestion = HeraSchema.closedStruct({ reconcileKey: OrderKey, pickupSecret: Schema.optionalKey(PickupSecret) });

const PREFIX = "/v1/orders/";
export const isOrderPath = (pathname: string): boolean => pathname.startsWith(PREFIX);

interface OrderDoor {
  readonly env: OrderLimitEnv;
  readonly clients: Pick<BookingDoor["clients"], "tis">;
}

/** One count for all orders: an address that names its order would otherwise have a count of its own. */
const counted = ({ env }: OrderDoor, request: Request) => count(request, env.ORDER_LIMIT, PREFIX);

export const orderStatus = Hera.fn("Gateway.orderStatus")(function* (door: OrderDoor, request: Request, reconcileKey: string) {
  yield* counted(door, request);
  const { tis } = door.clients;
  if (tis === undefined) return yield* tisUnavailable();
  return yield* tis.orderStatus(OPEN_GBR_DEFAULT_ORG_ID, reconcileKey);
});

export const collectOrder = Hera.fn("Gateway.collectOrder")(function* (door: OrderDoor, request: Request, pickup: CollectOrderRequest) {
  yield* counted(door, request);
  const { tis } = door.clients;
  if (tis === undefined) return yield* tisUnavailable();
  return yield* tis.collectOrder(OPEN_GBR_DEFAULT_ORG_ID, pickup);
});

const reply = (data: unknown): Response => Response.json({ data }, { headers: { "cache-control": "private, no-store" } });

export function makeOrderRoutes(door: OrderDoor) {
  return serveAtEdge(
    Hera.router([
      Hera.publicRoute({
        name: "Gateway.orderStatus",
        method: "GET",
        path: `${PREFIX}:reconcileKey/status`,
        service: "open-gbr-gateway",
        params: Schema.Struct({ reconcileKey: OrderKey }),
        handler: ({ request, params: { reconcileKey } }) => Effect.map(orderStatus(door, request, reconcileKey), reply),
      }),
      Hera.publicRoute({
        name: "Gateway.collectOrder",
        method: "POST",
        path: `${PREFIX}pickup`,
        service: "open-gbr-gateway",
        body: Pickup,
        handler: ({ request, body }) => Effect.map(collectOrder(door, request, body), reply),
      }),
    ]),
  );
}
