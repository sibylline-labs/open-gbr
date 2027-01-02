import { describe, expect, test } from "bun:test";
import { APP, makeWorld, MINUTE, DAY, type World } from "./support/world.ts";

const [ADA, BOB, CLEO] = ["01JGBR0000000000000000000A", "01JGBR0000000000000000000B", "01JGBR0000000000000000000C"];
const CALLBACK = `${APP}/bought?from=gbr`;
const spa = { mode: "spa", name: "Cheap Trains", contactEmail: "ops@app.example", origins: [APP], redirectUris: [CALLBACK] } as const;
const order = {
  kind: "ticket",
  from: "PAD",
  fromName: "London Paddington",
  to: "CDF",
  toName: "Cardiff Central",
  date: "2027-01-12",
  departs: "09:18",
  arrives: "11:07",
  railcard: null,
  legs: [
    { from: "PAD", to: "SWI", farePence: 6500, ticketType: "SVR", tocCode: "GW" },
    { from: "SWI", to: "CDF", farePence: 4700, ticketType: "SVR", tocCode: "GW" },
  ],
} as const;

function value<A>(result: { readonly ok: true; readonly value: A } | { readonly ok: false; readonly code: string }): A {
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  return result.value;
}
const code = (result: { readonly ok: boolean; readonly code?: string }) => (result.ok ? "ok" : result.code);

async function active({ clients, mail, settle }: World): Promise<string> {
  const { clientId } = value(await clients.registerApp({ builder: ADA!, app: spa }));
  value(await clients.startContact({ builder: ADA!, clientId }));
  value(await clients.verifyContact({ builder: ADA!, clientId, code: mail.at(-1)!.subject.slice(0, 6) }));
  await settle();
  return clientId;
}

const wanted = (clientId: string, over: object = {}) => ({ clientId, passenger: BOB!, redirectUri: CALLBACK, maxPence: 11_200, order, ...over });
const opened = async ({ clients }: World, clientId: string) => value(await clients.openCheckout(wanted(clientId))).intentId;

