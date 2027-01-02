import { describe, expect, test } from "bun:test";
import { printScope } from "@sibylline-labs/mandate";
import { createSoftAuthenticator } from "@sibylline-labs/mandate/testing";
import {
  RAILCARD_CODES,
  RSPS3001_BARCODE_LENGTH,
  TEST_UNACCREDITED_WATERMARK_BANNER,
  TEST_UNACCREDITED_WATERMARK_SHORT,
  type Pence,
} from "../../packages/rail-core/src/index.ts";
import type { TisLedgerSummary } from "../../apps/tis/src/contract.ts";
import { softPasskey } from "../../apps/accounts/test/support/passkey.ts";
import { startTopology, type TopologyWorkerHandle } from "../../scripts/e2e/harness.ts";
import { insideGateway, internalGateway } from "./support/drivers.ts";
import { namedIn } from "./support/site.ts";

const OPEN_GBR_DEFAULT_ORG_ID = "org_01JGBR00000000000000000000";
const RP_ID = "open-gbr.example";
const ORIGIN = "https://open-gbr.example";
const TRAVEL_DATE = "2027-01-12";
/** Where passengers' passkeys are made for. A code is answered to its caller only on a loopback site. */
const PASSKEY_SITE = { rpId: "localhost", origin: "http://localhost:3000" };

function buildRailTicketScope(input: { readonly crsRoute: string; readonly maxPence: Pence }): string {
  return printScope({
    domain: "rail",
    action: "ticket_issue",
    params: [
      ["crs_route", input.crsRoute],
      ["max_pence", String(input.maxPence)],
    ],
  });
}

function buildDelayRepayScope(input: { readonly utn: string; readonly maxPence: Pence }): string {
  return printScope({
    domain: "rail",
    action: "delay_repay",
    params: [
      ["max_pence", String(input.maxPence)],
      ["ticket_utn", input.utn],
    ],
  });
}

function buildTicketRefundScope(input: { readonly utn: string; readonly maxPence: Pence }): string {
  return printScope({
    domain: "rail",
    action: "ticket_refund",
    params: [
      ["max_pence", String(input.maxPence)],
      ["ticket_utn", input.utn],
    ],
  });
}

interface TisLedgerRpcHandle {
  getLedgerSummary(): Promise<TisLedgerSummary>;
  getPendingOutboxRecords(): Promise<readonly { readonly id: string; readonly type: string }[]>;
  getDeadLetteredOutboxRecords(): Promise<readonly { readonly id: string; readonly type: string }[]>;
}

