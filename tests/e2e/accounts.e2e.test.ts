import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AccountsBinding } from "../../apps/accounts/src/contract.ts";
import { presentBearer } from "../../apps/accounts/src/contract.ts";
import { type SoftPasskey, softPasskey } from "../../apps/accounts/test/support/passkey.ts";
import { startTopology, type TopologyHandle } from "../../scripts/e2e/harness.ts";
import { serviceDriver } from "./support/drivers.ts";
import { siteWorkers } from "./support/site.ts";

const SITE = { origin: "http://localhost:3000", rpId: "localhost" };
const REFUSED = { ok: false, status: 401, code: "sign_in_refused" };
const DRIVER = "accounts-driver";

function boot(vars: Readonly<Record<string, string>>): Promise<TopologyHandle> {
  return startTopology({
    workers: [
      {
        appDir: "apps/accounts",
        vars: { HERA_LOCAL_WORKERD: "1", ...vars },
        secrets: { OTP_PEPPER: "open-gbr-e2e-otp-pepper-0123456789" },
      },
    ],
    drivers: [serviceDriver(DRIVER, { worker: "open-gbr-accounts", exportName: "AccountsEntrypoint" })],
  });
}

const bind = (topology: TopologyHandle): AccountsBinding =>
  new Proxy({} as AccountsBinding, {
    get:
      (_target, method) =>
      async (...args: unknown[]) => {
        const response = await topology.route(DRIVER, "/", { method: "POST", body: JSON.stringify({ method, args }) });
        return response.json();
      },
  });

function value<A>(result: { readonly ok: true; readonly value: A } | { readonly ok: false; readonly code: string }): A {
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  return result.value;
}

/** Runs SQL inside one object's own storage. */
const query = async ({ miniflare }: TopologyHandle, className: string, name: string, sql: string) =>
  (await miniflare.unsafeGetDurableObjectStorage("open-gbr-accounts", className, { name })).exec(sql);

/** What an object holds, but for the marker Miniflare adds when it looks. */
const tables = (topology: TopologyHandle, className: string, name: string) =>
  query(topology, className, name, "SELECT name FROM sqlite_master WHERE name NOT GLOB '__miniflare*'");

const digest = async (text: string): Promise<string> =>
  Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("hex");

const signUp = async (accounts: AccountsBinding, passkey: SoftPasskey) => {
  const { challenge } = value(await accounts.startPasskeyRegister());
  return value(await accounts.finishPasskeyRegister(await passkey.register(challenge)));
};

const statuses = (results: readonly { readonly ok: boolean }[]) => results.map(({ ok }) => ok).toSorted();

