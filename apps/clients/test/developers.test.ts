import { afterEach, describe, expect, test } from "bun:test";
import type { AppDetails, BuilderApp } from "../src/contract.ts";
import { DAY, HOUR, makeWorld, MINUTE, type World } from "./support/world.ts";

const ADA = "01JGBR0000000000000000000A";
const BOB = "01JGBR0000000000000000000B";
const ORIGIN = "https://app.example";
const HOSTED = { GITHUB_OAUTH_CLIENT_ID: "Iv1.test", GITHUB_OAUTH_CLIENT_SECRET: "test-only-secret" };
const REFUSED = { ok: false, status: 422, code: "contact_refused" };

type Details = Extract<AppDetails, { mode: "spa" }>;
const spa = (over: Partial<Details> = {}): Details => ({
  mode: "spa",
  name: "Cheap Trains",
  contactEmail: "ops@app.example",
  origins: [ORIGIN],
  redirectUris: [`${ORIGIN}/callback`],
  ...over,
});
async function publicKey() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const { x, y, d } = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as { x: string; y: string; d: string };
  return { shared: { kty: "EC" as const, crv: "P-256" as const, x, y }, d };
}
const bff = (keys: readonly object[]) =>
  ({ mode: "bff", name: "Server", contactEmail: "ops@app.example", auth: { kind: "jwk", keys } }) as AppDetails;

function value<A>(result: { readonly ok: true; readonly value: A } | { readonly ok: false; readonly code: string }): A {
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  return result.value;
}
const register = async ({ clients }: World, app: AppDetails = spa(), builder = ADA) =>
  value(await clients.registerApp({ builder, app }));
async function mailedCode({ clients, mail }: World, { clientId }: BuilderApp, builder = ADA): Promise<string> {
  value(await clients.startContact({ builder, clientId }));
  return mail.at(-1)!.subject.slice(0, 6);
}
const wrong = (code: string) => (code === "000000" ? "111111" : "000000");
async function activate(world: World, app: BuilderApp, builder = ADA): Promise<BuilderApp> {
  const code = await mailedCode(world, app, builder);
  const active = value(await world.clients.verifyContact({ builder, clientId: app.clientId, code }));
  await world.settle();
  return active;
}
const registered = async ({ clients }: World, origin = ORIGIN) => value(await clients.originStanding({ origin })).registered;
const portal = async ({ clients }: World, builder = ADA) => value(await clients.builderPortal({ builder }));

