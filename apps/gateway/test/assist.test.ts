import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { makeRealTisHarness } from "./support/tis.ts";
import type { AccountsBinding } from "../../accounts/src/contract.ts";

const { createGatewayFetch } = await import("../src/index.ts");

const BEARER = `gbr_01JGBR00000000000000000000_${"s".repeat(43)}`;
const DAY = "2027-01-20";
const ASK = {
  leg: "outward",
  date: DAY,
  trains: [{ from: "PAD", to: "CDF", operator: "GW", departs: "09:30" }],
  needs: { wheelchair: true, rampNeeded: true, visualAid: false, hearingAid: false },
  notes: "By the lift",
};

beforeAll(() => void setSystemTime(new Date("2027-01-12T09:00:00Z")));
afterAll(() => void setSystemTime());

/** Two tickets the real ledger sold, the first of them saved in the vault of whoever holds `BEARER`. */
async function station() {
  const { tis, ledger } = makeRealTisHarness();
  const sell = async (sequence9: string) =>
    (
      await ledger.issueTicket({
        quote: {
          reconcileKey: `sale-${sequence9}`,
          sequence9,
          couponType: "single",
          validDate: DAY,
          fulfilmentMethod: "eticket",
          retailerId: "r",
          isReturnTicket: false,
          delayRepayScheme: "dr15",
          legs: [{ originCrs: "PAD", destinationCrs: "CDF", farePence: 6020, ticketType: "SDS", tocShares: [{ tocCode: "GW", weight: 1 }] }],
        },
        mandate: { mandateId: "m", maxPence: 9_000, allowedOriginCrs: "PAD", allowedDestinationCrs: "CDF" },
      })
    ).barcode.payload;
  const [saved, other] = [await sell("SAVED0001"), await sell("OTHER0001")];
  const accounts = {
    tickets: async () => ({ ok: true, value: [{ utn: "ZZSAVED0001", barcode233: saved }] }),
  } as unknown as AccountsBinding;
  const gateway = createGatewayFetch();
  const env = { SESSION_SIGNING_KEY: "test-gateway-session-signing-key-32bytes-min", TIS: tis, ACCOUNTS: accounts };
  const ask = async (path: string, init: { ticket?: string; bearer?: string; body?: unknown } = {}) => {
    const response = await gateway(
      new Request(`https://gateway${path}`, {
        method: init.body === undefined ? "GET" : "POST",
        headers: {
          "content-type": "application/json",
          ...(init.ticket ? { "x-rail-ticket": init.ticket } : {}),
          ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
      env,
    );
    return { status: response.status, body: (await response.json()) as any };
  };
  const tool = async (name: string, args: unknown, bearer?: string) => {
    const { body } = await ask("/mcp", {
      ...(bearer ? { bearer } : {}),
      body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    });
    return body.error ?? body.result.structuredContent;
  };
  return { ask, tool, saved, other, ledger };
}

describe("Passenger Assist at the gateway", () => {
  // admits: integration: a guest's barcode has to open its own ticket through the route, the ticketing entrypoint and the ledger, and no other.
  test("lets a guest with the barcode ask, read, change and cancel, and nobody else", async () => {
    const { ask, saved, other, ledger } = await station();
    const made = await ask("/v1/assist", { ticket: other, body: ASK });
    expect([made.status, made.body.data.status, made.body.data.utn]).toEqual([200, "submitted", "ZZOTHER0001"]);
    const at = `/v1/assist/${made.body.data.requestId}`;

    for (const ticket of [undefined, "ZZOTHER0001", saved, `${other.slice(0, -1)}${other.endsWith("A") ? "B" : "A"}`]) {
      const held = ticket === undefined ? {} : { ticket };
      expect((await ask(at, held)).status).toBeGreaterThanOrEqual(400);
      expect((await ask(`${at}/cancel`, { ...held, body: {} })).status).toBeGreaterThanOrEqual(400);
    }
    const { leg: _leg, ...change } = { ...ASK, notes: "By the taxi rank" };
    expect((await ask(`${at}/amend`, { ticket: other, body: change })).body.data).toMatchObject({ status: "amended", notes: "By the taxi rank" });
    expect((await ask(`${at}/cancel`, { ticket: other, body: {} })).body.data).toMatchObject({ status: "cancelled", notes: "" });
    expect((await ask(at, { ticket: other })).body.data.status).toBe("cancelled");
    expect((await ask("/v1/assist", { ticket: other })).body.data).toHaveLength(1);

    const mandate = { mandateId: "m-refund", maxPence: 9_000, ticketUtn: "ZZOTHER0001" };
    await ledger.refundTicket({ refundReconcileKey: "r-1", utn: "ZZOTHER0001", circumstance: "disruption", mandate });
    expect((await ask(at, { ticket: other })).status).toBe(409);
  });

  // admits: integration: a ticket's number opens it only through a session whose vault holds that ticket.
  test("lets a signed-in passenger use the number of a ticket they hold", async () => {
    const { ask } = await station();
    expect((await ask("/v1/assist", { ticket: "ZZSAVED0001", bearer: BEARER, body: ASK })).body.data.utn).toBe("ZZSAVED0001");
    const refused = await ask("/v1/assist", { ticket: "ZZOTHER0001", bearer: BEARER, body: ASK });
    expect([refused.status, refused.body.code]).toEqual([404, "assist_ticket_unknown"]);
    expect((await ask("/v1/assist", { ticket: "ZZSAVED0001", body: ASK })).body.code).toBe("unauthenticated");
  });

  // admits: integration: an agent's two tools reach the same request, and have to be told what silence entitles the passenger to.
  test("serves the same over MCP, with the passenger's rights when nobody answers", async () => {
    const { tool, other } = await station();
    setSystemTime(new Date("2027-01-20T08:00:00Z"));
    const unknown = { ...ASK, trains: [{ ...ASK.trains[0], operator: "ZZ" }] };
    const made = await tool("rail_request_assist", { barcode233: other, ...unknown });
    expect(made).toMatchObject({ status: "submitted", utn: "ZZOTHER0001" });
    const read = await tool("rail_get_assist_status", { barcode233: other, requestId: made.requestId });
    expect(read.requests).toMatchObject([{ status: "pending_timeout", turnUpAndGo: expect.stringContaining("turn up and go") }]);
    setSystemTime(new Date("2027-01-12T09:00:00Z"));

    expect(await tool("rail_request_assist", { utn: "ZZSAVED0001", ...ASK }, BEARER)).toMatchObject({ utn: "ZZSAVED0001" });
    expect((await tool("rail_request_assist", { utn: "ZZSAVED0001", ...ASK })).error.code).toBe("unauthenticated");
    expect((await tool("rail_request_assist", { barcode233: other, ...ASK, email: "ada@example.com" })).code).toBe(-32602);
  });

  // admits: boundary-io: a key nobody declared, at any depth, and a day no calendar holds have to stop at the door.
  test("refuses an undeclared key and an impossible date, on an ask and on a change", async () => {
    const { ask, tool, other } = await station();
    const made = await ask("/v1/assist", { ticket: other, body: ASK });
    const at = `/v1/assist/${made.body.data.requestId}`;
    const { leg: _leg, ...change } = ASK;
    const wrong = [
      { email: "ada@example.com" },
      { needs: { ...ASK.needs, name: "Ada" } },
      { trains: [{ ...ASK.trains[0], phone: "07700900000" }] },
      { date: "2027-13-01" },
      { date: "2027-02-31" },
    ];
    for (const over of wrong) {
      expect((await ask("/v1/assist", { ticket: other, body: { ...ASK, ...over } })).status).toBe(400);
      expect((await ask(`${at}/amend`, { ticket: other, body: { ...change, ...over } })).status).toBe(400);
    }
    expect((await ask(`${at}/cancel`, { ticket: other, body: { email: "ada@example.com" } })).status).toBe(400);
    expect((await ask(at, { ticket: other })).body.data.status).not.toBe("cancelled");
    // Two proofs could name two tickets, and one of them would be ignored.
    expect((await tool("rail_get_assist_status", { barcode233: other, utn: "ZZSAVED0001" })).error.code).toBe("bad_request");
  });
});
