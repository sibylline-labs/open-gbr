import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { freePort, startTopology, type OutboundHandler, type TopologyHandle } from "../../scripts/e2e/harness.ts";

const PEPPER = "open-gbr-e2e-campaign-pepper-0123456789";

const mockParliament: OutboundHandler = (request) => {
  const url = new URL(request.url);
  if (url.hostname !== "members-api.parliament.uk") return undefined;
  if (url.pathname === "/api/Location/Constituency/Search") {
    const q = (url.searchParams.get("searchText") ?? "").toUpperCase();
    if (q.startsWith("SW1A")) {
      return Response.json({
        items: [
          {
            value: {
              id: 3987,
              name: "Cities of London and Westminster",
              currentRepresentation: {
                member: {
                  value: {
                    id: 5257,
                    nameDisplayAs: "Rachel Blake",
                    nameFullTitle: "Rachel Blake MP",
                    latestParty: { name: "Labour (Co-op)", abbreviation: "Lab" },
                  },
                },
              },
            },
          },
        ],
      });
    }
    return Response.json({ items: [] });
  }
  if (url.pathname === "/api/Members/5257/Contact") {
    return Response.json({
      value: [
        {
          type: "Parliamentary office",
          typeId: 1,
          line1: "House of Commons",
          line2: "London",
          postcode: "SW1A 0AA",
          phone: "0207 219 6543",
          email: "rachel.blake.mp@parliament.uk",
        },
      ],
    });
  }
  return new Response("not found", { status: 404 });
};