describe("registering an app", () => {
  // admits: algorithmic: these patterns decide who may read replies, where a visitor's code is sent and what a passenger reads beside our own words.
  test("takes exact addresses only, and local ones only where they are allowed", async () => {
    const world = makeWorld();
    const attempt = async (app: AppDetails, on = world) => {
      const result = await on.clients.registerApp({ builder: ADA, app });
      return result.ok ? "ok" : result.status;
    };
    for (const origin of ["*", "https://*.example", "http://app.example", `${ORIGIN}/`, "https://app", "https://a.example#x", "http://localhost.evil.example"]) {
      expect({ origin, got: await attempt(spa({ origins: [origin] })) }).toEqual({ origin, got: 400 });
    }
    for (const uri of ["*", `${ORIGIN}/*`, "http://app.example/cb", `${ORIGIN}/cb#x`, "https://user@app.example/cb", "javascript:alert(1)", `${ORIGIN}/a b`, `${ORIGIN}\\@evil.example`]) {
      expect({ uri, got: await attempt(spa({ redirectUris: [uri] })) }).toEqual({ uri, got: 400 });
    }
    for (const name of ["", "  ", "Open\nGBR", "Open\u202eGBR", "Open\u2028GBR"]) {
      expect({ name, got: await attempt(spa({ name })) }).toEqual({ name, got: 400 });
    }
    expect(await attempt(spa({ name: "Trên \u{1f469}\u200d\u{1f4bb}" }))).toBe("ok");
    const six = Array.from({ length: 6 }, (_, at) => `https://a${at}.example`);
    expect(await attempt(spa({ origins: six }))).toBe(400);
    expect(await attempt(spa({ origins: [ORIGIN, ORIGIN] }))).toBe(400);
    expect(await attempt(spa({ redirectUris: [] }))).toBe(400);
    expect(await attempt(spa({ redirectUris: [`${ORIGIN}/cb?from=gbr`] }))).toBe("ok");

    const local = spa({ origins: ["http://localhost:5173"], redirectUris: ["http://127.0.0.1:5173/cb"] });
    expect(await attempt(local)).toBe(422);
    const dev = makeWorld({ CLIENTS_ALLOW_LOOPBACK: "true" });
    await activate(dev, await register(dev, local));
    expect(await registered(dev, "http://localhost:5173")).toBe(true);
    expect(await registered(dev, "http://localhost:5174")).toBe(false);
  });

  // admits: boundary-io: WebCrypto says what is a key, and a pasted private one must be neither kept nor repeated.
  test("takes one or two public keys, and never a private one", async () => {
    const world = makeWorld();
    const [one, two] = [await publicKey(), await publicKey()];
    const refusal = await world.clients.registerApp({ builder: ADA, app: bff([{ ...one.shared, d: one.d }]) });
    expect(refusal).toMatchObject({ ok: false, status: 400 });
    expect(JSON.stringify(refusal)).not.toContain(one.d);
    for (const keys of [[{ ...one.shared, x: "A".repeat(43) }], [one.shared, { ...one.shared, kid: "again" }], [{ ...one.shared, kid: "k" }, { ...two.shared, kid: "k" }]]) {
      expect(await world.clients.registerApp({ builder: ADA, app: bff(keys) })).toMatchObject({ ok: false, code: "key_refused" });
    }
    const { details } = await register(world, bff([one.shared, { ...two.shared, kid: "next" }]));
    expect(details).toMatchObject({ auth: { keys: [{ kid: expect.stringMatching(/^[\w-]{43}$/) }, { kid: "next" }] } });
  });

  // admits: integration: the cap is counted on one object and freed by work on another.
  test("holds ten apps a builder, and keeps each builder to their own", async () => {
    const world = makeWorld();
    const apps = [];
    for (let at = 0; at < 10; at += 1) apps.push(await register(world));
    expect(await world.clients.registerApp({ builder: ADA, app: spa() })).toMatchObject({ ok: false, code: "too_many_apps" });
    const { clientId } = apps[0]!;
    const theirs = { builder: BOB, clientId };
    const missing = { ok: false, status: 404, code: "app_not_found" };
    expect(await world.clients.updateApp({ ...theirs, app: spa() })).toMatchObject(missing);
    expect(await world.clients.startContact(theirs)).toMatchObject(missing);
    expect(await world.clients.verifyContact({ ...theirs, code: "123456" })).toMatchObject(missing);
    expect(await world.clients.deleteApp(theirs)).toMatchObject(missing);
    expect((await portal(world, BOB)).apps).toEqual([]);
    value(await world.clients.deleteApp({ builder: ADA, clientId }));
    await register(world);
  });
});

async function startUnsent(settings: Parameters<typeof makeWorld>[0]) {
  const world = makeWorld({ EMAIL_FROM: "", ACCOUNTS_ALLOW_DEV_OTP: "true", ...settings });
  const { clientId } = await register(world);
  return world.clients.startContact({ builder: ADA, clientId });
}

