import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import type { AccountsBinding } from "../../accounts/src/contract.ts";
import { PASSENGER_HEADER } from "../../accounts/src/passenger-header.ts";
import type { ClientsBinding } from "../../clients/src/contract.ts";

// Loaded after the preload has registered its stub: static imports would resolve first.
const { clientNetwork, makeAccountsRoutes } = await import("../src/accounts.ts");
const { clients } = await import("../src/clients.ts");
const { isDevelopersPath, makeDevelopersRoutes } = await import("../src/developers.ts");
const { isConsentPath, makeConsentRoutes } = await import("../src/oauth.ts");

const BEARER = `gbr_01JGBR00000000000000000000_${"s".repeat(43)}`;

const USER = "01JGBR00000000000000000000";
const TICKET = {
  utn: "ABCDEFGH123",
  barcode233: "A".repeat(233),
  originCrs: "PAD",
  destCrs: "CDF",
  travelDate: "2027-01-12",
  farePence: 4520,
  meta: "{}",
};
const PASSKEY = {
  challenge: "A".repeat(43),
  id: "AQID-_9",
  clientDataJSON: "eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIn0",
  attestationObject: "o2NmbXRkbm9uZQ",
};
const DOWN = { ok: false, status: 503, code: "unavailable", error: "unavailable", message: "down" };
const UNREAD = { ok: false, status: 400, code: "invalid_rpc_input", error: "invalid_rpc_input", message: "Invalid RPC input payload" };

/**
 * The routes over a limiter that admits `allow` calls to each key, and Workers that note what they are sent. `down` says
 * which calls get no answer, and `before` is an accounts Worker from before `known`, which refuses a field it does not know.
 */