describe("Open Letter & MP lookup E2E in workerd", () => {
  let topology: TopologyHandle;
  let origin: string;

  beforeAll(async () => {
    const port = freePort();
    origin = `http://127.0.0.1:${port}`;
    topology = await startTopology({
      port,
      outboundService: mockParliament,
      workers: [
        { appDir: "apps/web" },
        {
          appDir: "apps/gateway",
          vars: { PASSKEY_RP_ID: "", PASSKEY_ORIGIN: "" },
          secrets: { SESSION_SIGNING_KEY: "open-gbr-e2e-session-signing-key-32b" },
        },
        {
          appDir: "apps/campaign",
          vars: {
            HERA_LOCAL_WORKERD: "1",
            EMAIL_FROM: "",
            PASSKEY_ORIGIN: origin,
            CAMPAIGN_ALLOW_DEV_OTP: "true",
          },
          secrets: { OTP_PEPPER: PEPPER },
        },
      ],
    });
    origin = new URL(topology.url).origin;
  }, 60_000);

  afterAll(async () => {
    await topology?.dispose();
  });

  const post = (path: string, body: unknown, withOrigin = true) =>
    topology.fetch(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(withOrigin ? { origin } : {}),
      },
      body: JSON.stringify(body),
    });

  // admits: integration: proves SSR, BFF CSRF check, Gateway rate-limiting, Parliament API resolution, SQLite DO verification/signing/dedup, direct MP send dedup, and GDPR withdrawal across all 3 built Workers.
  test("full constituent flow: lookup MP, verify email, sign open letter, direct-send MP letter, and withdraw", async () => {
    // 1. SSR page renders cleanly
    const page = await topology.fetch("/open-letter");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Write to your MP");

    // 2. Cross-origin POST is refused fail-closed by the BFF
    const csrfRefused = await post("/api/open-letter/mailto", { postcode: "SW1A 1AA" }, false);
    expect(csrfRefused.status).toBe(403);

    // 3. Postcode resolves sitting MP via Gateway -> Campaign -> Parliament API
    const mpRes = await topology.fetch("/api/open-letter/mp?postcode=sw1a1aa");
    expect(mpRes.status).toBe(200);
    const { data: mp } = (await mpRes.json()) as {
      readonly data: {
        readonly postcode: string;
        readonly constituencyId: number;
        readonly constituencyName: string;
        readonly fullTitle: string;
        readonly email: string;
      };
    };
    expect(mp.postcode).toBe("SW1A 1AA");
    expect(mp.constituencyName).toBe("Cities of London and Westminster");
    expect(mp.fullTitle).toBe("Rachel Blake MP");
    expect(mp.email).toBe("rachel.blake.mp@parliament.uk");

    // 4. Record mailto open counter
    const mailtoRes = await post("/api/open-letter/mailto", { postcode: "SW1A 1AA" });
    expect(mailtoRes.status).toBe(200);
    expect((await mailtoRes.json()) as Record<string, unknown>).toMatchObject({
      ok: true,
      data: { recorded: true, mpLettersOpened: 1 },
    });

    // 5. Start verification -> confirm with wrong code fails -> confirm with right code succeeds
    const email = "constituent@example.com";
    const startRes = await post("/api/open-letter/verify/start", { email, purpose: "participate" });
    expect(startRes.status).toBe(200);
    const { data: started } = (await startRes.json()) as { readonly data: { readonly sent: true; readonly devCode: string } };
    const { devCode } = started;
    expect(devCode).toMatch(/^\d{6}$/);

    const badConfirm = await post("/api/open-letter/verify/confirm", {
      email,
      code: devCode === "000000" ? "111111" : "000000",
      purpose: "participate",
    });
    expect(badConfirm.status).toBe(401);

    const confirmRes = await post("/api/open-letter/verify/confirm", {
      email,
      code: devCode,
      purpose: "participate",
    });
    expect(confirmRes.status).toBe(200);
    const { data: confirmed } = (await confirmRes.json()) as { readonly data: { readonly token: string } };
    const { token } = confirmed;
    expect(token.length).toBe(43);

    // 6. Sign the open letter (and verify duplicate signing is refused with 409)
    const signRes = await post("/api/open-letter/sign", {
      token,
      displayName: "Ada Lovelace",
      roleOrOrg: "Rail Commuter",
      postcode: mp.postcode,
      constituencyId: mp.constituencyId,
      constituencyName: mp.constituencyName,
      mpName: "Rachel Blake",
    });
    expect(signRes.status).toBe(200);
    const { data: signed } = (await signRes.json()) as {
      readonly data: {
        readonly signed: true;
        readonly signatoriesCount: number;
        readonly constituenciesCount: number;
      };
    };
    expect(signed.signatoriesCount).toBe(1);
    expect(signed.constituenciesCount).toBe(1);

    const dupSign = await post("/api/open-letter/sign", {
      token,
      displayName: "Ada Lovelace",
    });
    expect(dupSign.status).toBe(409);

    // 7. Public summary shows signatory with zero raw email leakage
    const summaryRes = await topology.fetch("/api/open-letter?q=Ada");
    expect(summaryRes.status).toBe(200);
    const summaryText = await summaryRes.text();
    expect(summaryText).toContain("Ada Lovelace");
    expect(summaryText).toContain("Cities of London and Westminster");
    expect(summaryText).not.toContain(email);

    // 8. Direct MP send works once using the same verified token, then refuses a duplicate send (409)
    const sendPayload = {
      token,
      postcode: "SW1A 1AA",
      senderName: "Ada Lovelace",
      postalAddress: "12 St James's Square, London",
      subject: "DFTO 069/25 open-source rail retail evidence",
      body: "Dear Rachel Blake MP, please ask the Secretary of State why DFTO 069/25 bundles software inside an £804m contract when Open GBR is live today.",
    };
    const sendRes = await post("/api/open-letter/mp-email", sendPayload);
    expect(sendRes.status).toBe(200);
    const { data: sendBody } = (await sendRes.json()) as {
      readonly data: { readonly sent: true; readonly mpLettersSent: number };
    };
    expect(sendBody.sent).toBe(true);
    expect(sendBody.mpLettersSent).toBe(1);

    const dupSend = await post("/api/open-letter/mp-email", sendPayload);
    expect(dupSend.status).toBe(409);

    // 9. Self-service UK GDPR withdrawal via fresh withdraw code removes the signatory
    const wStart = await post("/api/open-letter/verify/start", { email, purpose: "withdraw" });
    expect(wStart.status).toBe(200);
    const { data: wStarted } = (await wStart.json()) as { readonly data: { readonly devCode: string } };
    const wConfirm = await post("/api/open-letter/verify/confirm", {
      email,
      code: wStarted.devCode,
      purpose: "withdraw",
    });
    expect(wConfirm.status).toBe(200);
    const { data: wConfirmed } = (await wConfirm.json()) as { readonly data: { readonly token: string } };
    const withdrawRes = await post("/api/open-letter/withdraw", { token: wConfirmed.token });
    expect(withdrawRes.status).toBe(200);
    expect((await withdrawRes.json()) as Record<string, unknown>).toMatchObject({
      ok: true,
      data: { withdrawn: true, signatoriesCount: 0, constituenciesCount: 0 },
    });
  }, 30_000);

  // admits: integration: the limit turns on the network the site passes on through three Workers, and only real storage shows whose code a stranger's requests and guesses reach.
  test("nobody on another network can stop a supporter verifying", async () => {
    const email = "supporter@example.com";
    const from = (network: string) => async (path: string, body: object) => {
      const response = await topology.fetch(`/api/open-letter/verify/${path}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json", "cf-connecting-ip": network },
        body: JSON.stringify({ email, purpose: "participate", ...body }),
      });
      return { status: response.status, body: (await response.json()) as any };
    };
    const [supporter, stranger, train] = [from("203.0.113.7"), from("198.51.100.9"), from("192.0.2.44")];
    const { attempt, devCode: code } = (await supporter("start", {})).body.data;

    const asked: number[] = [];
    for (let ask = 0; ask < 6; ask += 1) asked.push((await stranger("start", {})).status);
    expect(asked).toEqual([200, 200, 200, 200, 200, 429]);
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
    for (let guess = 0; guess < 6; guess += 1) expect((await stranger("confirm", { code: wrong })).status).toBe(401);

    // The code held all along still works, on whatever network the supporter has moved to.
    expect(await train("confirm", { code, attempt })).toMatchObject({ status: 200, body: { data: { purpose: "participate" } } });
  }, 30_000);
});
