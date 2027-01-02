import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { orderPickupHash, orderPickupSecret } from "../../packages/rail-core/src/index.ts";
import { softPasskey } from "../../apps/accounts/test/support/passkey.ts";
import { startTopology, type TopologyHandle } from "../../scripts/e2e/harness.ts";
import { OPERATOR_TOKEN } from "./support/site.ts";

const ATTESTATION = "open-gbr-e2e-tis-attestation-key-32b";
const SITE = { origin: "http://localhost:3000", rpId: "localhost" };
const QUEUE = "/v1/operator/recovery";
const LEDGER = "org:org_01JGBR00000000000000000000";
const TRAIN = { trainKey: "GW:2027-01-12:09:18:PAD-CDF", seats: 1 };

/** Collects the orders that are written to storage here. */
const PICKUP = "p".repeat(43);

const resolve = (key: string) => `${QUEUE}/${encodeURIComponent(key)}/resolve`;

/** An order as the ledger stores it. One that asks for more seats than a train has can never be sold. */
const stored = (id: string, seats = 1) => {
  const reconcileKey = `sale:e2e-recovery-order-${id}`;
  const utn = `ZZ${id}`;
  const holdId = `rars2:${id}`;
  const farePence = 6020;
  const line = { tocCode: "GW", amountPence: farePence, utn, entryKind: "ticket_sale" };
  return {
    reconcileKey,
    keyPayload: JSON.stringify({ utn, originCrs: "PAD", destinationCrs: "CDF", holdId, farePence }),
    payload: JSON.stringify({
      kind: "ticket_issue",
      request: {
        quote: {
          reconcileKey,
          sequence9: id,
          couponType: "single",
          validDate: "2027-01-12",
          fulfilmentMethod: "eticket",
          retailerId: "open-gbr-gateway",
          isReturnTicket: false,
          delayRepayScheme: "dr15",
          legs: [{ originCrs: "PAD", destinationCrs: "CDF", farePence, ticketType: "SDS", tocShares: [{ tocCode: "GW", weight: 1 }] }],
          seatReservation: { ...TRAIN, holdId, seats },
        },
        mandate: { mandateId: "m", maxPence: 20_000, allowedOriginCrs: "PAD", allowedDestinationCrs: "CDF" },
      },
      lines: [
        { ...line, postingId: `${reconcileKey}:debit:passenger`, account: "passenger:cash", tocCode: "ZZ", side: "debit" },
        { ...line, postingId: `${reconcileKey}:credit:GW`, account: "toc:GW:revenue", side: "credit" },
      ],
    }),
  };
};