describe("a purchase that an app asks for", () => {
  // admits: algorithmic: whose it is, the clock, whether it was used and whether the app still stands decide together.
  test("is spent once, in time, by its own passenger, while its app still stands", async () => {
    const world = makeWorld();
    const { clients, settle } = world;
    const clientId = await active(world);
    const intentId = await opened(world, clientId);
    const [mine, theirs] = [{ intentId, passenger: BOB! }, { intentId, passenger: CLEO! }];
    expect(value(await clients.checkoutView(mine))).toMatchObject({ kind: "ask", name: "Cheap Trains", returnsTo: APP, maxPence: 11_200, order });

    const nobodys = { ...mine, intentId: "01JGBR0000000000000000000Z" };
    for (const wrong of [theirs, nobodys]) {
      expect(code(await clients.checkoutView(wrong))).toBe("intent_not_found");
      expect(code(await clients.spendCheckout(wrong))).toBe("intent_not_found");
      expect(code(await clients.settleCheckout({ ...wrong, utn: "ZZABCDEFGH1" }))).toBe("intent_not_found");
    }
    expect(world.held(`intent:${nobodys.intentId}`)).toBe("[]");
    // Nothing is written down of a purchase that was never submitted.
    expect(code(await clients.settleCheckout({ ...mine, utn: "ZZABCDEFGH1" }))).toBe("intent_not_found");

    value(await clients.suspendApp({ clientId }));
    expect(value(await clients.checkoutView(mine))).toEqual({ kind: "closed", reason: "app_not_active", back: null });
    expect(code(await clients.spendCheckout(mine))).toBe("app_not_active");
    value(await clients.reinstateApp({ clientId }));

    expect(value(await clients.spendCheckout(mine))).toEqual({ clientId, maxPence: 11_200, order } as never);
    expect(code(await clients.spendCheckout(mine))).toBe("intent_used");
    expect(value(await clients.checkoutView(mine))).toEqual({ kind: "closed", reason: "used", back: null });

    const late = await opened(world, clientId);
    await settle(10 * MINUTE);
    expect(value(await clients.checkoutView({ ...mine, intentId: late }))).toMatchObject({ reason: "expired" });
    expect(code(await clients.spendCheckout({ ...mine, intentId: late }))).toBe("intent_expired");
  });

  // admits: algorithmic: the way back is built from two values and an address that may hold a query, and may stop being the app's.
  test("leads back to the address it was opened with, once it went through", async () => {
    const world = makeWorld();
    const { clients, settle } = world;
    const clientId = await active(world);
    const mine = { intentId: await opened(world, clientId), passenger: BOB! };
    value(await clients.spendCheckout(mine));
    value(await clients.settleCheckout({ ...mine, utn: "ZZABCDEFGH1" }));
    value(await clients.settleCheckout({ ...mine, utn: "ZZOTHEROTH2" }));
    const back = `${CALLBACK}&intent=${mine.intentId}&utn=ZZABCDEFGH1`;
    expect(value(await clients.checkoutView(mine))).toEqual({ kind: "closed", reason: "settled", back });
    value(await clients.updateApp({ builder: ADA!, clientId, app: { ...spa, redirectUris: [`${APP}/elsewhere`] } }));
    expect(value(await clients.checkoutView(mine))).toEqual({ kind: "closed", reason: "settled", back: null });

    expect(world.held(`intent:${mine.intentId}`)).toContain("ZZABCDEFGH1");
    await settle(DAY + 10 * MINUTE);
    expect(world.held(`intent:${mine.intentId}`)).not.toContain("ZZABCDEFGH1");
  });

  // admits: algorithmic: the address is matched whole against the app's own list, as it stands now.
  test("is kept only for an active app, and only for an address it registered", async () => {
    const world = makeWorld();
    const { clients } = world;
    const clientId = await active(world);
    for (const redirectUri of [`${APP}/bought`, `${CALLBACK}&more=1`, "https://evil.example/bought?from=gbr"]) {
      expect(code(await clients.openCheckout(wanted(clientId, { redirectUri })))).toBe("redirect_not_registered");
    }
    value(await clients.suspendApp({ clientId }));
    expect(code(await clients.openCheckout(wanted(clientId)))).toBe("app_not_active");
    expect(code(await clients.openCheckout(wanted(CLEO!)))).toBe("app_not_active");
    expect(world.names().filter((name) => name.startsWith("intent:"))).toEqual([]);
  });

  // admits: algorithmic: order-key binding is write-once with a mismatch refusal, foreign intents stay indistinguishable from missing ones, and refunded intents check live app standing.
  test("binds one order key once, closes on refund without losing standing checks, and treats repeats as no-ops", async () => {
    const world = makeWorld();
    const { clients, settle } = world;
    const clientId = await active(world);
    const mine = { intentId: await opened(world, clientId), passenger: BOB! };
    const theirs = { intentId: mine.intentId, passenger: CLEO! };
    const nobodys = { intentId: "01JGBR0000000000000000000Z", passenger: BOB! };
    const keyA = "sale:aaaaaaaaaaaaaaaa:PAD-CDF:11200:single";
    const keyB = "sale:bbbbbbbbbbbbbbbb:PAD-CDF:11200:single";

    for (const wrong of [theirs, nobodys]) {
      expect(code(await clients.recordCheckoutOrder({ ...wrong, reconcileKey: keyA }))).toBe("intent_not_found");
      expect(code(await clients.checkoutOrder(wrong))).toBe("intent_not_found");
      expect(code(await clients.refundCheckout(wrong))).toBe("intent_not_found");
    }
    // Open intents cannot bind an order key or be refunded.
    expect(code(await clients.recordCheckoutOrder({ ...mine, reconcileKey: keyA }))).toBe("intent_not_found");
    expect(code(await clients.refundCheckout(mine))).toBe("intent_not_found");

    value(await clients.spendCheckout(mine));
    expect(value(await clients.checkoutOrder(mine))).toEqual({ status: "spent", reconcileKey: null });
    value(await clients.recordCheckoutOrder({ ...mine, reconcileKey: keyA }));
    value(await clients.recordCheckoutOrder({ ...mine, reconcileKey: keyA }));
    expect(code(await clients.recordCheckoutOrder({ ...mine, reconcileKey: keyB }))).toBe("intent_used");
    expect(value(await clients.checkoutOrder(mine))).toEqual({ status: "spent", reconcileKey: keyA });

    // Refund transitions spent -> refunded; repeats and a late settle leave it refunded.
    value(await clients.refundCheckout(mine));
    value(await clients.refundCheckout(mine));
    value(await clients.settleCheckout({ ...mine, utn: "ZZABCDEFGH1" }));
    const back = `${CALLBACK}&intent=${mine.intentId}&status=refunded`;
    expect(value(await clients.checkoutView(mine))).toEqual({ kind: "closed", reason: "refunded", back });

    value(await clients.suspendApp({ clientId }));
    expect(value(await clients.checkoutView(mine))).toEqual({ kind: "closed", reason: "refunded", back: null });
    value(await clients.reinstateApp({ clientId }));

    // A settled intent ignores a late refund.
    const second = { intentId: await opened(world, clientId), passenger: BOB! };
    value(await clients.spendCheckout(second));
    value(await clients.settleCheckout({ ...second, utn: "ZZABCDEFGH2" }));
    value(await clients.refundCheckout(second));
    expect(value(await clients.checkoutView(second))).toEqual({
      kind: "closed",
      reason: "settled",
      back: `${CALLBACK}&intent=${second.intentId}&utn=ZZABCDEFGH2`,
    });

    await settle(DAY + 10 * MINUTE);
    expect(world.held(`intent:${mine.intentId}`)).not.toContain(keyA);
  });

  // admits: boundary-io: checkout names are shown to passengers and must refuse control characters even when one is the only non-whitespace character.
  test("refuses control characters and whitespace-only names while accepting ordinary names", async () => {
    const world = makeWorld();
    const { clients } = world;
    const clientId = await active(world);
    const [firstLeg, ...restLegs] = order.legs;
    const rejected = ["\u0000", "\u001B", "\u0085", " \u0000 ", " \u001B ", " \u0085 ", "a\u0000b", "a\u001Bb", "a\u0085b", "   "];
    for (const bad of rejected) {
      expect(code(await clients.openCheckout(wanted(clientId, { order: { ...order, fromName: bad } })))).toBe("invalid_rpc_input");
      expect(code(await clients.openCheckout(wanted(clientId, { order: { ...order, toName: bad } })))).toBe("invalid_rpc_input");
      expect(
        code(
          await clients.openCheckout(
            wanted(clientId, { order: { ...order, legs: [{ ...firstLeg, ticketType: bad }, ...restLegs] } }),
          ),
        ),
      ).toBe("invalid_rpc_input");
    }
    expect(
      (
        await clients.openCheckout(
          wanted(clientId, {
            order: {
              ...order,
              fromName: "London Paddington",
              toName: "Caerdydd Canolog",
              legs: [{ ...firstLeg, ticketType: "SVR" }, ...restLegs],
            },
          }),
        )
      ).ok,
    ).toBe(true);
  });
});