describe("open-gbr-accounts in workerd", () => {
  let topology: TopologyHandle;
  let accounts: AccountsBinding;
  beforeAll(async () => {
    topology = await boot({ EMAIL_FROM: "", PASSKEY_RP_ID: SITE.rpId, PASSKEY_ORIGIN: SITE.origin, ACCOUNTS_ALLOW_DEV_OTP: "true" });
    accounts = bind(topology);
  });
  afterAll(() => topology.dispose());

  const sessions = async (userId: string) =>
    query(topology, "PassengerVaultDO", `user:${userId}`, "SELECT * FROM sessions");
  const devCode = async (email: string): Promise<string> =>
    value(await accounts.startEmail({ email })).devCode ?? "no dev code";

  // admits: integration: the Worker has no public surface, and a default handler that answered would be one.
  test("answers no HTTP request", async () => {
    expect((await topology.worker().fetch("/healthz")).status).toBe(404);
  });

  // admits: integration: sign-up crosses the service binding, three objects and the WebAuthn library, and a challenge that works twice is a second session for whoever copied it.
  test("signs a passenger up and in with a passkey, once per challenge", async () => {
    const passkey = await softPasskey(SITE);
    const registration = await passkey.register(value(await accounts.startPasskeyRegister()).challenge);
    const { userId, credential } = value(await accounts.finishPasskeyRegister(registration));
    expect(await accounts.finishPasskeyRegister(registration)).toMatchObject(REFUSED);
    expect(await sessions(userId)).toHaveLength(1);

    // A synced passkey always counts 0, so only the spent challenge stops a replay.
    const assertion = await passkey.assert(value(await accounts.startPasskeySignIn()).challenge, 0);
    const answers = await Promise.all([1, 2, 3].map(() => accounts.verifyPasskeySignIn(assertion)));
    expect(statuses(answers)).toEqual([false, false, true]);
    expect(await accounts.verifyPasskeySignIn(assertion)).toMatchObject(REFUSED);
    const held = await sessions(userId);
    expect(held).toHaveLength(2);

    // Only the hash of a bearer is stored.
    expect(held.map(({ hash }) => hash)).toContain(await digest(credential));
    expect(JSON.stringify(held)).not.toContain(credential.slice(-43));
    const claim = (await presentBearer(credential))!;
    expect(value(await accounts.account(claim))).toMatchObject({ userId, email: null, passkeys: [{ id: passkey.id }] });
    expect(value(await accounts.signOut(claim))).toEqual({ signedOut: true });
    expect(await accounts.account(claim)).toMatchObject({ ok: false, status: 401, code: "unauthenticated" });
  });

  // admits: integration: two requests with the right code race through real objects, and only the spend decides.
  test("opens one session for an emailed code, and answers a known and an unknown address alike", async () => {
    const email = "grace@example.com";
    const code = await devCode(email);
    const answers = await Promise.all([1, 2, 3].map(() => accounts.verifyEmail({ email, code })));
    expect(statuses(answers)).toEqual([false, false, true]);
    expect(await accounts.verifyEmail({ email, code })).toMatchObject(REFUSED);
    const { userId } = value(answers.find(({ ok }) => ok)!);
    expect(await sessions(userId)).toHaveLength(1);
    const codes = await query(topology, "IdentityDO", `email:${await digest(email)}`, "SELECT * FROM email_codes");
    expect(JSON.stringify(codes)).not.toContain(`"${code}"`);

    const [known, unknown] = [await accounts.startEmail({ email }), await accounts.startEmail({ email: "new@example.com" })];
    const shape = { sent: true, attempt: expect.any(String), devCode: expect.stringMatching(/^\d{6}$/) } as const;
    expect(value(known)).toEqual(shape);
    expect(value(unknown)).toEqual(shape);
    // The same person reaches the same account whatever case or spacing they type.
    const again = value(await accounts.verifyEmail({ email: " Grace@Example.com ", code: value(known).devCode! }));
    expect(again.userId).toBe(userId);
  });

  // admits: boundary-io: the ledger is append-only by SQLite trigger, which only a real write can show.
  test("aborts any change to a recorded consent", async () => {
    const user = await signUp(accounts, await softPasskey(SITE));
    const claim = (await presentBearer(user.credential))!;
    const change = { purpose: "terms", action: "granted", documentVersion: "2026-12" } as const;
    expect(value(await accounts.recordConsent({ presented: claim, change }))).toMatchObject({ ...change, seq: 1 });
    const vault = `user:${user.userId}`;
    const replace = "INSERT OR REPLACE INTO consent_events VALUES (1, 'terms', 'withdrawn', '2026-12', 0)";
    for (const sql of ["UPDATE consent_events SET action = 'withdrawn'", "DELETE FROM consent_events", replace]) {
      await expect(query(topology, "PassengerVaultDO", vault, sql)).rejects.toThrow("append-only");
    }
    expect(value(await accounts.consents(claim))).toHaveLength(1);
  });

  // admits: integration: the delete, the sessions and the pointer are in real objects with real alarms, and the id has to be free at once.
  test("refuses a removed passkey, ends its sessions, and lets its id be enrolled again", async () => {
    const [kept, lost] = [await softPasskey(SITE), await softPasskey(SITE)];
    const user = await signUp(accounts, kept);
    const claim = (await presentBearer(user.credential))!;
    expect(await accounts.removePasskey({ presented: claim, id: kept.id })).toMatchObject({ ok: false, status: 409, code: "last_way_in" });
    const enrol = async () => {
      const { challenge } = value(await accounts.startPasskeyEnrolment(claim));
      return accounts.finishPasskeyEnrolment({ presented: claim, registration: await lost.register(challenge) });
    };
    const signIn = async () =>
      accounts.verifyPasskeySignIn(await lost.assert(value(await accounts.startPasskeySignIn()).challenge, 0));
    expect(value(await enrol())).toEqual({ enrolled: true });
    value(await accounts.renamePasskey({ presented: claim, id: lost.id, label: "Lost phone" }));
    const held = (await presentBearer(value(await signIn()).credential))!;
    expect(value(await accounts.account(held)).passkeys.map(({ label }) => label)).toContain("Lost phone");

    const removals = await Promise.all([1, 2].map(() => accounts.removePasskey({ presented: claim, id: lost.id })));
    for (const removal of removals) expect(value(removal).passkeys).toMatchObject([{ id: kept.id }]);
    expect(await accounts.account(held)).toMatchObject({ ok: false, status: 401, code: "unauthenticated" });
    expect(await signIn()).toMatchObject(REFUSED);
    expect(await query(topology, "IdentityDO", `passkey:${await digest(lost.id)}`, "SELECT * FROM owner")).toEqual([]);
    expect(value(await enrol())).toEqual({ enrolled: true });
    expect(value(await signIn()).userId).toBe(user.userId);
  });

  // admits: integration: an account is spread over a vault and one object per email and passkey, and all of them must go, the append-only ledger too.
  test("erases an account, its pointers and its consent ledger", async () => {
    const email = "ada@example.com";
    const user = value(await accounts.verifyEmail({ email, code: await devCode(email) }));
    const claim = (await presentBearer(user.credential))!;
    const passkey = await softPasskey(SITE);
    const { challenge } = value(await accounts.startPasskeyEnrolment(claim));
    const enrolled = { presented: claim, registration: await passkey.register(challenge) };
    expect(value(await accounts.finishPasskeyEnrolment(enrolled))).toEqual({ enrolled: true });
    const change = { purpose: "privacy", action: "granted", documentVersion: "2026-12" } as const;
    value(await accounts.recordConsent({ presented: claim, change }));

    expect(value(await accounts.deleteAccount(claim))).toEqual({ erasing: true });
    for (const name of [`passkey:${await digest(passkey.id)}`, `email:${await digest(email)}`]) {
      expect(await query(topology, "IdentityDO", name, "SELECT * FROM owner")).toEqual([]);
    }
    const vault = `user:${user.userId}`;
    for (let waited = 0; waited < 50 && (await tables(topology, "PassengerVaultDO", vault)).length > 0; waited += 1) {
      await Bun.sleep(100);
    }
    expect(await tables(topology, "PassengerVaultDO", vault)).toEqual([]);

    expect(await accounts.account(claim)).toMatchObject({ ok: false, status: 401 });
    const assertion = await passkey.assert(value(await accounts.startPasskeySignIn()).challenge, 1);
    expect(await accounts.verifyPasskeySignIn(assertion)).toMatchObject(REFUSED);
    const next = value(await accounts.verifyEmail({ email, code: await devCode(email) }));
    expect(next.userId).not.toBe(user.userId);
  });
});