describe("the contact code", () => {
  // admits: algorithmic: the one way into `active`, and a code that works twice or for another address opens it to anyone.
  test("makes an app active once, for the address it was sent to", async () => {
    const world = makeWorld();
    const app = await register(world);
    const { clientId } = app;
    const verify = (code: string) => world.clients.verifyContact({ builder: ADA, clientId, code });
    expect(app.status).toBe("pending_contact");
    expect(await verify("123456")).toMatchObject(REFUSED);
    expect(await registered(world)).toBe(false);

    const first = await mailedCode(world, app);
    const second = await mailedCode(world, app);
    if (first !== second) expect(await verify(first)).toMatchObject(REFUSED);
    expect(world.mail.at(-1)!.to).toBe("ops@app.example");
    expect(world.held(`client:${clientId}`)).not.toContain(`"${second}"`);
    expect(value(await verify(second)).status).toBe("active");
    expect(await verify(second)).toMatchObject(REFUSED);
    expect(await world.clients.startContact({ builder: ADA, clientId })).toMatchObject({ ok: false, code: "contact_confirmed" });
    await world.settle();
    expect(await registered(world)).toBe(true);

    // A change that leaves the address alone leaves the app working. A new address does not.
    expect(value(await world.clients.updateApp({ builder: ADA, clientId, app: spa({ name: "New" }) })).status).toBe("active");
    const moved = spa({ contactEmail: "new@app.example" });
    expect(value(await world.clients.updateApp({ builder: ADA, clientId, app: moved })).status).toBe("pending_contact");
    expect(await registered(world)).toBe(false);
    const stale = await mailedCode(world, app);
    expect(value(await world.clients.updateApp({ builder: ADA, clientId, app: spa() })).status).toBe("pending_contact");
    expect(await verify(stale)).toMatchObject(REFUSED);
  });

  // admits: algorithmic: expiry, the guess counter and the hourly window are clock arithmetic, and a rolled-back count gives endless tries.
  test("runs out, locks on the fifth wrong guess, and is capped by builder", async () => {
    const world = makeWorld();
    const app = await register(world);
    const verify = (code: string) => world.clients.verifyContact({ builder: ADA, clientId: app.clientId, code });
    const late = await mailedCode(world, app);
    await world.settle(5 * MINUTE);
    expect(await verify(late)).toMatchObject(REFUSED);
    const code = await mailedCode(world, app);
    for (let guess = 1; guess <= 5; guess += 1) expect(await verify(wrong(code))).toMatchObject(REFUSED);
    expect(await verify(code)).toMatchObject(REFUSED);

    world.mailer.down = true;
    expect(await world.clients.startContact({ builder: ADA, clientId: app.clientId })).toMatchObject({ ok: false, status: 503 });
    world.mailer.down = false;
    for (let sent = 3; sent <= 10; sent += 1) await mailedCode(world, app);
    // Deleting the app and registering it again earns no more.
    value(await world.clients.deleteApp({ builder: ADA, clientId: app.clientId }));
    const again = await register(world);
    expect(await world.clients.startContact({ builder: ADA, clientId: again.clientId })).toMatchObject({ ok: false, status: 429 });
    await world.settle(HOUR);
    await activate(world, again);
  });

  // admits: boundary-io: settings are strings read at run time, and a code answered on a public site proves nothing.
  test("is answered to its caller only on this machine", async () => {
    expect(await startUnsent({ PASSKEY_ORIGIN: "http://localhost:3000" })).toMatchObject({ ok: true, value: { devCode: expect.stringMatching(/^\d{6}$/) } });
    expect(await startUnsent({})).toMatchObject({ ok: false, status: 503 });
    expect(await startUnsent({ PASSKEY_ORIGIN: "http://localhost:3000", OTP_PEPPER: "short" })).toMatchObject({ ok: false, status: 503 });
  });
});

describe("what Hera refuses in other words", () => {
  // admits: integration: Hera's object raises its own code, and only a call through the door shows what a caller is told.
  test("says in this Worker's codes that a mode is fixed, and that a setting is missing", async () => {
    const world = makeWorld();
    const server = bff([(await publicKey()).shared]);
    const fixed = { ok: false, status: 409, code: "mode_fixed" };
    const browser = await register(world);
    expect(await world.clients.updateApp({ builder: ADA, clientId: browser.clientId, app: server })).toMatchObject(fixed);
    const hosted = await register(world, server);
    expect(await world.clients.updateApp({ builder: ADA, clientId: hosted.clientId, app: spa() })).toMatchObject(fixed);

    const code = await mailedCode(world, browser);
    const unavailable = { ok: false, status: 503, code: "unavailable" };
    for (const pepper of ["short", undefined]) {
      Object.assign(world.env, { OTP_PEPPER: pepper });
      expect(await world.clients.startContact({ builder: ADA, clientId: browser.clientId })).toMatchObject(unavailable);
      expect(await world.clients.verifyContact({ builder: ADA, clientId: browser.clientId, code })).toMatchObject(unavailable);
    }
  });
});