describe("orders that were cut off, in workerd", () => {
  let topology: TopologyHandle;

  beforeAll(async () => {
    topology = await startTopology({
      workers: [
        { appDir: "apps/web" },
        {
          appDir: "apps/gateway",
          vars: { PASSKEY_RP_ID: SITE.rpId, PASSKEY_ORIGIN: SITE.origin },
          secrets: { SESSION_SIGNING_KEY: "open-gbr-e2e-session-signing-key-32b", OPERATOR_ADMIN_TOKEN: OPERATOR_TOKEN, TIS_ATTESTATION_KEY: ATTESTATION },
        },
        { appDir: "apps/journey" },
        { appDir: "apps/darwin-ingest", secrets: { TIS_ATTESTATION_KEY: ATTESTATION } },
        { appDir: "apps/tis", vars: { HERA_LOCAL_WORKERD: "1" }, secrets: { TIS_ATTESTATION_KEY: ATTESTATION } },
      ],
    });
  });
  afterAll(() => topology.dispose());

  const sql = async (query: string) =>
    (await topology.miniflare.unsafeGetDurableObjectStorage("open-gbr-tis", "TisLedger", { name: LEDGER })).exec(query);
  /** Leaves an order as a Durable Object that died would. */
  const leave = async ({ reconcileKey, keyPayload, payload }: ReturnType<typeof stored>, status: string, attempts: number, due: number | null) => {
    await sql(`INSERT INTO tis_reconcile_keys VALUES ('${reconcileKey}', 'ticket_issue', 6020, 'pending', '${keyPayload}', 0)`);
    await sql(`INSERT INTO tis_recovery_cases
      (reconcile_key, kind, status, attempt_count, next_retry_at_ms, payload_json, pickup_hash, created_at, updated_at)
      VALUES ('${reconcileKey}', 'ticket_issue', '${status}', ${attempts}, ${due}, '${payload}', '${await orderPickupHash(PICKUP)}', 0, 0)`);
    return reconcileKey;
  };
  const buy = async () => {
    const passkey = await softPasskey(SITE);
    const now = Math.floor(Date.now() / 1000);
    const mandate = await passkey.prove({
      request_id: `req_${crypto.randomUUID()}`,
      iat: now - 30,
      exp: now + 600,
      max_depth: 0,
      max_uses: 1,
      scopes: ["mandate:rail:ticket_issue?crs_route=PAD-CDF&max_pence=20000"],
      principal: { _tag: "member", member_id: "open_gbr_passenger" },
    });
    const reply = await fetch(`${topology.url}/api/tickets/issue`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: "PAD", to: "CDF", date: "2027-01-12", mandate }),
    });
    return { status: reply.status, body: (await reply.json()) as any, mandate };
  };
  const collect = async (reconcileKey: string, pickupSecret: string) => {
    const reply = await fetch(`${topology.url}/api/orders/pickup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reconcileKey, pickupSecret }),
    });
    const body = (await reply.json()) as any;
    return { http: reply.status, cache: reply.headers.get("cache-control"), ...(body.data ?? { code: body.code }) };
  };
  const status = async (key: string) => {
    const reply = await fetch(`${topology.url}/api/orders/${encodeURIComponent(key)}/status`);
    const body = (await reply.json()) as any;
    return { http: reply.status, cache: reply.headers.get("cache-control"), ...(body.data ?? { status: body.code }) };
  };
  const reaches = async (key: string, wanted: string) => {
    for (const until = Date.now() + 20_000; Date.now() < until; await Bun.sleep(1_000)) {
      if ((await status(key)).status === wanted) return;
    }
    throw new Error(`${key} is ${(await status(key)).status}, not ${wanted}`);
  };
  const operator = async (path: string, token: string | null = OPERATOR_TOKEN, body?: unknown) => {
    const reply = await topology.route("open-gbr-gateway", path, {
      method: body === undefined ? "GET" : "POST",
      headers: { origin: "https://other.example", "content-type": "application/json", ...(token === null ? {} : { authorization: `Bearer ${token}` }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const cors = [...reply.headers.keys()].filter((name) => name.startsWith("access-control-"));
    const answer = (await reply.json()) as any;
    return { status: reply.status, cors, code: answer.code as string | undefined, data: answer.data };
  };

  // admits: integration: only the built Workers have a real alarm, real storage and the whole way from the page to the ledger.
  test("the alarm finishes one, gives up on another, and an operator settles the rest", async () => {
    const first = await buy();
    expect(first.status).toBe(200);
    const { reconcileKey, eticket } = first.body.data;
    expect(await status(reconcileKey)).toEqual({ http: 200, cache: "private, no-store", reconcileKey, status: "issued", updatedAt: expect.any(String) });
    expect(await collect(reconcileKey, PICKUP)).toMatchObject({ http: 404, code: "order_not_found" });
    const pickupSecret = await orderPickupSecret(first.mandate, reconcileKey);
    expect(await collect(reconcileKey, pickupSecret)).toMatchObject({ http: 200, cache: "private, no-store", ticket: { barcode233: eticket.barcode233 } });
    expect(await status("sale:nobody-has-this-order")).toMatchObject({ http: 404, status: "order_not_found" });
    expect(await operator(`/v1/orders/${encodeURIComponent(reconcileKey)}/status`, null)).toMatchObject({ status: 401, cors: [] });
    expect(await operator("/v1/orders/pickup", null, { reconcileKey, pickupSecret })).toMatchObject({ status: 401, cors: [] });

    const cutOff = await leave(stored("E2E000001"), "pending", 0, 1);
    const hopeless = await leave(stored("E2E000002", 99), "reconciling", 2, 1);
    const waiting = await leave(stored("E2E000003"), "needs_review", 3, null);
    expect((await status(cutOff)).status).toBe("pending");
    // Any sale sets the alarm, and one wake does everything that is due.
    await buy();
    await Promise.all([reaches(cutOff, "issued"), reaches(hopeless, "needs_review")]);
    expect((await collect(cutOff, PICKUP)).ticket.utn).toBe("ZZE2E000001");
    expect(await sql("SELECT COUNT(*) AS n FROM tis_tickets")).toEqual([{ n: 3 }]);

    const decision = { action: "safe_retry", note: "The railway confirmed the seat" };
    for (const [token, refused] of [[null, 401], ["x".repeat(40), 403], [OPERATOR_TOKEN.slice(0, 31), 403]] as const) {
      expect(await operator(QUEUE, token)).toMatchObject({ status: refused, cors: [] });
      expect(await operator(resolve(waiting), token, decision)).toMatchObject({ status: refused, cors: [] });
    }
    const queue = await operator(QUEUE);
    expect(queue).toMatchObject({ status: 200, cors: [], data: { waiting: 2 } });
    expect(queue.data.orders.map((order: { reconcileKey: string }) => order.reconcileKey).toSorted()).toEqual([hopeless, waiting].toSorted());

    for (const odd of [{ action: "erase", note: "x" }, { action: "safe_retry" }, { ...decision, note: " " }, { ...decision, pence: 1 }]) {
      expect((await operator(resolve(waiting), OPERATOR_TOKEN, odd)).status).toBe(400);
    }
    expect(await operator(resolve(waiting), OPERATOR_TOKEN, decision)).toMatchObject({ status: 200, cors: [], data: { status: "resolved_retry", utn: "ZZE2E000003", duplicate: false } });
    expect(await operator(resolve(waiting), OPERATOR_TOKEN, decision)).toMatchObject({ status: 200, data: { duplicate: true } });
    expect(await operator(resolve(hopeless), OPERATOR_TOKEN, decision)).toMatchObject({ status: 503, code: "order_retry_failed" });
    const refund = { action: "agreed_refund", note: "Agreed by phone" };
    expect(await operator(resolve(hopeless), OPERATOR_TOKEN, refund)).toMatchObject({ status: 200, data: { status: "resolved_refund", utn: null } });
    expect(await operator(resolve(hopeless), OPERATOR_TOKEN, refund)).toMatchObject({ status: 200, data: { duplicate: true } });
    expect(await status(hopeless)).toMatchObject({ status: "resolved_refund" });
    expect(await collect(hopeless, PICKUP)).toMatchObject({ status: "resolved_refund", ticket: null });
    expect((await operator(QUEUE)).data).toEqual({ waiting: 0, orders: [] });

    const net = "SUM(CASE side WHEN 'debit' THEN amount_pence ELSE -amount_pence END)";
    expect(await sql(`SELECT COUNT(*) AS lines, ${net} AS net FROM tis_lennon_journal WHERE reconcile_key = '${hopeless}'`)).toEqual([{ lines: 4, net: 0 }]);
    for (const write of ["UPDATE tis_recovery_audit SET note = ''", "DELETE FROM tis_recovery_audit"]) {
      await expect(sql(write)).rejects.toThrow("append-only");
    }
  }, 60_000);
});