// admits: integration: the bundle carries the deployed settings, so this proves passkeys and hosted email work with no devCode leaked, and blank EMAIL_FROM fails closed.
test("as built for deploy, passkeys and email work without leaking devCode", async () => {
  const topology = await boot({});
  try {
    const accounts = bind(topology);
    const live = { origin: "https://opengbr.sibylline.group", rpId: "opengbr.sibylline.group" };
    const passkey = await softPasskey(live);
    const { userId } = await signUp(accounts, passkey);
    const assertion = await passkey.assert(value(await accounts.startPasskeySignIn()).challenge, 1);
    expect(value(await accounts.verifyPasskeySignIn(assertion)).userId).toBe(userId);
    expect(await accounts.startEmail({ email: "ada@example.com" })).toEqual({
      ok: true,
      value: { sent: true, attempt: expect.any(String) },
    });
  } finally {
    await topology.dispose();
  }
});

// admits: integration: the limit turns on the network the site passes on through three Workers, and only real storage shows whose code a stranger's request and guesses reach.
test("nobody on another network can stop a passenger signing in by email", async () => {
  const topology = await startTopology({ workers: siteWorkers() });
  try {
    const { origin } = new URL(topology.url);
    const email = "ada@example.com";
    const from = (network: string) => async (path: string, body: object) => {
      const headers = { origin, "content-type": "application/json", "cf-connecting-ip": network };
      const response = await fetch(`${origin}/api/auth/email/${path}`, { method: "POST", headers, body: JSON.stringify(body) });
      return { status: response.status, body: (await response.json()) as any };
    };
    const [passenger, stranger, train] = [from("203.0.113.7"), from("198.51.100.9"), from("192.0.2.44")];
    const { attempt, devCode: code } = (await passenger("start", { email })).body.data;

    const asked: number[] = [];
    for (let ask = 0; ask < 6; ask += 1) asked.push((await stranger("start", { email })).status);
    expect(asked).toEqual([200, 200, 200, 200, 200, 429]);
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
    for (let guess = 0; guess < 6; guess += 1) expect((await stranger("verify", { email, code: wrong })).status).toBe(401);

    // The code held all along still works, on whatever network the passenger has moved to.
    expect(await train("verify", { email, code, attempt })).toMatchObject({ status: 200, body: { signedIn: true } });
    const { devCode: next } = (await passenger("start", { email })).body.data;
    expect(await passenger("verify", { email, code: next })).toMatchObject({ status: 200, body: { signedIn: true } });
  } finally {
    await topology.dispose();
  }
});

