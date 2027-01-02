import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import type { AccountsBinding } from "../../accounts/src/contract.ts";

// Loaded after the preload has registered its stub: static imports would resolve first.
const { makeChatRoutes } = await import("../src/chat.ts");
const { clients } = await import("../src/clients.ts");

const BEARER = `gbr_01JGBR00000000000000000000_${"s".repeat(43)}`;
const USER = "01JGBR00000000000000000000";
const SECRETS = ["lovelace@example.com", "barcode-of-the-ticket", "a note to the guard", "a name on the ticket", USER];
const TURN = { sessionId: "3f0c8f6e-2b0a-4a53-9d0e-5a1f6a1f0c11", messages: [{ role: "user", content: "Trains to Cardiff?" }] };

const railcard = (code: string, expiresOn: string | null, isDefault = false) => ({ code, label: "", expiresOn, isDefault });
const NOTES = JSON.stringify({ trip: { couponType: "single", passengerName: "a name on the ticket" } });
const VAULT: Readonly<Record<string, unknown>> = {
  account: { userId: USER, email: SECRETS[0], passkeys: [] },
  railcards: [railcard("SRN", "2020-01-01"), railcard("2TR", null), railcard("YNG", "2999-01-01", true)],
  tickets: [{ utn: "ZZ123456789", originCrs: "PAD", destCrs: "CDF", travelDate: "2027-01-12", farePence: 6_020, barcode233: SECRETS[1], meta: NOTES }],
  assistProfile: { wheelchair: true, rampNeeded: false, visualAid: false, hearingAid: false, notes: SECRETS[2] },
  delayRepay: { scheme: "dr30", autoClaim: false, payout: "rail_voucher" },
};

/** The route over a vault that answers, or fails one call with `refusal`, and a chat Worker that keeps what it is sent. */
function gateway({ allow = 9, limited = true, bound = true, refusal = {} as Record<string, object> } = {}) {
  const sent: { readonly body: any; readonly requestId: string | null }[] = [];
  let asked = 0;
  const vault = new Proxy({} as AccountsBinding, {
    get: (_target, method) => async () => refusal[String(method)] ?? { ok: true, value: VAULT[String(method)] },
  });
  const route = makeChatRoutes({
    env: limited ? { CHAT_LIMIT: { limit: async () => ({ success: (asked += 1) <= allow }) } } : {},
    clients: {
      accounts: clients.accounts({ ACCOUNTS: vault }),
      chat: bound
        ? {
            fetch: async (request) => {
              sent.push({ body: await request.json(), requestId: request.headers.get("x-request-id") });
              return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
            },
          }
        : undefined,
    },
  });
  const ask = (body: unknown = TURN, bearer?: string) =>
    route(
      new Request("https://gateway/v1/chat/stream", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
        body: JSON.stringify(body),
      }),
    );
  return { ask, sent };
}
const failure = (status: number, code: string) => ({ ok: false, status, code, error: code, message: code });

describe("the concierge's route", () => {
  // admits: integration: who a passenger is may come from their vault alone, and five fields of it must not go on.
  test("takes the passenger from the vault and nothing from the body", async () => {
    const door = gateway();
    const claimed = { userId: "someone-else", accountKey: "f".repeat(64), passenger: { railcards: ["SRN"] }, passengerContext: { railcards: ["SRN"] } };
    expect((await door.ask({ ...TURN, ...claimed }, BEARER)).status).toBe(200);
    const [{ body, requestId }] = door.sent as [(typeof door.sent)[number]];
    expect(body).toEqual({
      sessionKey: expect.stringMatching(/^[0-9a-f]{64}$/),
      accountKey: expect.stringMatching(/^[0-9a-f]{64}$/),
      passenger: {
        railcards: ["YNG", "2TR"],
        tickets: [{ utn: "ZZ123456789", from: "PAD", to: "CDF", travelDate: "2027-01-12", farePence: 6_020, isReturn: false }],
        delayRepayScheme: "dr30",
        assist: { wheelchair: true, rampNeeded: false, visualAid: false, hearingAid: false },
      },
      messages: TURN.messages,
    });
    expect(body.accountKey).not.toBe(claimed.accountKey);
    expect(requestId).toMatch(/^req_/);
    for (const secret of SECRETS) expect(JSON.stringify(body)).not.toContain(secret);

    // A return, and notes that say nothing, are both paid by the leg, which never promises too much.
    for (const meta of [NOTES.replace("single", "return"), "{}", "not JSON"]) {
      const held = gateway({ refusal: { tickets: { ok: true, value: [{ ...(VAULT["tickets"] as object[])[0], meta }] } } });
      await held.ask(TURN, BEARER);
      expect(held.sent[0]!.body.passenger.tickets).toMatchObject([{ isReturn: true }]);
    }

    // A guest who names a passenger's conversation does not share its budget.
    await door.ask({ ...TURN, ...claimed });
    expect(door.sent[1]!.body).toEqual({ sessionKey: expect.any(String), accountKey: null, passenger: null, messages: TURN.messages });
    expect(door.sent[1]!.body.sessionKey).not.toBe(body.sessionKey);
  });

  // admits: integration: treating an outage as a guest would take the account's daily cap off it.
  test("makes a guest of an ended session, and refuses when the vault cannot be read", async () => {
    const ended = gateway({ refusal: { account: failure(401, "unauthenticated") } });
    expect((await ended.ask(TURN, BEARER)).status).toBe(200);
    expect(ended.sent[0]!.body).toMatchObject({ accountKey: null, passenger: null });
    for (const method of ["account", "railcards", "tickets", "assistProfile", "delayRepay"]) {
      const down = gateway({ refusal: { [method]: failure(503, "unavailable") } });
      expect((await down.ask(TURN, BEARER)).status).toBe(503);
      expect(down.sent).toEqual([]);
    }
  });

  // admits: boundary-io: a missing limiter or Worker must refuse, and not let turns through uncounted.
  test("refuses over the limit, without a limiter, and without the Worker", async () => {
    const door = gateway({ allow: 1 });
    expect([(await door.ask()).status, (await door.ask()).status]).toEqual([200, 429]);
    expect((await gateway({ limited: false }).ask()).status).toBe(503);
    expect(await (await gateway({ bound: false }).ask()).json()).toMatchObject({ status: 503, code: "chat_unavailable" });
  });
});