describe("the end of an app", () => {
  // admits: integration: the tombstone, the origin's list and the builder's list are three objects.
  test("erases it at once, and never gives its id out again", async () => {
    const world = makeWorld();
    const app = await activate(world, await register(world));
    const { clientId } = app;
    expect(value(await world.clients.client({ clientId }))).toMatchObject({ status: "active", origins: [ORIGIN] });
    expect(value(await world.clients.deleteApp({ builder: ADA, clientId }))).toEqual({ deleted: true });

    expect(await world.clients.client({ clientId })).toMatchObject({ ok: false, status: 401, code: "invalid_client" });
    expect(await registered(world)).toBe(false);
    expect((await portal(world)).apps).toEqual([]);
    await world.settle();
    for (const secret of ["ops@", "Cheap", ADA, "app.example"]) expect(world.held(`client:${clientId}`)).not.toContain(secret);
    expect(world.held(`client:${clientId}`)).toContain("deleted_retired");

    const { registeredClient } = await import("../src/namer.ts");
    const { ClientId } = await import("../src/contract.ts");
    const { UserId } = await import("../../accounts/src/contract.ts");
    const { Effect } = await import("effect");
    const object = registeredClient(world.env, ClientId.make(clientId));
    for (const owner of [ADA, BOB]) {
      const again = await Effect.runPromise(Effect.flip(object.register({ owner: UserId.make(owner), details: spa() })));
      expect(again).toMatchObject({ code: "client_id_taken" });
    }
  });

  // admits: algorithmic: a suspended app that its builder could edit back to life was never suspended.
  test("cannot be dodged by a suspended app, which an operator alone brings back", async () => {
    const world = makeWorld();
    const { clientId } = await activate(world, await register(world));
    expect(value(await world.clients.suspendApp({ clientId })).status).toBe("suspended");
    // Before any other object has heard.
    expect(await registered(world)).toBe(false);
    const change = { builder: ADA, clientId, app: spa({ contactEmail: "new@app.example" }) };
    expect(await world.clients.updateApp(change)).toMatchObject({ ok: false, status: 403, code: "client_suspended" });
    expect(await world.clients.startContact({ builder: ADA, clientId })).toMatchObject({ ok: false });
    expect(value(await world.clients.suspendApp({ clientId })).status).toBe("suspended");
    value(await world.clients.reinstateApp({ clientId }));
    await world.settle();
    expect(await registered(world)).toBe(true);
    const waiting = await register(world);
    expect(await world.clients.suspendApp({ clientId: waiting.clientId })).toMatchObject({ ok: false, code: "app_not_active" });
    expect(await world.clients.reinstateApp({ clientId: waiting.clientId })).toMatchObject({ ok: false, code: "app_not_active" });
    expect(await world.clients.suspendApp({ clientId: ADA })).toMatchObject({ ok: false, code: "invalid_client" });
    value(await world.clients.suspendApp({ clientId }));
    value(await world.clients.deleteApp({ builder: ADA, clientId }));
  });

  // admits: integration: closing races a registration that has a place and no app yet.
  test("comes to every app of a closed builder, one still on its way included", async () => {
    const world = makeWorld();
    const { clientId } = await activate(world, await register(world));
    let late = "";
    world.onCall(async (object, method, when) => {
      if (method !== "register" || when !== "before") return;
      late = object.slice("client:".length);
      world.onCall();
      value(await world.clients.closeBuilder({ builder: ADA }));
      await world.settle();
    });
    expect(await world.clients.registerApp({ builder: ADA, app: spa() })).toMatchObject({ ok: false, code: "client_id_taken" });
    for (const id of [clientId, late]) expect(await world.clients.client({ clientId: id })).toMatchObject({ ok: false, code: "invalid_client" });
    expect((await portal(world)).apps).toEqual([]);
    expect(await world.clients.registerApp({ builder: ADA, app: spa() })).toMatchObject({ ok: false, code: "builder_closed" });
    value(await world.clients.closeBuilder({ builder: ADA }));
  });
});

const dies = (world: World, method: string, when: "before" | "after") =>
  world.onCall((_object, called, at) => {
    if (called === method && at === when) throw new Error("the object did not answer");
  });