// admits: integration: the place kept for a passenger turns on a cookie, a header and a signature that three Workers hand on, and on counts in real storage.
test("a browser that has signed in still can while strangers hold the address at its cap, and its neighbour learns nothing", async () => {
  const topology = await startTopology({ workers: siteWorkers() });
  try {
    const { origin } = new URL(topology.url);
    const email = "ada@example.com";
    /** One browser, which keeps its cookies. */
    const browser = () => {
      const jar = new Map<string, string>();
      return async (network: string, path: string, body: object) => {
        const cookie = [...jar].map((pair) => pair.join("=")).join("; ");
        const headers = { origin, "content-type": "application/json", "cf-connecting-ip": network, cookie };
        const response = await fetch(`${origin}/api/auth/email/${path}`, { method: "POST", headers, body: JSON.stringify({ email, ...body }) });
        for (const set of response.headers.getSetCookie()) {
          const [name = "", kept = ""] = set.split(";")[0]!.split("=");
          jar.set(name, kept);
        }
        return { status: response.status, body: (await response.json()) as any };
      };
    };
    const [passenger, neighbour] = [browser(), browser()];
    const [home, train] = ["203.0.113.7", "2001:db8:1:2::7"];
    const signIn = async (network: string) => {
      const started = await passenger(network, "start", {});
      if (started.status !== 200) return started;
      const { attempt, devCode: code } = started.body.data;
      return passenger(network, "verify", { attempt, code });
    };
    const signedIn = { status: 200, body: { signedIn: true } };
    expect(await signIn(home)).toMatchObject(signedIn);

    const asked: number[] = [];
    for (let ask = 0; ask < 20; ask += 1) asked.push((await browser()(`198.51.100.${ask % 4}`, "start", {})).status);
    expect(asked).toEqual([...Array(19).fill(200), 429]);
    expect((await neighbour(home, "start", {})).status).toBe(429);
    expect(await signIn(home)).toMatchObject(signedIn);
    expect(await signIn(train)).toMatchObject(signedIn);
    expect((await neighbour(home, "start", {})).status).toBe(429);

    // Five places are kept, so the mailbox gets 25 an hour at most.
    const kept: number[] = [];
    for (let ask = 0; ask < 4; ask += 1) kept.push((await passenger(train, "start", {})).status);
    expect(kept).toEqual([200, 200, 200, 429]);
  } finally {
    await topology.dispose();
  }
});
