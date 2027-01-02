import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { AppDetails, TokenForm, TokenReply } from "../src/contract.ts";
import { makeKey, nowSeconds, read, s256, type TestKey } from "./support/keys.ts";
import { DAY, makeWorld, MINUTE, type World } from "./support/world.ts";

const ADA = "01JGBR0000000000000000000A";
const BOB = "01JGBR0000000000000000000B";
const ORIGIN = "https://app.example";
const CALLBACK = `${ORIGIN}/callback?from=gbr`;
const ISSUER = "https://rail.example";
const API = "https://api.rail.example";
const VERIFIER = "a-verifier-long-enough-for-rfc-7636-0123456789";
const TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

type Form = Partial<TokenForm>;
const spa: AppDetails = { mode: "spa", name: "Cheap Trains", contactEmail: "ops@app.example", origins: [ORIGIN], redirectUris: [CALLBACK] };
const bff = (auth: object) => ({ mode: "bff", name: "Server", contactEmail: "ops@app.example", auth }) as AppDetails;

function value<A>(result: { readonly ok: true; readonly value: A } | { readonly ok: false; readonly code: string }): A {
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  return result.value;
}
const refusal = (reply: TokenReply) => (reply.issued ? "issued" : reply.error);

let signing: TestKey;
beforeAll(async () => {
  signing = await makeKey("unused");
});
const open = (settings = {}, from?: number) => makeWorld({ OAUTH_JWT_SIGNING_KEY: `v1:${signing.pkcs8}`, ...settings }, from);

async function active(world: World, app: AppDetails = spa): Promise<string> {
  const { clientId } = value(await world.clients.registerApp({ builder: ADA, app }));
  value(await world.clients.startContact({ builder: ADA, clientId }));
  value(await world.clients.verifyContact({ builder: ADA, clientId, code: world.mail.at(-1)!.subject.slice(0, 6) }));
  await world.settle();
  return clientId;
}

async function asking(clientId: string, over: Readonly<Record<string, string | null>> = {}): Promise<string> {
  const query = {
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: await s256(VERIFIER),
    code_challenge_method: "S256",
    scope: "rail:read account:read",
    state: "007",
    ...over,
  };
  const given = Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== null);
  return Buffer.from(new URLSearchParams(given).toString()).toString("base64url");
}
const agree = async ({ clients }: World, request: string, passenger = BOB) =>
  new URL(value(await clients.decideConsent({ passenger, request, allow: true })).to).searchParams;
const codeFor = async (world: World, clientId: string) => (await agree(world, await asking(clientId))).get("code")!;

const ask = async ({ clients }: World, form: Form, origin: string | null = ORIGIN) =>
  value(await clients.exchangeToken({ form, origin }));
const redeem = (world: World, clientId: string, code: string, over: Form = {}, origin: string | null = ORIGIN) =>
  ask(world, { grant_type: "authorization_code", client_id: clientId, code, code_verifier: VERIFIER, ...over }, origin);
const refresh = (world: World, clientId: string, refresh_token: string, over: Form = {}, origin: string | null = ORIGIN) =>
  ask(world, { grant_type: "refresh_token", client_id: clientId, refresh_token, ...over }, origin);
function granted(reply: TokenReply) {
  if (!reply.issued) throw new Error(`refused: ${reply.error}: ${reply.description}`);
  return { ...reply, refresh_token: reply.refresh_token ?? "" };
}

