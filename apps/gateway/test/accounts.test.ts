import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import type { AccountsBinding } from "../../accounts/src/contract.ts";

// Loaded after the preload has registered its stub: static imports would resolve first.
const { clientNetwork, makeAccountsRoutes } = await import("../src/accounts.ts");

const BEARER = `gbr_01JGBR00000000000000000000_${"s".repeat(43)}`;

/** The routes over a limiter that admits `allow` calls to each key, and an accounts Worker that notes what it is sent. */
function gateway({ allow = 1, limited = true } = {}) {
  const calls: unknown[][] = [];
  const keys: string[] = [];
  const limiter = {
    limit: async ({ key }: { readonly key: string }) => {
      keys.push(key);
      return { success: keys.filter((seen) => seen === key).length <= allow };
    },
  };
  const accounts = new Proxy({} as AccountsBinding, {
    get: (_target, method) => async (...args: unknown[]) => {
      calls.push([method, ...args]);
      return { ok: true, value: { sent: true } };
    },
  });
  const route = makeAccountsRoutes(() => ({
    ACCOUNTS: accounts,
    ...(limited ? { SIGN_IN_LIMIT: limiter, EMAIL_LIMIT: limiter } : {}),
  }));
  const ask = (path: string, init: { method?: string; ip?: string; bearer?: string; body?: unknown } = {}) =>
    route(
      new Request(`https://gateway${path}`, {
        method: init.method ?? "POST",
        headers: {
          "content-type": "application/json",
          ...(init.ip ? { "cf-connecting-ip": init.ip } : {}),
          ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
    );
  return { ask, calls, keys };
}

describe("passenger sign-in routes", () => {
  // admits: algorithmic: one home holds 2^64 IPv6 addresses, so the prefix arithmetic decides whether the limit limits anyone.
  test("counts a caller by IPv4 address or IPv6 /64, however it is written", () => {
    expect(clientNetwork("203.0.113.9")).toBe("203.0.113.9");
    for (const same of ["2001:db8:0:7::1", "2001:0DB8:0000:0007:ffff:1:2:3", "2001:db8::7:9:9:9:9"]) {
      expect(clientNetwork(same)).toBe("2001:db8:0:7::/64");
    }
    expect(clientNetwork("2001:db8:0:8::1")).toBe("2001:db8:0:8::/64");
    expect(clientNetwork("::1")).toBe("0:0:0:0::/64");
    expect(clientNetwork("2001:db8::")).toBe("2001:db8:0:0::/64");
    expect(clientNetwork(null)).toBe("unknown");
  });

  // admits: boundary-io: these routes write storage or send mail for anyone who asks, so a refusal has to come before the call, and an absent limiter must not mean no limit.
  test("refuses a network past its limit, and everyone when there is no limiter", async () => {
    const open: readonly (readonly [string, unknown?])[] = [
      ["/v1/auth/passkey/register/start"],
      ["/v1/auth/passkey/start"],
      ["/v1/auth/email/start", { email: "ada@example.com" }],
      ["/v1/auth/email/verify", { email: "ada@example.com", code: "123456" }],
    ];
    for (const [path, body] of open) {
      const { ask, calls } = gateway();
      expect((await ask(path, { ip: "2001:db8::1", body })).status).toBe(200);
      const refused = await ask(path, { ip: "2001:db8::2", body });
      expect(refused.status).toBe(429);
      expect(refused.headers.get("retry-after")).toBe("60");
      expect(await refused.json()).toMatchObject({ code: "rate_limited" });
      expect((await ask(path, { ip: "2001:db8:1::1", body })).status).toBe(200);
      expect(calls).toHaveLength(2);

      const unlimited = gateway({ limited: false });
      expect((await unlimited.ask(path, { body })).status).toBe(503);
      expect(unlimited.calls).toEqual([]);
    }
  });

  // admits: boundary-io: the header is the caller's text, and only a well-formed bearer's hash may go further.
  test("sends on the hash of a bearer and never the bearer, and refuses anything else", async () => {
    const { ask, calls } = gateway();
    for (const bearer of [undefined, "nonsense", `${BEARER}x`]) {
      const refused = await ask("/v1/account", { method: "GET", ...(bearer ? { bearer } : {}) });
      expect(refused.status).toBe(401);
      expect(await refused.json()).toMatchObject({ code: "unauthenticated" });
    }
    expect(calls).toEqual([]);
    expect((await ask("/v1/account", { method: "GET", bearer: BEARER })).status).toBe(200);
    expect(calls[0]!.slice(0, 2)).toMatchObject([
      "account",
      { userId: "01JGBR00000000000000000000", credentialHash: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    expect(JSON.stringify(calls)).not.toContain("sss");
  });
});