async function pollUntil<T>(
  read: () => Promise<T>,
  predicate: (value: T) => boolean,
  label: string,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = await read();
  while (!predicate(last)) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}; last value: ${JSON.stringify(last)}`);
    }
    await Bun.sleep(50);
    last = await read();
  }
  return last;
}

/** One browser: it keeps the session cookie, and sends it and its own origin with every request. */
function browser(web: TopologyWorkerHandle, siteUrl: string) {
  let cookie = "";
  const ask = async (path: string, body?: unknown, method = body === undefined ? "GET" : "POST", shown = cookie) => {
    const response = await web.fetch(path, {
      method,
      headers: { origin: new URL(siteUrl).origin, "content-type": "application/json", ...(cookie === "" ? {} : { cookie }), ...namedIn(shown) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const [set] = response.headers.getSetCookie();
    if (set !== undefined) cookie = set.includes("Max-Age=0") ? "" : set.split(";")[0]!;
    const text = await response.text();
    // Whatever was asked, the page is never sent the bearer.
    expect(text).not.toMatch(/gbr_[0-9A-Z]{26}_/);
    return { status: response.status, set, body: JSON.parse(text) as any };
  };
  return { ask, cookie: () => cookie, restore: (saved: string) => void (cookie = saved) };
}

/** Sign-up, a second tab, another passkey, sign-out and an emailed code, all through the web Worker. */
async function signsPassengersIn(web: TopologyWorkerHandle, siteUrl: string): Promise<void> {
  const { ask, cookie, restore } = browser(web, siteUrl);
  expect((await ask("/api/auth/methods")).body.data).toEqual({ passkey: true, email: true });
  expect((await ask("/api/account")).body).toEqual({ account: null });

  const phone = await softPasskey(PASSKEY_SITE);
  const creation = (await ask("/api/auth/passkey/register/start", {})).body.data;
  const signedUp = await ask("/api/auth/passkey/register/finish", await phone.register(creation.challenge));
  expect(signedUp.body).toEqual({ signedIn: true });
  expect(signedUp.set).toMatch(
    /^__Host-open-gbr-session=gbr_\S+; Path=\/; Max-Age=34560000; HttpOnly; Secure; SameSite=Lax$/,
  );
  const session = cookie();
  const laptop = await softPasskey(PASSKEY_SITE);
  const enrolment = (await ask("/api/account/passkeys/start", {})).body.data;
  expect(enrolment.excludeCredentials).toEqual([phone.id]);
  const registration = { ...(await laptop.register(enrolment.challenge)), label: "Work laptop" };
  expect((await ask("/api/account/passkeys/finish", registration)).body.data).toEqual({ enrolled: true });
  const { account } = (await ask("/api/account")).body;
  expect(account).toMatchObject({ email: null, passkeys: [{ id: phone.id }, { id: laptop.id, label: "Work laptop" }] });

  expect((await ask("/api/auth/sign-out", {})).body).toEqual({ signedOut: true });
  expect(cookie()).toBe("");
  // A copy of the cookie is worth nothing once its session is gone from the vault.
  restore(session);
  expect((await ask("/api/account")).body).toEqual({ account: null });
  expect(await ask("/api/account/passkeys/start", {})).toMatchObject({ status: 401, body: { code: "unauthenticated" } });

  const { challenge } = (await ask("/api/auth/passkey/start", {})).body.data;
  const assertion = await laptop.assert(challenge, 1);
  expect((await ask("/api/auth/passkey/verify", assertion)).body).toEqual({ signedIn: true });
  expect(await ask("/api/auth/passkey/verify", assertion)).toMatchObject({ status: 401, body: { code: "sign_in_refused" } });
  expect((await ask("/api/account")).body.account.userId).toBe(account.userId);

  const email = "grainne.o'brien@example.com";
  const { devCode } = (await ask("/api/auth/email/start", { email })).body.data;
  expect((await ask("/api/auth/email/verify", { email, code: devCode })).body).toEqual({ signedIn: true });
  expect((await ask("/api/account")).body.account).toMatchObject({ email, passkeys: [] });

  // The vault keeps what the passenger saves, hands all of it back, and is gone with the account.
  expect((await ask("/api/account/railcards", { code: "DIS", isDefault: true }, "PUT")).body.data).toEqual([
    { code: "DIS", label: "", expiresOn: null, isDefault: true },
  ]);
  expect((await ask("/api/account/commutes", { originCrs: "RDG", destCrs: "PAD" }, "PUT")).status).toBe(200);
  // A page that still shows the passenger who signed up first changes nothing in this one's vault, and ends nothing.
  const misdirected = { status: 409, body: { code: "passenger_changed" } };
  expect(await ask("/api/account/railcards", { code: "YNG", isDefault: true }, "PUT", session)).toMatchObject(misdirected);
  expect(await ask("/api/account", undefined, "DELETE", session)).toMatchObject(misdirected);
  expect((await ask("/api/account/railcards")).body.data).toMatchObject([{ code: "DIS" }]);
  const assist = { wheelchair: false, rampNeeded: true, visualAid: false, hearingAid: false, notes: "" };
  expect(await ask("/api/account/assist-profile", assist, "PUT")).toMatchObject({ status: 409, body: { code: "consent_required" } });
  const agreed = { purpose: "assist_profile", action: "granted", documentVersion: "e2e" };
  expect((await ask("/api/account/consents", agreed)).status).toBe(200);
  expect((await ask("/api/account/assist-profile", assist, "PUT")).body.data).toEqual(assist);
  const prefer = { scheme: "dr30", autoClaim: true, payout: "bank_transfer" };
  expect((await ask("/api/account/delay-repay", prefer, "PUT")).body.data).toEqual(prefer);
  const copy = await ask("/api/account/export");
  expect(copy.body).toMatchObject({
    account: { email },
    railcards: [{ code: "DIS" }],
    commutes: [{ originCrs: "RDG", destCrs: "PAD" }],
    assistProfile: assist,
    delayRepay: prefer,
    consents: [{ purpose: "assist_profile", action: "granted" }],
  });
  expect(await ask("/api/account", undefined, "DELETE")).toMatchObject({ status: 200, body: { erasing: true } });
  expect(cookie()).toBe("");
  expect((await ask("/api/account")).body).toEqual({ account: null });
  // The same address now opens a new account that holds nothing.
  const again = (await ask("/api/auth/email/start", { email })).body.data;
  expect((await ask("/api/auth/email/verify", { email, code: again.devCode })).body).toEqual({ signedIn: true });
  expect((await ask("/api/account/railcards")).body.data).toEqual([]);
  expect((await ask("/api/account/assist-profile")).body.data).toBeNull();

  // Every try comes from one network, so the last few of these are over the limit the bundle was built with.
  const tries = await Promise.all(Array.from({ length: 11 }, () => ask("/api/auth/email/start", { email: "x@example.com" })));
  expect(tries.map(({ status }) => status)).toContain(429);
}

describe("8-Worker workerd/Miniflare unmocked topology E2E", () => {
  // admits: integration: boots all 8 cf-built Workers + SQLite TisLedger & accounts DOs + RAIL_EVENTS Queue in real workerd to verify cross-Worker RPC serialization, passenger sign-in behind an HttpOnly cookie, Mandate refusal before DO writes, RARS2 holds, RSPS3001/3030 fulfilment, LENNON balance, Delay Repay queue idempotency, and Streamable HTTP /mcp.
  test("proves the full unmocked passenger journey, Mandate gate, TIS DO, Delay Repay queue, sign-in & /mcp across all 8 Workers", async () => {
    const rs256 = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const walletKey = await crypto.subtle.generateKey(
      { ...rs256, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
      true,
      ["sign", "verify"],
    );
    const walletKeyPem = Buffer.from(await crypto.subtle.exportKey("pkcs8", walletKey.privateKey)).toString("base64");
    const topology = await startTopology({
      workers: [
        { appDir: "apps/web" },
        {
          appDir: "apps/gateway",
          vars: { PASSKEY_RP_ID: RP_ID, PASSKEY_ORIGIN: ORIGIN },
          secrets: {
            SESSION_SIGNING_KEY: "open-gbr-e2e-session-signing-key-32b",
            TIS_ATTESTATION_KEY: "open-gbr-e2e-tis-attestation-key-32b",
            GOOGLE_WALLET_ISSUER_ID: "3388000000012345678",
            GOOGLE_WALLET_SERVICE_ACCOUNT_KEY: JSON.stringify({
              client_email: "wallet@example.iam.gserviceaccount.com",
              private_key: `-----BEGIN PRIVATE KEY-----\n${walletKeyPem}\n-----END PRIVATE KEY-----\n`,
            }),
          },
        },
        { appDir: "apps/journey" },
        {
          appDir: "apps/darwin-ingest",
          secrets: { TIS_ATTESTATION_KEY: "open-gbr-e2e-tis-attestation-key-32b" },
          queueConsumerMaxBatchTimeout: 0,
        },
        {
          appDir: "apps/tis",
          vars: { HERA_LOCAL_WORKERD: "1" },
          secrets: { TIS_ATTESTATION_KEY: "open-gbr-e2e-tis-attestation-key-32b" },
        },
        {
          appDir: "apps/accounts",
          vars: {
            HERA_LOCAL_WORKERD: "1",
            EMAIL_FROM: "",
            PASSKEY_RP_ID: PASSKEY_SITE.rpId,
            PASSKEY_ORIGIN: PASSKEY_SITE.origin,
            ACCOUNTS_ALLOW_DEV_OTP: "true",
          },
          secrets: { OTP_PEPPER: "open-gbr-e2e-otp-pepper-0123456789" },
        },
        { appDir: "apps/clients", vars: { HERA_LOCAL_WORKERD: "1" } },
        // Its engine has a suite of its own, `live.e2e.test.ts`. Switched off, it starts no container.
        { appDir: "apps/live-ingest", vars: { LIVE_INGEST_ENABLED: "false" } },
      ],
      drivers: [internalGateway],
    });

    try {
      const web = topology.worker("open-gbr-web");
      const gateway = insideGateway(topology);
      const journey = topology.worker("open-gbr-journey");
      const darwin = topology.worker("open-gbr-darwin-ingest");
      const tis = topology.worker("open-gbr-tis");

      // 0. Health checks across all 8 Workers + real TanStack Start SSR on open-gbr-web.
      const [webHealth, gwHealth, journeyHealth, darwinHealth, tisHealth, ssrRes] =
        await Promise.all([
          web.fetch("/healthz").then((r) => r.json() as Promise<Record<string, unknown>>),
          gateway.fetch("/healthz").then((r) => r.json() as Promise<Record<string, unknown>>),
          journey.fetch("/healthz").then((r) => r.json() as Promise<Record<string, unknown>>),
          darwin.fetch("/healthz").then((r) => r.json() as Promise<Record<string, unknown>>),
          tis.fetch("/healthz").then((r) => r.json() as Promise<Record<string, unknown>>),
          web.fetch("/"),
        ]);

      expect(webHealth).toMatchObject({ ok: true, service: "open-gbr-web", gatewayBound: true });
      expect(gwHealth).toMatchObject({
        ok: true,
        service: "open-gbr-gateway",
        signingConfigured: true,
        attestationConfigured: true,
        darwinBound: true,
        journeyBound: true,
        tisBound: true,
        liveIngestBound: true,
        accountsBound: true,
        clientsBound: true,
      });
      expect(journeyHealth).toMatchObject({ ok: true, service: "open-gbr-journey" });
      expect(darwinHealth).toMatchObject({
        ok: true,
        service: "open-gbr-darwin-ingest",
        attestationConfigured: true,
        queueBound: true,
        tisBound: true,
      });
      expect(tisHealth).toMatchObject({
        ok: true,
        service: "open-gbr-tis",
        ledgerBound: true,
        outboxQueueBound: true,
        attestationConfigured: true,
      });
      expect(ssrRes.status).toBe(200);
      expect(ssrRes.headers.get("content-type")).toContain("text/html");
      expect(await ssrRes.text()).toContain("Open GBR");
      // The accounts Worker answers no HTTP, and the live one answers for itself through both hops.
      expect((await topology.worker("open-gbr-accounts").fetch("/healthz")).status).toBe(404);
      expect(await (await web.fetch("/api/live/health")).json()).toMatchObject({ feed: { reason: "disabled" } });

      // Direct handle to the real SQLite TisLedger Durable Object for independent state assertions.
      const tisNs = await tis.getDurableObjectNamespace("TisLedger");
      const ledgerStub = tisNs.get(
        tisNs.idFromName(`org:${OPEN_GBR_DEFAULT_ORG_ID}`),
      ) as unknown as TisLedgerRpcHandle;

      // 1. web -> gateway -> journey: search Cardiff/Paddington corridor & assert £0-fee Condition 14 split (£149.50 -> £129.10).
      const presetRes = await web.fetch(
        `/api/journeys?corridor=cdf-pad&band=anytime&date=${TRAVEL_DATE}`,
      );
      expect(presetRes.status).toBe(200);
      expect(presetRes.headers.get("x-open-gbr-source")).toBe("gateway-live");
      const presetBody = (await presetRes.json()) as {
        readonly source: string;
        readonly gatewayBound: boolean;
        readonly data: {
          readonly journeys: readonly {
            readonly splitTicket: {
              readonly throughPence: number;
              readonly splitPence: number;
              readonly savingsPence: number;
              readonly bookingFeePence: number;
              readonly isSplit: boolean;
              readonly splitStations: readonly string[];
              readonly legs: readonly {
                readonly from: { readonly crs: string };
                readonly to: { readonly crs: string };
                readonly amountPence: number;
              }[];
            };
          }[];
        };
      };
      expect(presetBody.source).toBe("gateway-live");
      expect(presetBody.gatewayBound).toBe(true);
      const peakSplit = presetBody.data.journeys[0]!.splitTicket;
      expect(peakSplit.throughPence).toBe(14950);
      expect(peakSplit.splitPence).toBe(12910);
      expect(peakSplit.savingsPence).toBe(2040);
      expect(peakSplit.bookingFeePence).toBe(0);
      expect(peakSplit.isSplit).toBe(true);
      expect(peakSplit.splitStations).toEqual(["SWI"]);
      expect(peakSplit.legs.map((l) => `${l.from.crs}-${l.to.crs}:${l.amountPence}`)).toEqual([
        "PAD-SWI:8790",
        "SWI-CDF:4120",
      ]);

      const directSearchRes = await web.fetch(
        `/api/journeys/search?from=PAD&to=CDF&date=${TRAVEL_DATE}&departAfter=08:00&limit=1`,
      );
      expect(directSearchRes.status).toBe(200);
      expect(directSearchRes.headers.get("x-open-gbr-source")).toBe("gateway-live");
      const directSearch = (await directSearchRes.json()) as {
        readonly journeys: readonly {
          readonly splitTicket: { readonly throughPence: number; readonly splitPence: number };
        }[];
      };
      expect(directSearch.journeys[0]!.splitTicket.throughPence).toBe(14950);
      expect(directSearch.journeys[0]!.splitTicket.splitPence).toBe(12910);

      // 2. web -> gateway Mandate gate: over-cap (£50 on £129.10) & wrong-route (PAD-EDB) -> 403 and 0 DO writes.
      const auth = await createSoftAuthenticator({ rpId: RP_ID, origin: ORIGIN });
      const nowSec = Math.floor(Date.now() / 1000);

      const overCapProof = await auth.signRootProof({
        request_id: "req_e2e_overcap_001",
        iat: nowSec - 10,
        exp: nowSec + 600,
        max_depth: 0,
        max_uses: 1,
        scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: 5000 as Pence })],
        principal: { _tag: "member", member_id: "passenger_e2e_1" },
      });
      const overCapRes = await web.fetch("/api/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          from: "PAD",
          to: "CDF",
          date: TRAVEL_DATE,
          departAfter: "08:00",
          farePence: 12910,
          mandate: overCapProof,
        }),
      });
      expect(overCapRes.status).toBe(403);
      expect(overCapRes.headers.get("content-type")).toContain("application/problem+json");
      const overCapProblem = (await overCapRes.json()) as { readonly reason?: string };
      expect(overCapProblem.reason).toBe("not_covered");

      const wrongRouteProof = await auth.signRootProof({
        request_id: "req_e2e_wrongroute_001",
        iat: nowSec - 10,
        exp: nowSec + 600,
        max_depth: 0,
        max_uses: 1,
        scopes: [buildRailTicketScope({ crsRoute: "PAD-EDB", maxPence: 20000 as Pence })],
        principal: { _tag: "member", member_id: "passenger_e2e_1" },
      });
      const wrongRouteRes = await web.fetch("/api/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          from: "PAD",
          to: "CDF",
          date: TRAVEL_DATE,
          departAfter: "08:00",
          farePence: 12910,
          mandate: wrongRouteProof,
        }),
      });
      expect(wrongRouteRes.status).toBe(403);
      expect(wrongRouteRes.headers.get("content-type")).toContain("application/problem+json");
      const wrongRouteProblem = (await wrongRouteRes.json()) as { readonly reason?: string };
      expect(wrongRouteProblem.reason).toBe("not_covered");

      // Nothing is sold at a price the journey service does not give, or at one adult's price for two.
      for (const asked of [{ farePence: 100 }, { farePence: 12910, adults: 2 }]) {
        const noSuchFare = await web.fetch("/api/tickets/issue", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ from: "PAD", to: "CDF", date: TRAVEL_DATE, departAfter: "08:00", ...asked, mandate: overCapProof }),
        });
        expect([noSuchFare.status, ((await noSuchFare.json()) as { readonly code?: string }).code]).toEqual([404, "no_such_fare"]);
      }

      const summaryAfterRefusals = await ledgerStub.getLedgerSummary();
      expect(summaryAfterRefusals.initialized).toBe(false);
      expect(summaryAfterRefusals.ticketCount).toBe(0);
      expect(summaryAfterRefusals.claimCount).toBe(0);
      expect(summaryAfterRefusals.totalDebitPence).toBe(0);
      expect(summaryAfterRefusals.totalCreditPence).toBe(0);

      // 3. web -> gateway -> TisEntrypoint.issue() + fulfilEticket(): valid passkey Mandate -> 200, DO persisted, RARS2 held, RSPS3001 + PDF + .pkpass, balanced LENNON.
      const validProof = await auth.signRootProof({
        request_id: "req_e2e_valid_001",
        iat: nowSec - 10,
        exp: nowSec + 600,
        max_depth: 1,
        max_uses: 1,
        scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: 12910 as Pence })],
        principal: { _tag: "member", member_id: "passenger_e2e_1" },
      });
      const issueRes = await web.fetch("/api/tickets/issue", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          from: "PAD",
          to: "CDF",
          date: TRAVEL_DATE,
          departAfter: "08:00",
          farePence: 12910,
          mandate: validProof,
        }),
      });
      expect(issueRes.status).toBe(200);
      expect(issueRes.headers.get("x-open-gbr-source")).toBe("gateway-live");

      const issuedEnvelope = (await issueRes.json()) as {
        readonly data: {
          readonly ok: boolean;
          readonly farePence: number;
          readonly fareDisplay: string;
          readonly bookingFeePence: number;
          readonly rars2HoldId: string | null;
          readonly gatewayAttestation: string;
          readonly delayRepay: { readonly status: string };
          readonly eticket: {
            readonly barcodeType: string;
            readonly utn: string;
            readonly issuingSystemId: string;
            readonly barcode233: string;
            readonly payload: string;
            readonly unaccreditedTestWatermark: string;
            readonly watermarkBanner: string | null;
            readonly validForRailTravel: boolean;
            readonly barrierAccepted: boolean;
            readonly rsps3001: { readonly specVersion: string; readonly barcodeLength: number };
            readonly rsps3030: {
              readonly aztecSvg: string;
              readonly pdfByteLength: number;
              readonly pkpassByteLength: number;
              readonly pkpassEntryNames: readonly string[];
              readonly pkpassPassJson: { readonly barcode: { readonly message: string } };
            };
          };
        };
      };
      const issued = issuedEnvelope.data;
      expect(issued.ok).toBe(true);
      expect(issued.farePence).toBe(12910);
      expect(issued.fareDisplay).toBe("£129.10");
      expect(issued.bookingFeePence).toBe(0);
      expect(issued.rars2HoldId).toMatch(/^rars2:[A-Z0-9]{9}$/);
      expect(issued.gatewayAttestation).toMatch(/^[0-9a-f]{64}$/);
      expect(issued.delayRepay.status).toBe("live_assessed");
      expect(issued.eticket.barcodeType).toBe("06");
      expect(issued.eticket.issuingSystemId).toBe("ZZ");
      expect(issued.eticket.utn).toMatch(/^ZZ[A-Z0-9]{9}$/);
      expect(issued.eticket.barcode233).toHaveLength(RSPS3001_BARCODE_LENGTH);
      expect(issued.eticket.payload).toBe(issued.eticket.barcode233);
      expect(issued.eticket.unaccreditedTestWatermark).toBe(TEST_UNACCREDITED_WATERMARK_SHORT);
      expect(issued.eticket.watermarkBanner).toBe(TEST_UNACCREDITED_WATERMARK_BANNER);
      expect(issued.eticket.validForRailTravel).toBe(false);
      expect(issued.eticket.barrierAccepted).toBe(false);
      expect(issued.eticket.rsps3001.specVersion).toBe("03-00");
      expect(issued.eticket.rsps3001.barcodeLength).toBe(RSPS3001_BARCODE_LENGTH);
      expect(issued.eticket.rsps3030.aztecSvg).toContain("<svg");
      expect(issued.eticket.rsps3030.pdfByteLength).toBeGreaterThan(1000);
      expect(issued.eticket.rsps3030.pkpassByteLength).toBeGreaterThan(500);
      expect(issued.eticket.rsps3030.pkpassEntryNames).toContain("pass.json");
      expect(issued.eticket.rsps3030.pkpassPassJson.barcode.message).toBe(issued.eticket.barcode233);

      // web -> gateway -> TisEntrypoint.verifyEticket(): the issued ticket becomes a Google Wallet link signed in workerd.
      const walletRes = await web.fetch("/api/tickets/google-wallet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          barcode233: issued.eticket.barcode233,
          from: "PAD",
          to: "CDF",
          fromName: "London Paddington",
          toName: "Cardiff Central",
          ticketName: "ANYTIME S",
          routeDescription: "Any Permitted",
          couponType: "single",
          purchaseDate: TRAVEL_DATE,
        }),
      });
      expect(walletRes.status).toBe(200);
      const walletBody = (await walletRes.json()) as {
        readonly data?: { readonly saveUrl: string; readonly transitObject: { readonly barcode: { readonly value: string } } };
      };
      expect(walletBody.data?.transitObject.barcode.value).toBe(issued.eticket.barcode233);
      const [walletHeader, walletClaims, walletSignature] = walletBody.data!.saveUrl.split("/").at(-1)!.split(".");
      expect(
        await crypto.subtle.verify(
          rs256.name,
          walletKey.publicKey,
          Buffer.from(walletSignature!, "base64url"),
          new TextEncoder().encode(`${walletHeader}.${walletClaims}`),
        ),
      ).toBe(true);

      const summaryAfterIssue = await ledgerStub.getLedgerSummary();
      expect(summaryAfterIssue.initialized).toBe(true);
      expect(summaryAfterIssue.ticketCount).toBe(1);
      expect(summaryAfterIssue.claimCount).toBe(0);
      expect(summaryAfterIssue.balanced).toBe(true);
      expect(summaryAfterIssue.totalDebitPence).toBe(12910);
      expect(summaryAfterIssue.totalCreditPence).toBe(12910);
      expect(summaryAfterIssue.tocSummaries).toEqual([
        {
          tocCode: "GW",
          revenueCreditPence: 12910 as Pence,
          delayRepayDebitPence: 0 as Pence,
          netSettlementPence: 12910,
        },
      ]);

      // 4. darwin-ingest RAIL_EVENTS Queue -> TisDelayRepayEntrypoint.delayRepay(): 35-min delay = exact 50% (6455p) + zero duplicate on replay.
      const railEventsQueue = await darwin.getQueueProducer("RAIL_EVENTS");
      const delayEvent = {
        type: "darwin.delay",
        version: 1,
        eventId: `fixture/${TRAVEL_DATE}/PAD/gw-e2e-0818/30`,
        source: "fixture",
        observedAt: `${TRAVEL_DATE}T10:47:00Z`,
        serviceId: "gw-e2e-0818",
        operatorCode: "GW",
        boardingCrs: "PAD",
        alightingCrs: "CDF",
        callingCrs: ["RDG", "SWI", "BPW", "NWP", "CDF"],
        scheduledDeparture: "08:18",
        delay: { minutes: 35, basis: "arrival" },
      };

      await railEventsQueue.send(delayEvent);
      const summaryAfterDelay = await pollUntil(
        () => ledgerStub.getLedgerSummary(),
        (s) => s.claimCount === 1,
        "TisLedger Delay Repay claim settlement from RAIL_EVENTS queue",
      );
      expect(summaryAfterDelay.claimCount).toBe(1);
      expect(summaryAfterDelay.balanced).toBe(true);
      expect(summaryAfterDelay.totalDebitPence).toBe(12910 + 6455);
      expect(summaryAfterDelay.totalCreditPence).toBe(12910 + 6455);
      expect(summaryAfterDelay.tocSummaries).toEqual([
        {
          tocCode: "GW",
          revenueCreditPence: 12910 as Pence,
          delayRepayDebitPence: 6455 as Pence,
          netSettlementPence: 6455,
        },
      ]);

      // Replay the exact same eventId onto RAIL_EVENTS and wait for TisDelayRepayEntrypoint tail completion.
      const priorDelayRepayTailCount = topology
        .tailEvents()
        .filter((e) => e.worker === "open-gbr-tis" && e.rpcMethod === "delayRepay").length;
      await railEventsQueue.send(delayEvent);
      await topology.waitForTail(
        (events) =>
          events.filter((e) => e.worker === "open-gbr-tis" && e.rpcMethod === "delayRepay").length >
          priorDelayRepayTailCount,
        10_000,
      );

      const summaryAfterReplay = await ledgerStub.getLedgerSummary();
      expect(summaryAfterReplay.claimCount).toBe(1);
      expect(summaryAfterReplay.balanced).toBe(true);
      expect(summaryAfterReplay.totalDebitPence).toBe(12910 + 6455);
      expect(summaryAfterReplay.totalCreditPence).toBe(12910 + 6455);
      expect(summaryAfterReplay.tocSummaries).toEqual([
        {
          tocCode: "GW",
          revenueCreditPence: 12910 as Pence,
          delayRepayDebitPence: 6455 as Pence,
          netSettlementPence: 6455,
        },
      ]);

      // 5. web -> gateway /mcp Streamable HTTP: initialize, rail_search_split_tickets, rail_book_with_mandate, rail_inspect_eticket.
      const initRes = await web.fetch("/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "open-gbr-e2e", version: "1.0.0" },
          },
        }),
      });
      expect(initRes.status).toBe(200);
      expect(initRes.headers.get("x-open-gbr-source")).toBe("gateway-live");
      const mcpSessionId = initRes.headers.get("mcp-session-id");
      expect(mcpSessionId).toBeTruthy();

      const mcpSearchRes = await web.fetch("/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "mcp-session-id": mcpSessionId!,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "rail_search_split_tickets",
            arguments: {
              from: "PAD",
              to: "CDF",
              date: TRAVEL_DATE,
              departAfter: "08:00",
              limit: 1,
            },
          },
        }),
      });
      expect(mcpSearchRes.status).toBe(200);
      const mcpSearchBody = (await mcpSearchRes.json()) as {
        readonly result: {
          readonly isError: boolean;
          readonly structuredContent: {
            readonly source: string;
            readonly throughPence: number;
            readonly totalPence: number;
            readonly savingsPence: number;
            readonly bookingFeePence: number;
            readonly isSplit: boolean;
            readonly splitStations: readonly string[];
          };
        };
      };
      expect(mcpSearchBody.result.isError).toBe(false);
      expect(mcpSearchBody.result.structuredContent).toMatchObject({
        source: "open-gbr-journey",
        throughPence: 14950,
        totalPence: 12910,
        savingsPence: 2040,
        bookingFeePence: 0,
        isSplit: true,
        splitStations: ["SWI"],
      });

      const mcpMandateProof = await auth.signRootProof({
        request_id: "req_e2e_mcp_book_001",
        iat: nowSec - 10,
        exp: nowSec + 600,
        max_depth: 1,
        max_uses: 1,
        scopes: [buildRailTicketScope({ crsRoute: "PAD-CDF", maxPence: 6020 as Pence })],
        principal: { _tag: "member", member_id: "agent_e2e_1" },
      });
      const mcpBookRes = await gateway.fetch("/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "mcp-session-id": mcpSessionId!,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "rail_book_with_mandate",
            arguments: {
              from: "PAD",
              to: "CDF",
              date: TRAVEL_DATE,
              mandate: mcpMandateProof,
            },
          },
        }),
      });
      expect(mcpBookRes.status).toBe(200);
      const mcpBookBody = (await mcpBookRes.json()) as {
        readonly result: {
          readonly isError: boolean;
          readonly structuredContent: {
            readonly ok: boolean;
            readonly farePence: number;
            readonly rars2HoldId: string | null;
            readonly eticket: {
              readonly utn: string;
              readonly issuingSystemId: string;
              readonly barcode233: string;
              readonly rsps3030: {
                readonly pdfByteLength: number;
                readonly pkpassByteLength: number;
              };
            };
          };
        };
      };
      expect(mcpBookBody.result.isError).toBe(false);
      expect(mcpBookBody.result.structuredContent.ok).toBe(true);
      expect(mcpBookBody.result.structuredContent.farePence).toBe(6020);
      expect(mcpBookBody.result.structuredContent.rars2HoldId).toMatch(/^rars2:[A-Z0-9]{9}$/);
      expect(mcpBookBody.result.structuredContent.eticket.issuingSystemId).toBe("ZZ");
      expect(mcpBookBody.result.structuredContent.eticket.barcode233).toHaveLength(
        RSPS3001_BARCODE_LENGTH,
      );
      expect(mcpBookBody.result.structuredContent.eticket.rsps3030.pdfByteLength).toBeGreaterThan(
        1000,
      );
      expect(
        mcpBookBody.result.structuredContent.eticket.rsps3030.pkpassByteLength,
      ).toBeGreaterThan(500);

      // Verify the MCP-issued barcode cryptographically through rail_inspect_eticket -> TisEntrypoint.verifyEticket().
      const mcpInspectRes = await gateway.fetch("/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "mcp-session-id": mcpSessionId!,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "rail_inspect_eticket",
            arguments: {
              barcode: mcpBookBody.result.structuredContent.eticket.barcode233,
              utn: mcpBookBody.result.structuredContent.eticket.utn,
            },
          },
        }),
      });
      expect(mcpInspectRes.status).toBe(200);
      const mcpInspectBody = (await mcpInspectRes.json()) as {
        readonly result: {
          readonly isError: boolean;
          readonly structuredContent: {
            readonly validFormat: boolean;
            readonly utn: string;
            readonly issuingSystemId: string;
          };
        };
      };
      expect(mcpInspectBody.result.isError).toBe(false);
      expect(mcpInspectBody.result.structuredContent).toMatchObject({
        validFormat: true,
        utn: mcpBookBody.result.structuredContent.eticket.utn,
        issuingSystemId: "ZZ",
      });

      // 6. Expanded /mcp over Streamable HTTP: 18 tools, 3 resources, stations, fares, capabilities, and a claim with no Mandate.
      const mcpCall = async (id: number, method: string, params?: unknown) => {
        const res = await gateway.fetch("/mcp", {
          method: "POST",
          headers: { "content-type": "application/json", "mcp-session-id": mcpSessionId! },
          body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }),
        });
        return { status: res.status, body: (await res.json()) as any };
      };

      const toolList = await mcpCall(10, "tools/list");
      expect(toolList.body.result.tools.map((t: { name: string }) => t.name)).toEqual([
        "rail_search_split_tickets",
        "rail_live_departures",
        "rail_book_with_mandate",
        "rail_inspect_eticket",
        "rail_check_delay_repay",
        "rail_search_stations",
        "rail_get_fares",
        "rail_live_trains",
        "rail_live_train_detail",
        "rail_live_signals",
        "rail_check_order_status",
        "rail_claim_delay_repay",
        "rail_quote_refund",
        "rail_refund_ticket",
        "rail_quote_change",
        "rail_change_ticket",
        "rail_request_assist",
        "rail_get_assist_status",
      ]);
      const resourceList = await mcpCall(11, "resources/list");
      expect(resourceList.body.result.resources.map((r: { uri: string }) => r.uri)).toEqual([
        "open-gbr://live/health",
        "open-gbr://railcards",
        "open-gbr://capabilities",
      ]);

      const stationsCall = await mcpCall(12, "tools/call", {
        name: "rail_search_stations",
        arguments: { q: "paddington", limit: 3 },
      });
      expect(stationsCall.body.result.isError).toBe(false);
      expect(JSON.stringify(stationsCall.body.result.structuredContent)).toContain("PAD");

      const faresCall = await mcpCall(13, "tools/call", {
        name: "rail_get_fares",
        arguments: { from: "PAD", to: "CDF", date: TRAVEL_DATE },
      });
      expect(faresCall.body.result.isError).toBe(false);
      expect(faresCall.body.result.structuredContent.fares.length).toBeGreaterThan(0);

      const capabilities = await mcpCall(14, "resources/read", { uri: "open-gbr://capabilities" });
      expect(JSON.parse(capabilities.body.result.contents[0].text).tools).toHaveLength(18);

      const railcardsRes = await mcpCall(15, "resources/read", { uri: "open-gbr://railcards" });
      expect(JSON.parse(railcardsRes.body.result.contents[0].text).railcards.map((c: { code: string }) => c.code)).toEqual([
        ...RAILCARD_CODES,
      ]);

      // Darwin departures & Delay Repay estimate through real workerd gateway -> darwin-ingest RPC.
      const departuresCall = await mcpCall(16, "tools/call", {
        name: "rail_live_departures",
        arguments: { crs: "PAD", to: "CDF", rows: 5 },
      });
      expect(departuresCall.body.result.isError).toBe(false);
      expect(departuresCall.body.result.structuredContent).toMatchObject({ crs: "PAD", stationName: "London Paddington" });
      expect(departuresCall.body.result.structuredContent.services.some((s: { serviceId: string }) => s.serviceId === "1000002PADTON__")).toBe(true);

      const delayCheckCall = await mcpCall(17, "tools/call", {
        name: "rail_check_delay_repay",
        arguments: { crs: "PAD", to: "CDF", farePence: 6020, scheme: "dr15" },
      });
      expect(delayCheckCall.body.result.isError).toBe(false);
      const checkedService = delayCheckCall.body.result.structuredContent.services.find(
        (s: { serviceId: string }) => s.serviceId === "1000002PADTON__",
      );
      expect(checkedService?.delayRepay).toMatchObject({ eligible: true, refundPence: 1505, refundDisplay: "£15.05" });

      // A claim with no Mandate fails closed before the ledger moves.
      const noMandateClaim = await mcpCall(18, "tools/call", {
        name: "rail_claim_delay_repay",
        arguments: {
          barcode233: mcpBookBody.result.structuredContent.eticket.barcode233,
          from: "PAD",
          to: "CDF",
          leg: "outward",
          serviceId: "1000002PADTON__",
        },
      });
      expect(noMandateClaim.status).toBe(403);
      expect(noMandateClaim.body.error.data.reason).toBe("missing_proof");

      // A passkey-signed rail:delay_repay Mandate settles the Darwin-verified delay into TisLedger and deduplicates replays.
      const claimMandateProof = await auth.signRootProof({
        request_id: "req_e2e_mcp_claim_001",
        iat: nowSec - 10,
        exp: nowSec + 600,
        max_depth: 1,
        max_uses: 1,
        scopes: [
          buildDelayRepayScope({
            utn: mcpBookBody.result.structuredContent.eticket.utn,
            maxPence: 6020 as Pence,
          }),
        ],
        principal: { _tag: "member", member_id: "agent_e2e_1" },
      });
      const claimArgs = {
        barcode233: mcpBookBody.result.structuredContent.eticket.barcode233,
        from: "PAD",
        to: "CDF",
        leg: "outward",
        serviceId: "1000002PADTON__",
        mandate: claimMandateProof,
      };
      const paidClaim = await mcpCall(19, "tools/call", { name: "rail_claim_delay_repay", arguments: claimArgs });
      expect(paidClaim.status).toBe(200);
      expect(paidClaim.body.result.isError).toBe(false);
      expect(paidClaim.body.result.structuredContent).toMatchObject({
        utn: mcpBookBody.result.structuredContent.eticket.utn,
        service: { serviceId: "1000002PADTON__", delayMinutes: 17 },
        eligible: true,
        deltaPence: 1505,
        duplicate: false,
      });
      const replayedClaim = await mcpCall(20, "tools/call", { name: "rail_claim_delay_repay", arguments: claimArgs });
      expect(replayedClaim.body.result.isError).toBe(false);
      expect(replayedClaim.body.result.structuredContent).toMatchObject({
        duplicate: true,
        cumulativePaidPence: 1505,
      });

      // A refund of what Delay Repay left ends the ticket: its seat goes back, and /mcp stops vouching for its barcode.
      const refundedUtn = mcpBookBody.result.structuredContent.eticket.utn;
      const refundArgs = { barcode233: claimArgs.barcode233, serviceId: claimArgs.serviceId };
      const refundQuote = await mcpCall(22, "tools/call", { name: "rail_quote_refund", arguments: refundArgs });
      expect(refundQuote.body.result.structuredContent).toMatchObject({
        circumstance: "disruption",
        alreadyPaidPence: 1505,
        adminFeePence: 0,
        maxPence: 4515,
      });
      const refundMandate = (requestId: string, maxPence: number) =>
        auth.signRootProof({
          request_id: requestId,
          iat: nowSec - 10,
          exp: nowSec + 600,
          max_depth: 1,
          max_uses: 1,
          scopes: [buildTicketRefundScope({ utn: refundedUtn, maxPence: maxPence as Pence })],
          principal: { _tag: "member", member_id: "agent_e2e_1" },
        });
      for (const mandate of [undefined, claimMandateProof, await refundMandate("req_e2e_refund_low", 4514)]) {
        const refused = await mcpCall(23, "tools/call", { name: "rail_refund_ticket", arguments: { ...refundArgs, mandate } });
        expect(refused.status).toBe(403);
      }
      const inAWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      const paidOutChange = await web.fetch("/api/tickets/change", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ barcode233: refundArgs.barcode233, date: inAWeek, departs: "10:16", ticketCode: "SDS" }),
      });
      // Delay Repay was already paid on it, so the page's own route refuses the swap.
      expect([paidOutChange.status, ((await paidOutChange.json()) as { code: string }).code]).toEqual([409, "ticket_has_payouts"]);
      const signedRefund = { ...refundArgs, mandate: await refundMandate("req_e2e_refund", 4515) };
      for (const duplicate of [false, true]) {
        const refund = await mcpCall(24, "tools/call", { name: "rail_refund_ticket", arguments: signedRefund });
        expect(refund.body.result.structuredContent).toMatchObject({
          status: "refunded",
          grossReversedPence: 4515,
          netRefundPence: 4515,
          duplicate,
        });
      }
      const inspectRefunded = await mcpCall(21, "tools/call", {
        name: "rail_inspect_eticket",
        arguments: { barcode: mcpBookBody.result.structuredContent.eticket.barcode233 },
      });
      expect(inspectRefunded.body.result).toMatchObject({ isError: true, structuredContent: { error: { status: 409 } } });

      // 7. Passenger sign-in through web -> gateway -> accounts.
      await signsPassengersIn(web, topology.url);

      const finalSummary = await ledgerStub.getLedgerSummary();
      expect(finalSummary.ticketCount).toBe(2);
      expect(finalSummary.claimCount).toBe(2);
      expect(finalSummary.balanced).toBe(true);
      expect(finalSummary.totalDebitPence).toBe(12910 + 6455 + 6020 + 1505 + 4515);
      expect(finalSummary.totalCreditPence).toBe(12910 + 6455 + 6020 + 1505 + 4515);

      // Verify TisLedger DO alarm drained all staged outbox events to tis-events with zero failures.
      const pendingOutbox = await pollUntil(
        () => ledgerStub.getPendingOutboxRecords(),
        (records) => records.length === 0,
        "TisLedger outbox drain to EVENTS queue",
      );
      expect(pendingOutbox).toEqual([]);
      expect(await ledgerStub.getDeadLetteredOutboxRecords()).toEqual([]);

      const outboxFailureLogs = topology
        .tailEvents()
        .flatMap((event) => event.logs)
        .filter((entry) => entry.message.includes("hera.outbox.flush_failed"));
      expect(outboxFailureLogs).toEqual([]);
    } finally {
      await topology.dispose();
    }
  }, 45_000);
  // admits: integration: real workerd R2 binding, gzip shard decode and gateway RPC must serve a published-timetable board with no invented delay when no live feed answers.
  test("serves a published-timetable board read from the darwin-ingest R2 binding", async () => {
    const topology = await startTopology({
      workers: [
        {
          appDir: "apps/gateway",
          secrets: { SESSION_SIGNING_KEY: "open-gbr-e2e-session-signing-key-32b" },
        },
        { appDir: "apps/darwin-ingest", queueConsumerMaxBatchTimeout: 0 },
      ],
      drivers: [internalGateway],
    });
    try {
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" })
          .formatToParts(new Date())
          .map(({ type, value }) => [type, value]),
      );
      const today = `${parts["year"]}-${parts["month"]}-${parts["day"]}`;
      const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
      const bucket = await topology.worker("open-gbr-darwin-ingest").getR2Bucket("TIMETABLE_R2");
      await bucket.put(
        "timetable/manifest.json",
        JSON.stringify({
          schemaVersion: 1,
          feedVersion: "E2E.ZIP",
          builtAt: `${yesterday}T00:00:00.000Z`,
          validFrom: yesterday,
          validTo: today,
          horizonDays: 2,
          stationCount: 1,
          tripCount: 1,
          shardedStations: [],
        }),
      );
      // Active on day 1 of the horizon (today), leaving at 23:59 so it is always still ahead.
      const trip = ["E00001", "GW", 0, (1n << 1n).toString(36), [["PAD", 1439, 1439, "7", 1, 0], ["RDG", 1439, 1439, null, 0, 1]]];
      await bucket.put("timetable/s/PAD.json.gz", Bun.gzipSync(Buffer.from(JSON.stringify([trip]), "utf8")));

      const response = await insideGateway(topology).fetch("/v1/stations/PAD/departures?rows=5");
      expect(response.status).toBe(200);
      const { data } = (await response.json()) as {
        data: { source: string; crs: string; services: { serviceId: string; platform: string | null; delay: unknown; expectedDeparture: string | null }[] };
      };
      expect(data.source).toBe("published-timetable");
      expect(data.services).toEqual([
        expect.objectContaining({ serviceId: "E00001", platform: "7", delay: null, expectedDeparture: null }),
      ]);
    } finally {
      await topology.dispose();
    }
  }, 45_000);
});