describe("a call that dies between two objects", () => {
  // admits: integration: each hop is faulted before and after its commit, and only the real objects show what is left.
  test("leaves nothing half registered or half deleted", async () => {
    for (const when of ["before", "after"] as const) {
      const world = makeWorld();
      dies(world, "register", when);
      expect(await world.clients.registerApp({ builder: ADA, app: spa() })).toMatchObject({ ok: false, status: 503 });
      world.onCall();
      await world.settle(MINUTE);
      const { apps } = await portal(world);
      expect(apps).toHaveLength(when === "before" ? 0 : 1);
      expect(world.held(`builder:${ADA}`).includes("added_at")).toBe(when === "after");

      const app = await activate(world, apps[0] ?? (await register(world)));
      dies(world, "dropApp", when);
      expect(await world.clients.deleteApp({ builder: ADA, clientId: app.clientId })).toMatchObject({ ok: false, status: 503 });
      world.onCall();
      expect(await world.clients.client({ clientId: app.clientId })).toMatchObject({ code: "invalid_client" });
      await world.settle(MINUTE);
      expect((await portal(world)).apps).toEqual([]);
      expect(world.held(`builder:${ADA}`)).not.toContain(app.clientId);
    }
  });

  // admits: integration: the job yields between objects, so an app can change under it, and a lost answer must be asked again.
  test("tells the origins in the end, whatever changed on the way", async () => {
    const world = makeWorld();
    const app = await register(world);
    const code = await mailedCode(world, app);
    dies(world, "list", "after");
    const active = value(await world.clients.verifyContact({ builder: ADA, clientId: app.clientId, code }));
    await world.settle();
    let changed = false;
    world.onCall(async (_object, method, when) => {
      if (method !== "list" || when !== "before" || changed) return;
      changed = true;
      value(await world.clients.updateApp({ builder: ADA, clientId: active.clientId, app: spa({ origins: ["https://b.example"] }) }));
    });
    await world.settle(HOUR);
    await world.settle(HOUR);
    expect(changed).toBe(true);
    expect([await registered(world), await registered(world, "https://b.example")]).toEqual([false, true]);
    const [old] = world.names().filter((name) => name.startsWith("origin:") && !world.held(name).includes(app.clientId));
    expect(old).toBeDefined();
  });
});

const start = async ({ clients }: World, builder = ADA) =>
  new URL(value(await clients.startGithubLink({ builder })).authorizeUrl).searchParams;

const link = async (world: World, builder = ADA) =>
  world.clients.finishGithubLink({ builder, code: "good", state: (await start(world, builder)).get("state")! });

