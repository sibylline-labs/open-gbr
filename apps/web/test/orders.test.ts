import { afterEach, expect, test } from "bun:test";
import { pence } from "@open-gbr/rail-core";
import { ApiError } from "../src/lib/api.ts";
import { OrderOpenError, type PendingOrder, readPendingOrders, sendOrder } from "../src/lib/orders.ts";
import { hasOfflineTicket, saveOfflineTicket, type StoredTrip } from "../src/lib/pwa-wallet.ts";

afterEach(() => void Reflect.deleteProperty(globalThis, "window"));

/** A device that has room for this many characters. */
function device(room: number) {
  const kept = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => {
      const others = [...kept].reduce((sum, [name, text]) => (name === key ? sum : sum + text.length), 0);
      if (others + value.length > room) throw new DOMException("full", "QuotaExceededError");
      kept.set(key, value);
    },
  };
  Reflect.set(globalThis, "window", { localStorage });
}

// admits: boundary-io: storage refuses a write with nothing said, and the order is then the only thing that can fetch the ticket.
test("keeps an order until the device has its ticket", async () => {
  const order = { reconcileKey: "sale:k", pickupSecret: "s", trip: { from: "PAD", to: "CDF" } as StoredTrip } satisfies Omit<PendingOrder, "savedAtIso">;
  const buy = () =>
    sendOrder(
      order,
      async () => {
        await saveOfflineTicket({ utn: "ZZ1", corridorLabel: "PAD -> CDF", fareDisplay: String(pence(1)), watermark: "", payloadHex: "0".repeat(233), savedAtIso: "" });
        return "ZZ1";
      },
      hasOfflineTicket,
    );
  device(300);
  expect(await buy()).toBe("ZZ1");
  expect([hasOfflineTicket("ZZ1"), readPendingOrders().length]).toEqual([false, 1]);
  device(5_000);
  expect(await buy()).toBe("ZZ1");
  expect([hasOfflineTicket("ZZ1"), readPendingOrders().length]).toEqual([true, 0]);
});

// admits: boundary-io: a checkout intent id must survive localStorage serialization so recovery can settle it later.
test("keeps an optional checkout intent id on a pending order", async () => {
  device(5_000);
  const order = {
    reconcileKey: "sale:intent",
    pickupSecret: "s",
    trip: { from: "PAD", to: "CDF" } as StoredTrip,
    intentId: "01JGBR0000000000000000000A",
  } satisfies Omit<PendingOrder, "savedAtIso">;
  await expect(
    sendOrder(
      order,
      async () => {
        throw new Error("lost");
      },
      () => false,
    ),
  ).rejects.toBeInstanceOf(OrderOpenError);
  expect(readPendingOrders()[0]?.intentId).toBe("01JGBR0000000000000000000A");
});

// admits: boundary-io: what the device wrote down is all that can collect a paid ticket after a lost reply, and a fare that has gone is no answer about it.
test("a fare that has gone ends a new order, and not one that was already sent", async () => {
  device(5_000);
  const order = { reconcileKey: "sale:gone", pickupSecret: "s", trip: { from: "PAD", to: "CDF" } as StoredTrip } satisfies Omit<PendingOrder, "savedAtIso">;
  const send = (reason: Error) => sendOrder(order, () => Promise.reject(reason), () => true).catch((error: unknown) => error);
  const gone = new ApiError(404, "no_such_fare", "No train at that time sells that fare");
  expect(await send(gone)).toBe(gone);
  expect(readPendingOrders()).toEqual([]);
  expect(await send(new TypeError("lost"))).toBeInstanceOf(OrderOpenError);
  expect(await send(gone)).toBeInstanceOf(OrderOpenError);
  expect(readPendingOrders().map(({ reconcileKey }) => reconcileKey)).toEqual(["sale:gone"]);
  await send(new ApiError(403, "forbidden", "Refused"));
  expect(readPendingOrders()).toEqual([]);
});