describe("asking a passenger", () => {
  // admits: algorithmic: each check is its own branch, and the wrong order would send a passenger to an address nobody registered.
  test("sends nobody anywhere until the app and its address are known", async () => {
    const world = open();
    const clientId = await active(world);
    const server = await active(world, bff({ kind: "jwk", keys: [(await makeKey("k")).jwk] }));
    const view = async (over: Record<string, string | null>) =>
      value(await world.clients.consentView({ request: await asking(clientId, over) }));

    expect(await view({})).toEqual({ kind: "ask", name: "Cheap Trains", returnsTo: ORIGIN, scopes: ["rail:read", "account:read"] });
    expect(await view({ scope: null })).toMatchObject({ kind: "ask", scopes: ["rail:read", "live:read"] });

    for (const [reason, over] of [
      ["unknown_app", { client_id: ADA }],
      ["unknown_app", { client_id: "https://app.example/client.json" }],
      ["unknown_app", { client_id: server }],
      ["unknown_redirect", { redirect_uri: null }],
      ["unknown_redirect", { redirect_uri: `${ORIGIN}/callback` }],
      ["unknown_redirect", { redirect_uri: `${CALLBACK}&next=https://evil.example` }],
      ["malformed", { state: "x".repeat(1025) }],
    ] as const) {
      expect({ over, view: await view(over) }).toEqual({ over, view: { kind: "refused", reason, back: null } });
    }
    const twice = Buffer.from(`client_id=${clientId}&client_id=${ADA}`).toString("base64url");
    for (const request of ["", "!", twice]) {
      const answer = await world.clients.consentView({ request });
      expect(answer.ok ? answer.value : answer.status).toEqual(request === "!" ? 400 : { kind: "refused", reason: "malformed", back: null });
    }

    for (const [error, over] of [
      ["unsupported_response_type", { response_type: "token" }],
      ["invalid_request", { code_challenge_method: "plain" }],
      ["invalid_request", { code_challenge_method: null }],
      ["invalid_request", { code_challenge: null }],
      ["invalid_request", { response_mode: "fragment" }],
      ["invalid_scope", { scope: "rail:read tickets:issue" }],
      ["invalid_target", { resource: "https://other.example" }],
    ] as const) {
      const shown = await view(over);
      if (shown.kind !== "refused" || shown.back === null) throw new Error("expected a way back");
      expect(shown.back.startsWith(`${CALLBACK}&`)).toBe(true);
      expect(Object.fromEntries(new URL(shown.back).searchParams)).toEqual({ from: "gbr", error, state: "007", iss: ISSUER });
      // What the page was not asked cannot be agreed to.
      expect(await world.clients.decideConsent({ passenger: BOB, request: await asking(clientId, over), allow: true })).toMatchObject({ code: "consent_refused" });
    }
    const denied = value(await world.clients.decideConsent({ passenger: BOB, request: await asking(clientId), allow: false }));
    expect(new URL(denied.to).searchParams.get("error")).toBe("access_denied");
    expect(world.names().filter((name) => name.startsWith("grants/"))).toEqual([]);

    value(await world.clients.suspendApp({ clientId }));
    expect(await view({})).toEqual({ kind: "refused", reason: "app_not_active", back: null });
  });
});