describe("GitHub", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  type Account = { id: number; login: string; created_at: string };
  const OCTO: Account = { id: 583231, login: "octocat", created_at: "2011-01-25T18:44:36Z" };

  /** GitHub, for the calls this Worker makes. */
  function github(answers: { account?: Account | null; status?: number } = {}) {
    const seen: { url: string; body: string; authorization: string }[] = [];
    const state = { account: OCTO as Account | null, status: 200, ...answers };
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const body = await request.text();
      seen.push({ url: request.url, body, authorization: request.headers.get("authorization") ?? "" });
      if (!request.headers.get("user-agent")) return new Response(null, { status: 403 });
      if (state.status !== 200) return Response.json({}, { status: state.status });
      if (request.url.includes("/access_token")) {
        return Response.json(body.includes('"code":"good"') ? { access_token: "ghu_test" } : { error: "bad_verification_code" });
      }
      return state.account === null ? Response.json({}, { status: 404 }) : Response.json(state.account);
    }) as typeof fetch;
    return { seen, state };
  }

  // admits: boundary-io: the setting that turns the rule on is a string, and half of it must not turn the rule off.
  test("is needed to register where it is set up, and only there", async () => {
    const world = makeWorld(HOSTED);
    const needed = { ok: false, status: 403, code: "github_required" };
    github();
    expect((await portal(world)).github).toEqual({ required: true, linked: null });
    expect(await world.clients.registerApp({ builder: ADA, app: spa() })).toMatchObject(needed);
    expect(value(await link(world))).toEqual({ login: "octocat", createdAt: OCTO.created_at });
    const { clientId } = await activate(world, await register(world));

    value(await world.clients.unlinkGithub({ builder: ADA }));
    expect(await world.clients.registerApp({ builder: ADA, app: spa() })).toMatchObject(needed);
    expect(await world.clients.updateApp({ builder: ADA, clientId, app: spa() })).toMatchObject(needed);
    expect(await world.clients.startContact({ builder: ADA, clientId })).toMatchObject(needed);
    value(await world.clients.deleteApp({ builder: ADA, clientId }));

    const half = makeWorld({ GITHUB_OAUTH_CLIENT_ID: "Iv1.test" });
    expect(await half.clients.registerApp({ builder: ADA, app: spa() })).toMatchObject(needed);
    expect(await half.clients.startGithubLink({ builder: ADA })).toMatchObject({ ok: false, status: 503 });
    const without = makeWorld();
    expect((await portal(without)).github).toEqual({ required: false, linked: null });
    expect(await without.clients.startGithubLink({ builder: ADA })).toMatchObject({ ok: false, code: "github_off" });
  });

  // admits: boundary-io: GitHub's replies are parsed here, and a state that works twice or for another builder links a stranger's account.
  test("is linked by the builder who asked, once, with PKCE", async () => {
    const world = makeWorld(HOSTED);
    const { seen, state } = github();
    const asked = await start(world);
    expect(Object.fromEntries(asked)).toMatchObject({
      client_id: HOSTED.GITHUB_OAUTH_CLIENT_ID,
      redirect_uri: "https://rail.example/api/developers/github/callback",
      code_challenge_method: "S256",
    });
    const proof = { code: "good", state: asked.get("state")! };
    const refused = { ok: false, status: 422, code: "github_refused" };
    expect(await world.clients.finishGithubLink({ builder: BOB, ...proof })).toMatchObject(refused);
    expect(await world.clients.finishGithubLink({ builder: ADA, ...proof, state: "A".repeat(43) })).toMatchObject(refused);
    expect(seen).toEqual([]);
    value(await world.clients.finishGithubLink({ builder: ADA, ...proof }));
    const { code_verifier: verifier } = JSON.parse(seen[0]!.body) as { code_verifier: string };
    const { base64UrlSha256 } = await import("../src/keys.ts");
    expect(await base64UrlSha256(verifier)).toBe(asked.get("code_challenge")!);
    expect(await world.clients.finishGithubLink({ builder: ADA, ...proof })).toMatchObject(refused);
    expect(world.held(`builder:${ADA}`)).not.toContain("ghu_test");

    const late = await start(world);
    await world.settle(10 * MINUTE);
    expect(await world.clients.finishGithubLink({ builder: ADA, code: "good", state: late.get("state")! })).toMatchObject(refused);
    const bad = await start(world);
    expect(await world.clients.finishGithubLink({ builder: ADA, code: "bad", state: bad.get("state")! })).toMatchObject(refused);
    state.status = 500;
    expect(await link(world)).toMatchObject({ ok: false, status: 503 });
    expect((await portal(world)).github.linked).not.toBeNull();
  });

  // admits: integration: an identity and its builder are two objects, released by a job.
  test("gives one account to one builder until they let go", async () => {
    const world = makeWorld(HOSTED);
    const { state } = github();
    value(await link(world));
    expect(await link(world, BOB)).toMatchObject({ ok: false, status: 409, code: "github_in_use" });
    // Another account takes the place of the first, which is then free.
    state.account = { ...OCTO, id: 2, login: "second" };
    value(await link(world));
    await world.settle();
    state.account = OCTO;
    value(await link(world, BOB));
    value(await world.clients.closeBuilder({ builder: BOB }));
    await world.settle();
    value(await link(world));
    expect((await portal(world)).github.linked?.login).toBe("octocat");
  });

  // admits: boundary-io: only GitHub saying the account is gone ends a link; its outages must not, and its silence must not last for ever.
  test("is asked again, and believed only when it answers", async () => {
    const world = makeWorld(HOSTED);
    const { state, seen } = github();
    value(await link(world));
    const calls = seen.length;
    await portal(world);
    expect(seen).toHaveLength(calls);
    await world.settle(2 * HOUR);
    state.account = { ...OCTO, login: "renamed" };
    expect((await portal(world)).github.linked?.login).toBe("renamed");
    for (const status of [401, 403, 429, 500]) {
      await world.settle(2 * HOUR);
      state.status = status;
      expect((await portal(world)).github.linked?.login).toBe("renamed");
    }
    await world.settle(31 * DAY);
    expect((await portal(world)).github.linked).toBeNull();
    expect(await world.clients.registerApp({ builder: ADA, app: spa() })).toMatchObject({ code: "github_required" });

    state.status = 200;
    value(await link(world));
    await world.settle(2 * HOUR);
    state.account = null;
    expect((await portal(world)).github.linked).toBeNull();
    expect(await world.clients.registerApp({ builder: ADA, app: spa() })).toMatchObject({ code: "github_required" });
  });
});
