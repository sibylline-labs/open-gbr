import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import type { CampaignBinding } from "../../campaign/src/contract.ts";

// Loaded after the preload has registered its stub: static imports would resolve first.
const { clients } = await import("../src/clients.ts");
const { makeCampaignRoutes } = await import("../src/campaign.ts");

function gateway(limiters: { EMAIL_LIMIT?: { limit: () => Promise<{ success: boolean }> }; CAMPAIGN_LIMIT?: { limit: () => Promise<{ success: boolean }> } } | "allow" = "allow") {
  const calls: unknown[][] = [];
  const limiter = { limit: async () => ({ success: true }) };
  const worker = new Proxy({} as CampaignBinding, {
    get: (_target, method) => async (...args: unknown[]) => {
      calls.push([method, ...args]);
      return { ok: true, value: { sent: true } };
    },
  });
  const routes = makeCampaignRoutes({
    env: limiters === "allow" ? { EMAIL_LIMIT: limiter, CAMPAIGN_LIMIT: limiter } : limiters,
    clients: { campaign: clients.campaign({ CAMPAIGN: worker }) },
  });
  const ask = (path: string, ip: string, body: unknown) =>
    routes(
      new Request(`https://gateway${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": ip },
        body: JSON.stringify(body),
      }),
    );
  return { ask, calls };
}

describe("open letter verification routes", () => {
  // admits: boundary-io: a caller who could name its own network would have as many hours of codes as it liked.
  test("asks for and redeems a code in the name of the caller's network, and takes none from the body", async () => {
    const { ask, calls } = gateway();
    const network = "2001:db8:0:0::/64";
    const email = "ada@example.com";
    const start = { email, purpose: "participate" };
    const confirm = { email, purpose: "participate", code: "123456", attempt: "01MB959S7D07GWEDBPK8V7J5T3" };
    for (const [path, body] of [["start", start], ["confirm", confirm]] as const) {
      const ip = "2001:db8::1";
      expect((await ask(`/v1/open-letter/verify/${path}`, ip, body)).status).toBe(200);
      expect(calls.at(-1)![1]).toEqual({ ...body, network });
      expect((await ask(`/v1/open-letter/verify/${path}`, "2001:db8:1::1", { ...body, network })).status).toBe(400);
    }
    expect(calls).toHaveLength(2);
  });
});

describe("open letter verification limiters", () => {
  const refuse = { limit: async () => ({ success: false }) };
  const start = { email: "ada@example.com", purpose: "participate" };
  const confirm = { ...start, code: "123456", attempt: "01MB959S7D07GWEDBPK8V7J5T3" };
  const cases = [
    ["start", start, "EMAIL_LIMIT"],
    ["confirm", confirm, "CAMPAIGN_LIMIT"],
  ] as const;

  // admits: boundary-io: dropping the limiter from a verification route leaves code sending and guessing unmetered, and no other test notices.
  test("refuses with 503 and never reaches the campaign Worker when the limiter is unbound", async () => {
    for (const [path, body] of cases) {
      const { ask, calls } = gateway({});
      expect((await ask(`/v1/open-letter/verify/${path}`, "2001:db8::1", body)).status).toBe(503);
      expect(calls).toHaveLength(0);
    }
  });

  // admits: boundary-io: the route must consult its own limiter, not merely any limiter.
  test("refuses and never reaches the campaign Worker when its own limiter refuses", async () => {
    for (const [path, body, name] of cases) {
      const { ask, calls } = gateway({ EMAIL_LIMIT: { limit: async () => ({ success: true }) }, CAMPAIGN_LIMIT: { limit: async () => ({ success: true }) }, [name]: refuse });
      const status = (await ask(`/v1/open-letter/verify/${path}`, "2001:db8::1", body)).status;
      expect(status).toBe(429);
      expect(calls).toHaveLength(0);
    }
  });
});