describe("a passenger's tokens", () => {
  // admits: integration: consent, the app's object and the passenger's object, and the token the gateway will read.
  test("say who, for which app and for what, and keep only hashes here", async () => {
    const world = open();
    const clientId = await active(world);
    const answer = await agree(world, await asking(clientId));
    expect([answer.get("state"), answer.get("iss"), answer.get("from")]).toEqual(["007", ISSUER, "gbr"]);
    const reply = granted(await redeem(world, clientId, answer.get("code")!, { redirect_uri: CALLBACK }));
    const claims = read(reply.access_token);
    expect(claims).toEqual({
      iss: ISSUER,
      aud: API,
      client_id: clientId,
      sub: BOB,
      scope: "rail:read account:read",
      iat: expect.any(Number),
      exp: claims.iat + 300,
      jti: expect.any(String),
    });
    const held = world.held(`grants/user:${BOB}`);
    for (const secret of [answer.get("code")!, reply.refresh_token]) expect(held).not.toContain(secret);
  });

  // admits: algorithmic: a copied code or token is only seen by its second use, and what ends is another row's.
  test("end with their whole grant when a code or a refresh token is used twice", async () => {
    const world = open();
    const clientId = await active(world);
    const other = granted(await redeem(world, clientId, await codeFor(world, clientId)));

    const code = await codeFor(world, clientId);
    const first = granted(await redeem(world, clientId, code));
    expect(refusal(await redeem(world, clientId, code))).toBe("invalid_grant");
    expect(refusal(await refresh(world, clientId, first.refresh_token))).toBe("invalid_grant");

    const one = granted(await redeem(world, clientId, await codeFor(world, clientId)));
    const two = granted(await refresh(world, clientId, one.refresh_token));
    const three = granted(await refresh(world, clientId, two.refresh_token));
    await world.settle(29 * DAY);
    expect(refusal(await refresh(world, clientId, one.refresh_token))).toBe("invalid_grant");
    expect(refusal(await refresh(world, clientId, three.refresh_token))).toBe("invalid_grant");
    // The passenger's other grant is not the one that was copied.
    granted(await refresh(world, clientId, other.refresh_token));
  });

  // admits: integration: only the real objects show that the second of two overlapping calls finds the first one's write.
  test("are issued to one of two requests that arrive together", async () => {
    const world = open();
    const clientId = await active(world);
    const code = await codeFor(world, clientId);
    const redeemed = await Promise.all([redeem(world, clientId, code), redeem(world, clientId, code)]);
    expect(redeemed.map(refusal).toSorted()).toEqual(["invalid_grant", "issued"]);

    const { refresh_token } = granted(await redeem(world, clientId, await codeFor(world, clientId)));
    const rotated = await Promise.all([refresh(world, clientId, refresh_token), refresh(world, clientId, refresh_token)]);
    expect(rotated.map(refusal).toSorted()).toEqual(["invalid_grant", "issued"]);
  });

  // admits: algorithmic: each refusal is its own branch, and one that spent the code would lock an honest app out.
  test("are refused without spending anything", async () => {
    const world = open();
    const clientId = await active(world);
    const elsewhere = await active(world, { ...spa, origins: ["https://b.example"], redirectUris: ["https://b.example/cb"] } as AppDetails);
    const code = await codeFor(world, clientId);
    for (const [error, over, origin] of [
      ["invalid_request", {}, null],
      ["invalid_request", {}, "https://app.example.evil.example"],
      ["invalid_request", { code_verifier: undefined }, ORIGIN],
      ["invalid_grant", { code_verifier: `${VERIFIER}x` }, ORIGIN],
      ["invalid_grant", { code_verifier: await s256(VERIFIER) }, ORIGIN],
      ["invalid_grant", { code_verifier: "short" }, ORIGIN],
      ["invalid_grant", { redirect_uri: `${ORIGIN}/callback` }, ORIGIN],
      ["invalid_grant", { client_id: elsewhere }, "https://b.example"],
      ["invalid_client", { client_id: ADA }, ORIGIN],
      ["invalid_target", { resource: "https://other.example" }, ORIGIN],
    ] as const) {
      const { code_verifier: verifier, ...rest } = { code_verifier: VERIFIER, ...over };
      const form = { grant_type: "authorization_code", client_id: clientId, code, ...rest, ...(verifier === undefined ? {} : { code_verifier: verifier }) };
      expect({ over, origin, got: refusal(await ask(world, form, origin)) }).toEqual({ over, origin, got: error });
    }
    value(await world.clients.suspendApp({ clientId }));
    expect(refusal(await redeem(world, clientId, code))).toBe("invalid_grant");
    value(await world.clients.reinstateApp({ clientId }));
    const { refresh_token } = granted(await redeem(world, clientId, code));

    expect(refusal(await refresh(world, clientId, refresh_token, {}, "https://b.example"))).toBe("invalid_request");
    expect(refusal(await refresh(world, elsewhere, refresh_token, {}, "https://b.example"))).toBe("invalid_grant");
    expect(refusal(await refresh(world, clientId, refresh_token, { scope: "rail:write" }))).toBe("invalid_scope");
    value(await world.clients.suspendApp({ clientId }));
    expect(refusal(await refresh(world, clientId, refresh_token))).toBe("invalid_grant");
    value(await world.clients.reinstateApp({ clientId }));
    // Fewer scopes last for one access token. The grant keeps what was agreed.
    const narrow = granted(await refresh(world, clientId, refresh_token, { scope: "rail:read live:read" }));
    expect(narrow.scope).toBe("rail:read");
    expect(granted(await refresh(world, clientId, narrow.refresh_token)).scope).toBe("rail:read account:read");

    const unsigned = makeWorld();
    const waiting = await active(unsigned);
    const kept = await codeFor(unsigned, waiting);
    expect(await unsigned.clients.exchangeToken({ form: { grant_type: "authorization_code", client_id: waiting, code: kept, code_verifier: VERIFIER }, origin: ORIGIN })).toMatchObject({ ok: false, status: 503 });
    expect(unsigned.held(`grants/user:${BOB}`)).toContain('"grant_id":null');
  });

  // admits: algorithmic: both lifetimes are clock arithmetic in the object, and the sweep must leave nothing behind.
  test("run out: a code in a minute, a refresh token in 30 days", async () => {
    const world = open();
    const clientId = await active(world);
    const late = await codeFor(world, clientId);
    await world.settle(MINUTE);
    expect(refusal(await redeem(world, clientId, late))).toBe("invalid_grant");
    const { refresh_token } = granted(await redeem(world, clientId, await codeFor(world, clientId)));
    await world.settle(30 * DAY);
    expect(refusal(await refresh(world, clientId, refresh_token))).toBe("invalid_grant");
    await world.settle(DAY);
    expect(world.held(`grants/user:${BOB}`)).not.toContain(clientId);
  });

  // admits: integration: the app, the builder and each passenger are separate objects, told by jobs that can fail part way.
  test("end when the app is deleted or the passenger's account closes", async () => {
    const world = open();
    const [gone, stays] = [await active(world), await active(world)];
    const [mine, theirs] = [await codeFor(world, gone), await codeFor(world, stays)];
    granted(await redeem(world, gone, mine));
    const kept = granted(await redeem(world, stays, theirs));

    let failures = 1;
    world.onCall((_object, method, when) => {
      if (method === "retireClient" && when === "after" && failures > 0) {
        failures -= 1;
        throw new Error("the answer was lost");
      }
    });
    value(await world.clients.deleteApp({ builder: ADA, clientId: gone }));
    await world.settle();
    expect(failures).toBe(0);
    await world.settle(5 * MINUTE);
    // A used code and the retirement tombstone name the deleted app, and neither lets it do anything.
    const grantsOfBob = world.sql(`grants/user:${BOB}`);
    expect(grantsOfBob.exec("SELECT client_id FROM grants").toArray()).toEqual([{ client_id: stays }]);
    expect(world.held(`client:${gone}`)).not.toContain(BOB);
    const next = granted(await refresh(world, stays, kept.refresh_token));

    const request = await asking(stays);
    value(await world.clients.closeBuilder({ builder: BOB }));
    await world.settle();
    expect(refusal(await refresh(world, stays, next.refresh_token))).toBe("invalid_grant");
    expect(world.held(`grants/user:${BOB}`)).not.toContain(stays);
    expect(await world.clients.decideConsent({ passenger: BOB, request, allow: true })).toMatchObject({ code: "consent_refused" });
  });

  // admits: integration: one passenger who cannot be reached would otherwise keep everyone after them granted.
  test("end for the rest when one passenger cannot be told, from a job written before Hera's registry", async () => {
    const world = open();
    const clientId = await active(world);
    for (const passenger of [ADA, BOB]) {
      granted(await redeem(world, clientId, (await agree(world, await asking(clientId), passenger)).get("code")!));
    }
    let told = 0;
    world.onCall((object, method, when) => {
      if (method !== "retireClient" || when !== "before") return;
      told += 1;
      if (object.endsWith(`user:${ADA}`)) throw new Error("that object is down");
    });
    value(await world.clients.deleteApp({ builder: ADA, clientId }));
    world.sql(`client:${clientId}`).exec("UPDATE _hera_jobs SET name = 'revoke' WHERE name = 'endGrants'");
    await world.settle();
    expect(told).toBe(2);
    expect(world.held(`client:${clientId}`)).toContain(ADA);
    expect(world.held(`client:${clientId}`)).not.toContain(BOB);
  });

  // admits: integration: whoever holds only a used secret could otherwise end a passenger's grant.
  test("are not ended by a used code shown without its verifier", async () => {
    const world = open();
    const clientId = await active(world);
    const code = await codeFor(world, clientId);
    const first = granted(await redeem(world, clientId, code));
    expect(refusal(await redeem(world, clientId, code, { code_verifier: "x".repeat(43) }))).toBe("invalid_grant");
    granted(await refresh(world, clientId, first.refresh_token));
  });

  // admits: algorithmic: the list is capped, and a cap on grants would let one app that signs in often hide another.
  test("are listed by app, however many grants one app holds", async () => {
    const world = open();
    const [often, once] = [await active(world), await active(world)];
    for (let at = 0; at < 201; at += 1) granted(await redeem(world, often, await codeFor(world, often)));
    await world.settle(MINUTE);
    granted(await redeem(world, once, await codeFor(world, once)));
    const { apps } = value(await world.clients.listGrants({ passenger: BOB }));
    expect(apps.map(({ clientId }) => clientId as string)).toEqual([often, once]);
  });

  // admits: integration: a consent is live before its code is exchanged, and a passenger has to be able to end it then.
  test("are listed and revocable while the code is still unredeemed", async () => {
    const world = open();
    const clientId = await active(world);
    const code = await codeFor(world, clientId);
    const listed = async () => value(await world.clients.listGrants({ passenger: BOB })).apps;
    expect(await listed()).toMatchObject([{ clientId, scopes: ["rail:read", "account:read"], grantedAt: "2027-01-04T09:00:01.000Z" }]);
    value(await world.clients.revokeGrant({ passenger: BOB, clientId }));
    expect(await listed()).toEqual([]);
    expect(refusal(await redeem(world, clientId, code))).toBe("invalid_grant");
    await codeFor(world, clientId);
    await world.settle(MINUTE);
    expect(await listed()).toEqual([]);
  });

  // admits: integration: an app can be deleted between the consent that names it and the code that follows.
  test("cannot come of a consent that the app's deletion overtook", async () => {
    const world = open();
    const clientId = await active(world);
    let overtaken = false;
    world.onCall(async (_object, method, when) => {
      if (method !== "storeCode" || when !== "before" || overtaken) return;
      overtaken = true;
      value(await world.clients.deleteApp({ builder: ADA, clientId }));
      await world.settle();
    });
    const request = await asking(clientId);
    expect(await world.clients.decideConsent({ passenger: BOB, request, allow: true })).toMatchObject({ code: "consent_refused" });
    expect(overtaken).toBe(true);
  });
});

