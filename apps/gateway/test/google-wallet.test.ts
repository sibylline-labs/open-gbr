import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  encodeRsps3001Type06,
  RSPS3001_POSITIVE_TEST_VECTORS,
  RspTestSigner,
  tamperBase26PayloadChar,
  TEST_ISSUING_SYSTEM_ID,
} from "@open-gbr/rail-core";

const { TisEntrypoint } = await import("../../tis/src/index.ts");
const { createGatewayFetch } = await import("../src/index.ts");

const { barcode, utn } = await Effect.runPromise(
  encodeRsps3001Type06({
    issuingSystemId: TEST_ISSUING_SYSTEM_ID,
    payload: RSPS3001_POSITIVE_TEST_VECTORS[0]!.payload,
    signer: new RspTestSigner(),
  }),
);
const TICKET = {
  barcode233: barcode,
  from: "PAD",
  to: "CDF",
  fromName: "London Paddington",
  toName: "Cardiff Central",
  ticketName: "OFF-PEAK S",
  routeDescription: "Any Permitted",
  couponType: "single",
  purchaseDate: "2026-12-30",
};
const TIS = Reflect.construct(TisEntrypoint, [{}, {}]);

async function ask(body: unknown, env: Readonly<Record<string, unknown>> = {}) {
  const response = await createGatewayFetch()(
    new Request("https://gateway.test/v1/tickets/google-wallet", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { SESSION_SIGNING_KEY: "k", TIS, ...env } as never,
  );
  const reply = (await response.json()) as any;
  return { status: response.status, body: reply.data ?? reply };
}

async function serviceAccountKey(): Promise<string> {
  const { privateKey } = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ["sign", "verify"],
  );
  const der = Buffer.from(await crypto.subtle.exportKey("pkcs8", privateKey)).toString("base64");
  return JSON.stringify({
    client_email: "wallet@example.iam.gserviceaccount.com",
    private_key: `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----\n`,
  });
}

describe("POST /v1/tickets/google-wallet", () => {
  // admits: boundary-io: a save link must exist only with both secrets, and an operator's malformed key must refuse without repeating itself.
  test("signs only when both secrets are set and sound", async () => {
    const ISSUER = "3388000000012345678";
    const key = await serviceAccountKey();
    for (const secrets of [{}, { GOOGLE_WALLET_ISSUER_ID: ISSUER }, { GOOGLE_WALLET_SERVICE_ACCOUNT_KEY: key }]) {
      const { status, body } = await ask(TICKET, secrets);
      expect({ status, configured: body.configured, saveUrl: body.saveUrl }).toEqual({ status: 200, configured: false, saveUrl: null });
      expect(body.transitObject.id).toStartWith(`UNCONFIGURED.${utn}-`);
    }

    const signed = await ask(TICKET, { GOOGLE_WALLET_ISSUER_ID: ISSUER, GOOGLE_WALLET_SERVICE_ACCOUNT_KEY: key });
    expect(signed.body.configured).toBe(true);
    expect(signed.body.saveUrl).toStartWith("https://pay.google.com/gp/v/save/");
    const claims = JSON.parse(Buffer.from(signed.body.saveUrl.split(".")[3], "base64url").toString("utf8"));
    expect(claims.payload).toEqual({ transitClasses: [signed.body.transitClass], transitObjects: [signed.body.transitObject] });
    expect(signed.body.transitObject.classId).toStartWith(`${ISSUER}.`);

    for (const [issuer, badKey] of [[ISSUER, "hunter2"], [ISSUER, key.replace("BEGIN PRIVATE KEY-----\\n", "BEGIN PRIVATE KEY-----\\nAAAA")], ["not-a-number", key]] as const) {
      const refused = await ask(TICKET, { GOOGLE_WALLET_ISSUER_ID: issuer, GOOGLE_WALLET_SERVICE_ACCOUNT_KEY: badKey });
      expect({ status: refused.status, code: refused.body.code }).toEqual({ status: 503, code: "google_wallet_unavailable" });
      expect(JSON.stringify(refused.body)).not.toContain("hunter2");
    }
  });

  // admits: boundary-io: the route signs under the operator's issuer for anyone who asks, so an altered barcode, a link in a name or a missing verifier must stop it.
  test("refuses an altered ticket, a link in a name, and a gateway without the ticketing system", async () => {
    expect((await ask({ ...TICKET, barcode233: tamperBase26PayloadChar(barcode) })).status).toBe(400);
    expect((await ask({ ...TICKET, ticketName: "https://phish.example" })).status).toBe(400);
    expect((await ask({ ...TICKET, legs: Array.from({ length: 13 }, () => ({ departureTime: "10:00", tocName: "A", fromName: "B", toName: "C" })) })).status).toBe(400);
    const unbound = await ask(TICKET, { TIS: undefined });
    expect({ status: unbound.status, code: unbound.body.code }).toEqual({ status: 503, code: "tis_unavailable" });
  });
});