function gateway({ allow = 1, limited = true, down = (_method: string, _calls: number): boolean => false, before = false } = {}) {
  const calls: unknown[][] = [];
  const keys: string[] = [];
  const limiter = {
    limit: async ({ key }: { readonly key: string }) => {
      keys.push(key);
      return { success: keys.filter((seen) => seen === key).length <= allow };
    },
  };
  const worker = <Binding extends object>() =>
    new Proxy({} as Binding, {
      get: (_target, method) => async (...args: unknown[]) => {
        calls.push([method, ...args]);
        if (down(String(method), calls.filter(([seen]) => seen === method).length)) return DOWN;
        if (before && Object.hasOwn(args[0] as object, "known")) return UNREAD;
        return { ok: true, value: method === "account" ? { userId: USER } : { sent: true } };
      },
    });
  const door = {
    env: limited ? { SIGN_IN_LIMIT: limiter, EMAIL_LIMIT: limiter } : {},
    clients: {
      accounts: clients.accounts({ ACCOUNTS: worker<AccountsBinding>() }),
      registry: clients.registry({ CLIENTS: worker<ClientsBinding>() }),
    },
  };
  const [accountsRoutes, developersRoutes, consentRoutes] = [makeAccountsRoutes(door), makeDevelopersRoutes(door), makeConsentRoutes(door)];
  const route = (request: Request) => {
    const { pathname } = new URL(request.url);
    return (isDevelopersPath(pathname) ? developersRoutes : isConsentPath(pathname) ? consentRoutes : accountsRoutes)(request);
  };
  const ask = (path: string, init: { method?: string; ip?: string; bearer?: string; known?: string; named?: string; body?: unknown } = {}) =>
    route(
      new Request(`https://gateway${path}`, {
        method: init.method ?? "POST",
        headers: {
          "content-type": "application/json",
          ...(init.ip ? { "cf-connecting-ip": init.ip } : {}),
          ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}),
          ...(init.known ? { "x-open-gbr-known": init.known } : {}),
          ...(init.named ? { [PASSENGER_HEADER]: init.named } : {}),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
    );
  return { ask, calls, keys };
}

const erase = (down: (method: string, calls: number) => boolean) => {
  const door = gateway({ down });
  return door.ask("/v1/account", { method: "DELETE", bearer: BEARER }).then(({ status }) => ({
    status,
    asked: door.calls.map(([method]) => method),
    closed: door.calls.at(-1)![1],
  }));
};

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

  // admits: boundary-io: a caller who could name its own network would have as many hours of codes as it liked.
  test("asks for and redeems a code in the name of the caller's network, and takes none from the body", async () => {
    const { ask, calls } = gateway();
    const email = "ada@example.com";
    const network = "2001:db8:0:0::/64";
    for (const [path, body] of [["start", { email }], ["verify", { email, code: "123456" }]] as const) {
      const ip = "2001:db8::1";
      expect((await ask(`/v1/auth/email/${path}`, { ip, body })).status).toBe(200);
      expect(calls.at(-1)![1]).toEqual({ ...body, network });
      expect((await ask(`/v1/auth/email/${path}`, { ip: "2001:db8:1::1", body: { ...body, network } })).status).toBe(400);
    }
    expect(calls).toHaveLength(2);
  });

  // admits: boundary-io: the header is the caller's text, and a stale or broken one must not cost a passenger their sign-in.
  test("passes on what makes a browser known if it is well formed, and refuses nobody for it", async () => {
    const { ask, calls } = gateway({ allow: 9 });
    const known = `1799999999999.${"a".repeat(64)}`;
    for (const sent of [known, "nonsense", `${known}0`]) {
      expect((await ask("/v1/auth/email/start", { body: { email: "ada@example.com" }, known: sent })).status).toBe(200);
    }
    expect(calls.map(([, input]) => (input as { known?: string }).known)).toEqual([known, undefined, undefined]);
  });

  // admits: integration: Workers are deployed and rolled back one by one, and the cookie outlives both by 90 days.
  test("still gets a known browser its code from an accounts Worker that does not know the field", async () => {
    const known = `1799999999999.${"a".repeat(64)}`;
    const body = { email: "ada@example.com" };
    const { ask, calls, keys } = gateway({ before: true });
    expect((await ask("/v1/auth/email/start", { ip: "203.0.113.9", body, known })).status).toBe(200);
    expect(calls.map(([, input]) => input)).toEqual([{ ...body, network: "203.0.113.9", known }, { ...body, network: "203.0.113.9" }]);
    expect(keys).toHaveLength(1);

    const down = gateway({ down: () => true });
    expect((await down.ask("/v1/auth/email/start", { body, known })).status).toBe(503);
    expect(down.calls).toHaveLength(1);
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

  // admits: boundary-io: these routes hand a stranger's text to the vault, so each must refuse without a bearer and forward only a decoded body.
  test("serves tickets and signers to a bearer only, and imports a decoded batch", async () => {
    const { ask, calls } = gateway({ allow: 5 });
    for (const [path, method] of [
      ["/v1/account/tickets", "GET"],
      ["/v1/account/signers", "GET"],
      ["/v1/account/tickets/import", "POST"],
    ] as const) {
      const refused = await ask(path, { method, body: method === "POST" ? { tickets: [] } : undefined });
      expect(refused.status).toBe(401);
    }
    expect(calls).toEqual([]);
    expect((await ask("/v1/account/tickets", { method: "GET", bearer: BEARER })).status).toBe(200);
    expect((await ask("/v1/account/signers", { method: "GET", bearer: BEARER })).status).toBe(200);
    expect((await ask("/v1/account/tickets/import", { bearer: BEARER, body: { tickets: [TICKET] } })).status).toBe(200);
    const endedTicket = { ...TICKET, ended: { how: "changed", replacedBy: "ZZZZZZZZZ99" } };
    expect((await ask("/v1/account/tickets/import", { bearer: BEARER, body: { tickets: [endedTicket] } })).status).toBe(200);
    expect(calls.map(([method]) => method)).toEqual(["tickets", "passkeySigners", "importTickets", "importTickets"]);
    expect(calls[2]![1]).toMatchObject({ import: { tickets: [TICKET] }, presented: { userId: "01JGBR00000000000000000000" } });
    expect(calls[3]![1]).toMatchObject({ import: { tickets: [endedTicket] }, presented: { userId: "01JGBR00000000000000000000" } });
    for (const bad of [
      { tickets: [{ ...TICKET, farePence: 45.5 }] },
      { tickets: [{ ...TICKET, utn: "x" }] },
      { tickets: [{ ...TICKET, ended: { how: "refunded", paidBackPence: -5 } }] },
      { tickets: [{ ...TICKET, ended: { how: "changed", replacedBy: "short" } }] },
      { tickets: [TICKET], extra: 1 },
    ]) {
      expect((await ask("/v1/account/tickets/import", { bearer: BEARER, body: bad })).status).toBe(400);
    }
    expect(calls).toHaveLength(4);
  });

  // admits: boundary-io: every profile route acts for a bearer, so each must refuse without one and forward only a decoded body and the claim.
  test("serves the profile routes to a bearer only and in no other passenger's name, and forwards only decoded input", async () => {
    const { ask, calls } = gateway({ allow: 50 });
    const routes = [
      ["/v1/account/export", "GET", undefined],
      ["/v1/account/passkeys/AQID-_9", "DELETE", undefined],
      ["/v1/account/passkeys/AQID-_9", "PATCH", { label: "Old phone" }],
      ["/v1/account/railcards", "GET", undefined],
      ["/v1/account/railcards", "PUT", { code: "DIS", isDefault: true }],
      ["/v1/account/railcards/YNG", "DELETE", undefined],
      ["/v1/account/commutes", "GET", undefined],
      ["/v1/account/commutes", "PUT", { originCrs: "RDG", destCrs: "PAD" }],
      ["/v1/account/commutes/0b6f1c64-3b0d-4a0e-9d57-2f6a1d6c9a11", "DELETE", undefined],
      ["/v1/account/assist-profile", "GET", undefined],
      ["/v1/account/assist-profile", "PUT", { wheelchair: false, rampNeeded: true, visualAid: false, hearingAid: false, notes: "" }],
      ["/v1/account/delay-repay", "GET", undefined],
      ["/v1/account/delay-repay", "PUT", { scheme: "dr30", autoClaim: true, payout: "bank_transfer" }],
      ["/v1/account/consents", "POST", { purpose: "assist_profile", action: "granted", documentVersion: "v1" }],
      ["/v1/account", "DELETE", undefined],
      ["/v1/account/passkeys/start", "POST", undefined],
      ["/v1/account/passkeys/finish", "POST", PASSKEY],
      ["/v1/account/tickets/import", "POST", { tickets: [TICKET] }],
      ["/v1/account/apps/01JGBR0000000000000000000A", "DELETE", undefined],
    ] as const;
    for (const [path, method, body] of routes) {
      expect((await ask(path, { method, body })).status).toBe(401);
    }
    expect(calls).toEqual([]);
    // A page that still shows the last passenger names them, and nothing is done for the one who is signed in by now.
    for (const [path, method, body] of routes) {
      const refused = await ask(path, { method, bearer: BEARER, named: "01JGBR0000000000000000000B", body });
      expect([path, refused.status, ((await refused.json()) as { code: string }).code]).toEqual([path, 409, "passenger_changed"]);
    }
    expect(calls).toEqual([]);
    for (const [path, method, body] of routes) {
      expect((await ask(path, { method, bearer: BEARER, named: USER, body })).status).toBe(200);
    }
    expect(calls.map(([method]) => method)).toEqual([
      "exportAccount",
      "removePasskey",
      "renamePasskey",
      "railcards",
      "saveRailcard",
      "removeRailcard",
      "commutes",
      "saveCommute",
      "removeCommute",
      "assistProfile",
      "saveAssistProfile",
      "delayRepay",
      "saveDelayRepay",
      "recordConsent",
      "account",
      "builderPortal",
      "deleteAccount",
      "closeBuilder",
      "startPasskeyEnrolment",
      "finishPasskeyEnrolment",
      "importTickets",
      "account",
      "revokeGrant",
    ]);
    expect(calls[2]![1]).toMatchObject({ id: "AQID-_9", label: "Old phone" });
    expect(calls[5]![1]).toMatchObject({ code: "YNG" });
    for (const [path, body] of [
      ["/v1/account/railcards", { code: "XXX", isDefault: false }],
      ["/v1/account/commutes", { originCrs: "rdg", destCrs: "PAD" }],
      ["/v1/account/delay-repay", { scheme: "dr99", autoClaim: true, payout: "bank_transfer" }],
    ] as const) {
      expect((await ask(path, { method: "PUT", bearer: BEARER, body })).status).toBe(400);
    }
    expect((await ask("/v1/account/railcards/XXX", { method: "DELETE", bearer: BEARER })).status).toBe(400);
    for (const label of ["\u0000", "a\u001bb", "Old\u0085phone", " "]) {
      expect((await ask("/v1/account/passkeys/AQID-_9", { method: "PATCH", bearer: BEARER, body: { label } })).status).toBe(400);
    }
    expect(calls).toHaveLength(routes.length + 4);
  });

  // admits: integration: a caller past its limit must be refused before its bearer is read or the accounts Worker hears of it, and nothing else pins that order on a member route.
  test("counts a member route before it reads the bearer", async () => {
    const counted = [
      ["/v1/account", "DELETE", undefined],
      ["/v1/account/passkeys/AQID-_9", "DELETE", undefined],
      ["/v1/account/passkeys/AQID-_9", "PATCH", { label: "Old phone" }],
      ["/v1/account/apps/01JGBR0000000000000000000A", "DELETE", undefined],
      ["/v1/account/tickets/import", "POST", { tickets: [TICKET] }],
      ["/v1/account/consents", "POST", { purpose: "assist_profile", action: "granted", documentVersion: "v1" }],
      ["/v1/account/railcards", "PUT", { code: "DIS", isDefault: true }],
      ["/v1/account/railcards/YNG", "DELETE", undefined],
      ["/v1/account/commutes", "PUT", { originCrs: "RDG", destCrs: "PAD" }],
      ["/v1/account/commutes/0b6f1c64-3b0d-4a0e-9d57-2f6a1d6c9a11", "DELETE", undefined],
      ["/v1/account/assist-profile", "PUT", { wheelchair: false, rampNeeded: true, visualAid: false, hearingAid: false, notes: "" }],
      ["/v1/account/delay-repay", "PUT", { scheme: "dr30", autoClaim: true, payout: "bank_transfer" }],
    ] as const;
    for (const [path, method, body] of counted) {
      const { ask, calls } = gateway();
      const ip = "203.0.113.9";
      expect({ path, status: (await ask(path, { method, bearer: BEARER, body, ip })).status }).toEqual({ path, status: 200 });
      const asked = calls.length;
      expect({ path, status: (await ask(path, { method, body, ip })).status }).toEqual({ path, status: 429 });
      expect(calls).toHaveLength(asked);
      const unlimited = gateway({ limited: false });
      expect({ path, status: (await unlimited.ask(path, { method, body })).status }).toEqual({ path, status: 503 });
      expect(unlimited.calls).toEqual([]);
    }
  });

  // admits: boundary-io: a path that names an app, passkey, Railcard or commute would give each its own allowance.
  test("counts revokes, removals and renames by network, whatever they name", async () => {
    const { ask, calls } = gateway();
    const revoke = (id: string) => ask(`/v1/account/apps/${id}`, { method: "DELETE", bearer: BEARER, ip: "203.0.113.9" });
    expect((await revoke(USER)).status).toBe(200);
    const asked = calls.length;
    expect((await revoke("01JGBR0000000000000000000A")).status).toBe(429);
    expect(calls).toHaveLength(asked);
    const shut = (id: string) => ask(`/v1/account/passkeys/${id}`, { method: "DELETE", bearer: BEARER, ip: "203.0.113.9" });
    expect([(await shut("AAAA")).status, (await shut("BBBB")).status]).toEqual([200, 429]);
    const renames = gateway();
    const rename = (id: string, from = renames) => from.ask(`/v1/account/passkeys/${id}`, { method: "PATCH", bearer: BEARER, ip: "203.0.113.9", body: { label: "Old phone" } });
    expect([(await rename("AAAA")).status, (await rename("BBBB")).status]).toEqual([200, 429]);
    for (const [collection, first, second] of [
      ["railcards", "YNG", "DIS"],
      ["commutes", "0b6f1c64-3b0d-4a0e-9d57-2f6a1d6c9a11", "7c1e8a2b-5d4f-4e19-8b30-9a6c2f0d4e55"],
    ]) {
      const removals = gateway();
      const remove = (name: string) => removals.ask(`/v1/account/${collection}/${name}`, { method: "DELETE", bearer: BEARER, ip: "203.0.113.9" });
      expect([(await remove(first!)).status, (await remove(second!)).status]).toEqual([200, 429]);
    }
    const unlimited = gateway({ limited: false });
    expect((await unlimited.ask(`/v1/account/apps/${USER}`, { method: "DELETE", bearer: BEARER })).status).toBe(503);
    expect((await rename("AAAA", unlimited)).status).toBe(503);
    expect(unlimited.calls).toEqual([]);
  });

  // admits: integration: two Workers and an order between them; an account deleted with its apps still up can never come back for them.
  test("deletes an account only when its apps can go too", async () => {
    expect(await erase((method) => method === "builderPortal")).toMatchObject({ status: 503, asked: ["account", "builderPortal"] });
    expect((await erase((method) => method === "deleteAccount")).asked).not.toContain("closeBuilder");
    expect(await erase((method, calls) => method === "closeBuilder" && calls < 3)).toMatchObject({
      status: 200,
      closed: { builder: USER },
    });
  });
});

describe("the answer to an app that asks", () => {
  // admits: integration: a consent given for another passenger lets an app act for somebody who never agreed to it.
  test("is taken for the session's own passenger, and in no other's name", async () => {
    const { ask, calls } = gateway({ allow: 9 });
    const answer = { bearer: BEARER, body: { request: "r", allow: true } };
    const refused = await ask("/v1/oauth/decision", { ...answer, named: "01JGBR0000000000000000000B" });
    expect([refused.status, ((await refused.json()) as { code: string }).code]).toEqual([409, "passenger_changed"]);
    expect(calls).toEqual([]);
    expect((await ask("/v1/oauth/decision", { ...answer, named: USER })).status).toBe(200);
    expect(calls.at(-1)!.slice(0, 2)).toMatchObject(["decideConsent", { passenger: USER, request: "r", allow: true }]);
  });
});

describe("developer routes", () => {
  const APP = "01JGBR0000000000000000000A";
  const app = { mode: "spa", name: "A", contactEmail: "ops@app.example", origins: ["https://app.example"], redirectUris: ["https://app.example/cb"] };

  // admits: integration: the builder is whoever the accounts Worker says, and a route that took one from its caller would hand over any app.
  test("act for the session's own user, for nobody without one and in no other passenger's name", async () => {
    const { ask, calls } = gateway({ allow: 99 });
    const routes = [
      ["/v1/developers", "GET", undefined, "builderPortal", {}],
      ["/v1/developers/github/start", "POST", undefined, "startGithubLink", {}],
      ["/v1/developers/github/finish", "POST", { code: "c", state: "s".repeat(43) }, "finishGithubLink", { code: "c" }],
      ["/v1/developers/github", "DELETE", undefined, "unlinkGithub", {}],
      ["/v1/developers/apps", "POST", app, "registerApp", { app }],
      [`/v1/developers/apps/${APP}`, "PUT", app, "updateApp", { clientId: APP, app }],
      [`/v1/developers/apps/${APP}`, "DELETE", undefined, "deleteApp", { clientId: APP }],
      [`/v1/developers/apps/${APP}/contact/start`, "POST", undefined, "startContact", { clientId: APP }],
      [`/v1/developers/apps/${APP}/contact/verify`, "POST", { code: "123456" }, "verifyContact", { clientId: APP, code: "123456" }],
    ] as const;
    for (const [path, method, body] of routes) {
      expect((await ask(path, { method, body })).status).toBe(401);
      const refused = await ask(path, { method, bearer: BEARER, named: "01JGBR0000000000000000000B", body });
      expect([path, refused.status, ((await refused.json()) as { code: string }).code]).toEqual([path, 409, "passenger_changed"]);
    }
    expect(calls).toEqual([]);
    for (const [path, method, body, called, sent] of routes) {
      expect({ path, status: (await ask(path, { method, bearer: BEARER, named: USER, body })).status }).toEqual({ path, status: 200 });
      expect(calls.at(-1)!.slice(0, 2)).toMatchObject([called, { builder: USER, ...sent }]);
    }
    const asked = calls.length;
    expect((await ask("/v1/developers/apps", { bearer: BEARER, body: { ...app, builder: APP } })).status).toBe(400);
    expect(calls).toHaveLength(asked);
  });

  // admits: boundary-io: a path that names an app would give each app its own allowance, and mail goes out on one of these.
  test("are counted by network, whichever app they name", async () => {
    const { ask, calls } = gateway();
    const start = (id: string) => ask(`/v1/developers/apps/${id}/contact/start`, { bearer: BEARER, ip: "203.0.113.9" });
    expect((await start(APP)).status).toBe(200);
    const asked = calls.length;
    expect((await start(USER)).status).toBe(429);
    expect(calls).toHaveLength(asked);
    const unlimited = gateway({ limited: false });
    expect((await unlimited.ask("/v1/developers/apps", { bearer: BEARER, body: app })).status).toBe(503);
    expect(unlimited.calls).toEqual([]);
  });
});
