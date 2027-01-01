/** Where an order stands, for whoever holds its key: the passenger's page, or the agent that placed it. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera } from "@sibylline-labs/hera";
import { OPEN_GBR_DEFAULT_ORG_ID } from "../../tis/src/contract.ts";
import { type BookingDoor, tisUnavailable } from "./booking.ts";
import { serveAtEdge } from "./edge.ts";

export const OrderKey = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9:_-]{16,256}$/u));

const PATH = "/v1/orders/:reconcileKey/status";
export const isOrderPath = (pathname: string): boolean => pathname.startsWith("/v1/orders/");

interface OrderDoor {
  readonly clients: Pick<BookingDoor["clients"], "tis">;
}

export const orderStatus = Hera.fn("Gateway.orderStatus")(function* ({ clients: { tis } }: OrderDoor, reconcileKey: string) {
  if (tis === undefined) return yield* tisUnavailable();
  return yield* tis.orderStatus(OPEN_GBR_DEFAULT_ORG_ID, reconcileKey);
});

export function makeOrderRoutes(door: OrderDoor) {
  return serveAtEdge(
    Hera.router([
      Hera.publicRoute({
        name: "Gateway.orderStatus",
        method: "GET",
        path: PATH,
        service: "open-gbr-gateway",
        params: Schema.Struct({ reconcileKey: OrderKey }),
        handler: ({ params: { reconcileKey } }) =>
          Effect.map(orderStatus(door, reconcileKey), (data) =>
            Response.json({ data }, { headers: { "cache-control": "private, no-store" } }),
          ),
      }),
    ]),
  );
}
