import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import type { CampaignBinding } from "../../campaign/src/contract.ts";

// Loaded after the preload has registered its stub: static imports would resolve first.
const { clients } = await import("../src/clients.ts");
const { makeCampaignRoutes } = await import("../src/campaign.ts");

function gateway() {
  const calls: unknown[][] = [];
  const limiter = { limit: async () => ({ success: true }) };
  const worker = new Proxy({} as CampaignBinding, {
    get: (_target, method) => async (...args: unknown[]) => {
      calls.push([method, ...args]);
      return { ok: true, value: { sent: true } };
    },
  });
  const routes = makeCampaignRoutes({
    env: { EMAIL_LIMIT: limiter, CAMPAIGN_LIMIT: limiter },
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