const assertion = (clientId: string, over: object = {}) => ({
  iss: clientId,
  sub: clientId,
  aud: ISSUER,
  exp: nowSeconds() + 300,
  jti: crypto.randomUUID(),
  ...over,
});
const present = (world: World, client_assertion: string, over: Form = {}) =>
  ask(world, { grant_type: "client_credentials", client_assertion_type: TYPE, client_assertion, ...over }, null);

describe("a server app", () => {
  // admits: boundary-io: the assertion comes from outside, and each claim that is not looked at is a way in.
  test("proves itself with its own key, for this server, once", async () => {
    // Assertions are dated by the real clock, and their ids are kept by the object's.
    const world = open({}, Date.now());
    const [key, next, stranger] = [await makeKey("one"), await makeKey("two"), await makeKey("one")];
    const clientId = await active(world, bff({ kind: "jwk", keys: [key.jwk, next.jwk] }));
    const once = await key.sign(assertion(clientId));
    const reply = granted(await present(world, once));
    expect(reply).toMatchObject({ scope: "rail:read live:read", refresh_token: "" });
    expect(read(reply.access_token)).toMatchObject({ client_id: clientId, aud: API });
    expect(read(reply.access_token)).not.toHaveProperty("sub");
    expect(refusal(await present(world, once))).toBe("invalid_client");
    const both = await next.sign(assertion(clientId));
    const raced = await Promise.all([present(world, both), present(world, both)]);
    expect(raced.map(refusal).toSorted()).toEqual(["invalid_client", "issued"]);

    for (const [name, jwt] of [
      ["another key", await stranger.sign(assertion(clientId))],
      ["for the API", await key.sign(assertion(clientId, { aud: API }))],
      ["for two servers", await key.sign(assertion(clientId, { aud: [ISSUER, "https://evil.example"] }))],
      ["for nobody", await key.sign(assertion(clientId, { aud: undefined }))],
      ["from another app", await key.sign(assertion(clientId, { iss: ADA }))],
      ["an hour long", await key.sign(assertion(clientId, { exp: nowSeconds() + 3600 }))],
      ["run out", await key.sign(assertion(clientId, { exp: nowSeconds() - 60 }))],
      ["without an end", await key.sign(assertion(clientId, { exp: undefined }))],
      ["without an id", await key.sign(assertion(clientId, { jti: undefined }))],
      ["unsigned", (await key.sign(assertion(clientId), { alg: "none" })).replace(/[^.]+$/, "")],
    ] as const) {
      expect({ name, got: refusal(await present(world, jwt)) }).toEqual({ name, got: "invalid_client" });
    }
    const fresh = () => key.sign(assertion(clientId));
    expect(refusal(await present(world, await fresh(), { client_assertion_type: "secret" }))).toBe("invalid_client");
    expect(refusal(await present(world, await fresh(), { client_id: ADA }))).toBe("invalid_client");
    expect(refusal(await present(world, await fresh(), { scope: "rail:read account:read" }))).toBe("invalid_scope");
    expect(refusal(await present(world, await fresh(), { resource: ISSUER }))).toBe("invalid_target");
    expect(granted(await present(world, await fresh(), { scope: "live:read", client_id: clientId, resource: API })).scope).toBe("live:read");

    value(await world.clients.suspendApp({ clientId }));
    expect(refusal(await present(world, await fresh()))).toBe("unauthorized_client");
    value(await world.clients.reinstateApp({ clientId }));
    value(await world.clients.updateApp({ builder: ADA, clientId, app: bff({ kind: "jwk", keys: [next.jwk] }) }));
    expect(refusal(await present(world, await fresh()))).toBe("invalid_client");
  });

  // admits: algorithmic: each kind of app has its own way in, and the other's must be shut.
  test("and a browser app cannot take each other's way in", async () => {
    const world = open();
    const key = await makeKey("one");
    const [server, browser] = [await active(world, bff({ kind: "jwk", keys: [key.jwk] })), await active(world)];
    expect(refusal(await present(world, await key.sign(assertion(browser))))).toBe("unauthorized_client");
    expect(refusal(await redeem(world, server, await codeFor(world, browser)))).toBe("unauthorized_client");
    expect(refusal(await ask(world, { grant_type: "password" }))).toBe("unsupported_grant_type");
    expect(refusal(await ask(world, {}))).toBe("invalid_request");
    expect(refusal(await ask(world, { grant_type: "client_credentials", client_id: server }))).toBe("invalid_client");
  });

  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  // admits: boundary-io: a platform's key set is fetched, cached and rotated by somebody else.
  test("can use its platform's token, checked against the platform's own keys", async () => {
    const world = open();
    const [platform, stranger] = [await makeKey("p1", "RS256"), await makeKey("p1", "RS256")];
    const jwksUri = "https://idp.example/keys";
    const asked: string[] = [];
    let answer = () => Response.json({ keys: [platform.jwk, { kty: "EC", crv: "secp256k1", x: "a", y: "b", kid: "odd" }] });
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      asked.push(new Request(input, init).url);
      return answer();
    }) as typeof fetch;
    const policy = { kind: "oidc", jwksUri, issuer: "https://idp.example", subject: "team:app:production" };
    const clientId = await active(world, bff(policy));
    const said = { iss: policy.issuer, sub: policy.subject, aud: ISSUER, exp: nowSeconds() + 3600 };
    const token = await platform.sign(said);
    const tell = (jwt: string, client_id = clientId) => present(world, jwt, { client_id });
    // A platform gives its app the same token many times.
    for (let use = 0; use < 2; use += 1) expect(granted(await tell(token)).scope).toBe("rail:read live:read");
    expect(asked).toEqual([jwksUri]);
    for (const [name, jwt] of [
      ["another project", await platform.sign({ ...said, sub: "team:other:production" })],
      ["another issuer", await platform.sign({ ...said, iss: "https://idp.example.evil.example" })],
      ["for somebody else", await platform.sign({ ...said, aud: "https://vercel.com/team" })],
      ["run out", await platform.sign({ ...said, exp: nowSeconds() - 60 })],
      ["another key", await stranger.sign(said)],
      ["a key not yet known", await (await makeKey("p2", "RS256")).sign(said)],
    ] as const) {
      expect({ name, got: refusal(await tell(jwt)) }).toEqual({ name, got: "invalid_client" });
    }
    expect(asked).toHaveLength(1);

    // Vercel makes its tokens out to the team, so an app can say so.
    const vercel = await active(world, bff({ ...policy, audience: "https://vercel.com/team" }));
    granted(await tell(await platform.sign({ ...said, aud: "https://vercel.com/team" }), vercel));
    expect(refusal(await tell(token, vercel))).toBe("invalid_client");

    answer = () => new Response(null, { status: 302, headers: { location: "https://idp.example/elsewhere" } });
    const moved = await active(world, bff({ ...policy, jwksUri: "https://idp.example/moved" }));
    expect(refusal(await tell(token, moved))).toBe("invalid_client");
  });
});

describe("the signing keys", () => {
  // admits: boundary-io: the secret is text that WebCrypto has to accept, and both keys must be published while one replaces the other.
  test("are published by version, and the newest signs", async () => {
    const next = await makeKey("unused");
    const world = open({ OAUTH_JWT_SIGNING_KEY: `v1:${signing.pkcs8},v2:${next.pkcs8}` });
    const { keys } = value(await world.clients.signingKeys({}));
    expect(keys).toMatchObject([
      { kid: "v1", x: signing.jwk.x, alg: "ES256" },
      { kid: "v2", x: next.jwk.x },
    ]);
    expect(JSON.stringify(keys)).not.toContain('"d"');
    const clientId = await active(world);
    const { access_token } = granted(await redeem(world, clientId, await codeFor(world, clientId)));
    expect(JSON.parse(Buffer.from(access_token.split(".")[0]!, "base64url").toString())).toEqual({ alg: "ES256", kid: "v2", typ: "at+jwt" });
    for (const broken of ["", "v1:00", signing.pkcs8]) {
      expect(await open({ OAUTH_JWT_SIGNING_KEY: broken }).clients.signingKeys({})).toMatchObject({ ok: false, status: 503 });
    }
  });
});
