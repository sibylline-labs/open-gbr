import { afterEach, expect, test } from "bun:test";
import { pence } from "@open-gbr/rail-core";
import type { Passenger } from "../src/lib/account.ts";
import { ApiError } from "../src/lib/api.ts";
import { settleIssuedOrder } from "../src/lib/order-recovery.ts";
import { issueScope, signMandate } from "../src/lib/mandate-signer.ts";
import { OrderOpenError, orderTokens, type PendingOrder, readPendingOrders, sendOrder, toWalletTicket } from "../src/lib/orders.ts";
import { hasOfflineTicket, saveOfflineTicket, type StoredTrip, type WalletTicket } from "../src/lib/pwa-wallet.ts";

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

const passengerFor = (id: Passenger["userId"]): Passenger => ({
  userId: id,
  onReplaced: async () => undefined,
  onSend: () => undefined,
});

const seedOrder = (order: PendingOrder) =>
  window.localStorage.setItem("open-gbr:pending-orders:v1", JSON.stringify([order]));

// admits: boundary-io: Slide 11 settlement guards interact with real localStorage quota failure, vault sync completion, and third-party checkout intent recovery.
test("settleIssuedOrder preserves intentId recoverCheckout, replaces/ticketsComplete, storage-full, and null-ticket guards", async () => {
  const userId = "01JGBR00000000000000000001" as Passenger["userId"];
  const trip = { from: "PAD", to: "CDF", date: "2027-01-13", departure: "10:00", arrival: "11:48" } as StoredTrip;
  const collected = { utn: "ZZNEW123456", barcode233: "0".repeat(233), totalPence: pence(6_020) };
  const saved: WalletTicket[] = [];
  const saveTicket = async (ticket: WalletTicket) => {
    saved.push(ticket);
    await saveOfflineTicket(ticket);
  };

  // 1. Storage full: ticket fails to persist offline -> order is NOT forgotten and old ticket is NOT marked ended.
  device(400);
  const fullOrder: PendingOrder = {
    reconcileKey: "sale:storagefull00000000000000",
    pickupSecret: "s".repeat(43),
    savedAtIso: new Date().toISOString(),
    trip,
    replaces: "ZZOLD123456",
  };
  seedOrder(fullOrder);
  const fullRes = await settleIssuedOrder(fullOrder, collected, {
    saveTicket,
    tickets: [{ utn: "ZZOLD123456", corridorLabel: "PAD -> CDF", fareDisplay: "£60.20", watermark: "", payloadHex: "1".repeat(233), savedAtIso: "" }],
    ticketsComplete: true,
    passengerFor,
    account: { userId },
    accountFailed: false,
  });
  expect(fullRes).toEqual({ outcome: "storage_full", utn: "ZZNEW123456" });
  expect(readPendingOrders()).toHaveLength(1);
  expect(saved.some((t) => t.utn === "ZZOLD123456")).toBe(false);

  // 2. Replaced ticket not yet loaded (!ticketsComplete): order is NOT forgotten so the replaced vault ticket is not left live.
  device(20_000);
  saved.length = 0;
  const replaceOrder: PendingOrder = {
    reconcileKey: "change:awaiting00000000000000",
    pickupSecret: "s".repeat(43),
    savedAtIso: new Date().toISOString(),
    trip,
    replaces: "ZZOLD123456",
  };
  seedOrder(replaceOrder);
  const awaitingRes = await settleIssuedOrder(replaceOrder, collected, {
    saveTicket,
    tickets: [],
    ticketsComplete: false,
    passengerFor,
    account: { userId },
    accountFailed: false,
  });
  expect(awaitingRes).toEqual({ outcome: "awaiting_tickets", utn: "ZZNEW123456" });
  expect(readPendingOrders()).toHaveLength(1);

  // 3. Third-party checkout intentId: requires signed-in terminal recoverCheckout before forgetting order.
  const intentOrder: PendingOrder = {
    reconcileKey: "sale:intentorder0000000000000",
    pickupSecret: "p".repeat(43),
    savedAtIso: new Date().toISOString(),
    trip,
    intentId: "01JGBR0000000000000000000A",
  };
  seedOrder(intentOrder);
  const signedOutRes = await settleIssuedOrder(intentOrder, collected, {
    saveTicket,
    tickets: [],
    ticketsComplete: true,
    passengerFor,
    account: null,
    accountFailed: false,
  });
  expect(signedOutRes).toEqual({ outcome: "needs_sign_in", utn: "ZZNEW123456" });
  expect(readPendingOrders()).toHaveLength(1);

  const recoveredCalls: (readonly [string, string])[] = [];
  const nonTerminalRes = await settleIssuedOrder(intentOrder, collected, {
    saveTicket,
    tickets: [],
    ticketsComplete: true,
    passengerFor,
    account: { userId },
    accountFailed: false,
    recover: async (_p, intent, secret) => {
      recoveredCalls.push([intent, secret]);
      return { kind: "ask" } as never;
    },
  });
  expect(nonTerminalRes).toEqual({ outcome: "intent_unsettled", utn: "ZZNEW123456" });
  expect(recoveredCalls).toEqual([["01JGBR0000000000000000000A", "p".repeat(43)]]);
  expect(readPendingOrders()).toHaveLength(1);

  const settledRes = await settleIssuedOrder(intentOrder, collected, {
    saveTicket,
    tickets: [],
    ticketsComplete: true,
    passengerFor,
    account: { userId },
    accountFailed: false,
    recover: async () => ({ kind: "closed", reason: "settled" }) as never,
  });
  expect(settledRes).toEqual({ outcome: "settled", utn: "ZZNEW123456" });
  expect(readPendingOrders()).toHaveLength(0);

  // 4. Null ticket (e.g. already refunded/changed on another device): still runs intentId recovery before forgetting and returns utn: null.
  seedOrder(intentOrder);
  const nullTicketRes = await settleIssuedOrder(intentOrder, null, {
    saveTicket,
    tickets: [],
    ticketsComplete: true,
    passengerFor,
    account: { userId },
    accountFailed: false,
    recover: async () => ({ kind: "closed", reason: "settled" }) as never,
  });
  expect(nullTicketRes).toEqual({ outcome: "settled", utn: null });
  expect(readPendingOrders()).toHaveLength(0);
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

// admits: boundary-io: verifies orderTokens produces distinct reconcile keys per passengerIndex matching gateway and toWalletTicket preserves returnBarcode233 on Slide 11 collection.
test("orderTokens produces distinct reconcile keys per passengerIndex and preserves returnBarcode233 on collection", async () => {
  Reflect.set(globalThis, "window", { location: { hostname: "opengbr.test", origin: "https://opengbr.test" } });
  const mandate = await signMandate("test", issueScope(["PAD-CDF"], pence(6_020)), 3);
  const base = { from: "PAD", to: "CDF", farePence: pence(6_020), couponType: "return" as const };
  const slot0 = await orderTokens(mandate, { ...base, passengerIndex: 0 });
  const slot1 = await orderTokens(mandate, { ...base, passengerIndex: 1 });
  expect(slot0.reconcileKey).not.toBe(slot1.reconcileKey);
  expect(slot0.pickupSecret).not.toBe(slot1.pickupSecret);

  const pending: PendingOrder = {
    ...slot0,
    savedAtIso: "2027-01-02T10:00:00.000Z",
    trip: { from: "PAD", to: "CDF", farePence: pence(6_020), couponType: "return", passengerIndex: 0 } as StoredTrip,
  };
  const walletTicket = toWalletTicket(pending, {
    utn: "ZZ123456789",
    barcode233: "A".repeat(233),
    returnBarcode233: "B".repeat(233),
    totalPence: pence(6_020),
  });
  expect(walletTicket.payloadHex).toBe("A".repeat(233));
  expect(walletTicket.returnPayloadHex).toBe("B".repeat(233));
});
