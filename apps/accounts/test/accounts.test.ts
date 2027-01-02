import { describe, expect, test } from "bun:test";
import { DAY, HOUR, MINUTE, SECOND, SITE, type World, makeWorld } from "./support/world.ts";
import { type SoftPasskey, softPasskey } from "./support/passkey.ts";
import { type SignedIn, presentBearer } from "../src/contract.ts";

const EMAIL = "ada@example.com";
const REFUSED = { ok: false, status: 401, code: "sign_in_refused" };
const DOWN = { ok: false, status: 503, code: "unavailable" };
const SENT = { ok: true, value: { sent: true, attempt: expect.stringMatching(/^[0-9a-f-]{36}$/) } } as const;
const wrong = (code: string): string => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

function value<A>(result: { readonly ok: true; readonly value: A } | { readonly ok: false; readonly code: string }): A {
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  return result.value;
}

async function presented({ credential }: SignedIn) {
  const claim = await presentBearer(credential);
  if (claim === null) throw new Error("not a bearer");
  return claim;
}

async function mailedCode({ accounts, mail }: World, email = EMAIL): Promise<string> {
  expect(await accounts.startEmail({ email })).toEqual(SENT);
  return mail.at(-1)?.subject.slice(0, 6) ?? "";
}

const start = (settings: Parameters<typeof makeWorld>[0]) =>
  makeWorld(settings).accounts.startEmail({ email: EMAIL });

const signIn = async (world: World, email = EMAIL) =>
  value(await world.accounts.verifyEmail({ email, code: await mailedCode(world, email) }));

async function enrol({ accounts }: World, user: SignedIn, passkey: SoftPasskey, site = SITE) {
  const claim = await presented(user);
  const { challenge } = value(await accounts.startPasskeyEnrolment(claim));
  return accounts.finishPasskeyEnrolment({ presented: claim, registration: await passkey.register(challenge, site) });
}

const signInWith = async ({ accounts }: World, passkey: SoftPasskey) =>
  accounts.verifyPasskeySignIn(await passkey.assert(value(await accounts.startPasskeySignIn()).challenge, 1));
const remove = async ({ accounts }: World, user: SignedIn, { id }: SoftPasskey) =>
  accounts.removePasskey({ presented: await presented(user), id });
const pointers = (world: World) => world.stored().filter((name) => name.startsWith("passkey:"));
/** An account with an email address and one passkey, and the session that added it. */
const withPasskey = async (world: World) => {
  const user = await signIn(world);
  const passkey = await softPasskey(SITE);
  value(await enrol(world, user, passkey));
  return { user, passkey };
};

describe("an emailed code", () => {
  // admits: algorithmic: an off-by-one in the guess counter, or a counter rolled back with the refusal, gives endless tries.
  test("locks on the fifth wrong guess", async () => {
    const world = makeWorld();
    const code = await mailedCode(world);
    for (let guess = 1; guess <= 5; guess += 1) {
      expect(await world.accounts.verifyEmail({ email: EMAIL, code: wrong(code) })).toMatchObject(REFUSED);
    }
    expect(await world.accounts.verifyEmail({ email: EMAIL, code })).toMatchObject(REFUSED);
  });

  // admits: algorithmic: a lookup that falls back to the network when an attempt is named lets a stranger's guess spend or lock a code that is not theirs.
  test("is found by the attempt named, and never by the network when that attempt finds nothing", async () => {
    const world = makeWorld();
    const network = "203.0.113.7";
    const ask = async () => {
      const { attempt } = value(await world.accounts.startEmail({ email: EMAIL, network }));
      return { attempt: attempt!, code: world.mail.at(-1)!.subject.slice(0, 6) };
    };
    const verify = (code: string, attempt: string) => world.accounts.verifyEmail({ email: EMAIL, network, code, attempt });
    const older = await ask();
    const newer = await ask();

    // An attempt nobody was given finds nothing: the newest code of the same network is neither used nor guessed at.
    for (let guess = 1; guess <= 6; guess += 1) {
      expect(await verify(newer.code, crypto.randomUUID())).toMatchObject(REFUSED);
    }
    for (let guess = 1; guess <= 6; guess += 1) {
      expect(await verify(wrong(newer.code), crypto.randomUUID())).toMatchObject(REFUSED);
    }

    // The older attempt reaches its own code, though a newer one is pending on the same network.
    expect(await verify(older.code, older.attempt)).toMatchObject({ ok: true });
    expect(await verify(newer.code, newer.attempt)).toMatchObject({ ok: true });
    // A spent attempt finds nothing, and the code that is still pending on the network stays out of reach.
    const [first, second] = [await ask(), await ask()];
    expect(await verify(first.code, first.attempt)).toMatchObject({ ok: true });
    expect(await verify(first.code, first.attempt)).toMatchObject(REFUSED);
    expect(await verify(second.code, first.attempt)).toMatchObject(REFUSED);
    for (let guess = 1; guess <= 6; guess += 1) {
      expect(await verify(wrong(second.code), first.attempt)).toMatchObject(REFUSED);
    }
    expect(await verify(second.code, second.attempt)).toMatchObject({ ok: true });
  });

  // admits: boundary-io: the network is stored to count codes by it, and a plain address at rest is a record of who asked from where.
  test("keeps a hash of the network beside its code, never the address itself", async () => {
    const world = makeWorld();
    const network = "203.0.113.7";
    expect(await world.accounts.startEmail({ email: EMAIL, network })).toMatchObject({ ok: true });
    const holder = world
      .stored()
      .find((name) => world.rows(name, "SELECT 1 FROM sqlite_master WHERE name = 'email_codes'").length > 0);
    const rows = world.rows(holder!, "SELECT network FROM email_codes");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.network).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(world.rows(holder!, "SELECT * FROM email_codes"))).not.toContain(network);
  });

  // admits: algorithmic: expiry, replacement and the hourly window are clock arithmetic.
  test("expires, is replaced by the next, and is capped at five an hour", async () => {
    const world = makeWorld();
    const late = await mailedCode(world);
    world.pass(5 * MINUTE);
    expect(await world.accounts.verifyEmail({ email: EMAIL, code: late })).toMatchObject(REFUSED);
    const replaced = await mailedCode(world);
    for (let sent = 3; sent <= 5; sent += 1) await mailedCode(world);
    expect(await world.accounts.verifyEmail({ email: EMAIL, code: replaced })).toMatchObject(REFUSED);
    expect(await world.accounts.startEmail({ email: EMAIL })).toMatchObject({ ok: false, status: 429 });
    world.pass(HOUR);
    await mailedCode(world);
  });

  // admits: algorithmic: two sliding counts share one table, and a wait read from the wrong one sends a passenger away for too long or back too soon.
  test("is capped at five an hour for each network and twenty for the address", async () => {
    const world = makeWorld();
    const ask = (network: string) => world.accounts.startEmail({ email: EMAIL, network });
    for (let sent = 1; sent <= 20; sent += 1) {
      expect(await ask(`198.51.100.${sent % 4}`)).toMatchObject({ ok: true });
      world.pass(MINUTE);
    }
    expect(await ask("198.51.100.2")).toMatchObject({ status: 429, retryAfter: 41 * 60 });
    expect(await ask("203.0.113.7")).toMatchObject({ status: 429, retryAfter: 40 * 60 });
    expect(world.mail).toHaveLength(20);
    world.pass(40 * MINUTE);
    expect(await ask("203.0.113.7")).toMatchObject({ ok: true });
  });

  // admits: algorithmic: three counts share one table, and a stranger's or a neighbour's read from the wrong one says that somebody has signed in.
  test("keeps five more for a browser that has signed in, and tells nobody else", async () => {
    const world = makeWorld();
    const [home, nobody] = ["203.0.113.7", "ben@example.com"];
    const known = (await signIn(world)).known!;
    world.pass(HOUR);
    const ask = async (network: string, email = EMAIL, token?: typeof known) => {
      const answer = await world.accounts.startEmail({ email, network, ...(token === undefined ? {} : { known: token }) });
      return { ...answer, requestId: null, value: null, sent: answer.ok ? answer.value : null };
    };
    /** What somebody without the token is told, which is what they are told of an address nobody has signed in to. */
    const without = async (network: string) => {
      const [used, unused] = [await ask(network), await ask(network, nobody)];
      expect({ ...used, sent: null }).toEqual({ ...unused, sent: null });
      return used;
    };
    for (let sent = 0; sent < 20; sent += 1) {
      expect(await without(`198.51.100.${sent % 4}`)).toMatchObject({ ok: true });
      world.pass(MINUTE);
    }
    const full = { status: 429, retryAfter: 40 * 60 };
    for (const network of [home, "192.0.2.44"]) expect(await without(network)).toMatchObject(full);

    const { sent } = await ask(home, EMAIL, known);
    const code = world.mail.at(-1)!.subject.slice(0, 6);
    for (const network of [home, "192.0.2.44"]) expect(await without(network)).toMatchObject(full);
    // Without its id the code is out of reach, also of a neighbour who guesses.
    expect(await world.accounts.verifyEmail({ email: EMAIL, network: home, code })).toMatchObject(REFUSED);
    expect(await world.accounts.verifyEmail({ email: EMAIL, network: home, code, attempt: sent!.attempt })).toMatchObject({ ok: true });
    for (let more = 2; more <= 5; more += 1) expect(await ask(home, EMAIL, known)).toMatchObject({ ok: true });
    expect(await ask(home, EMAIL, known)).toMatchObject(full);
    expect(world.mail.filter(({ to }) => to === EMAIL)).toHaveLength(1 + 25);

    // As places free up, the kept codes hold none of them, in the address's count or in the network's.
    world.pass(44 * MINUTE);
    for (let freed = 1; freed <= 5; freed += 1) expect(await without(home)).toMatchObject({ ok: true });
    expect(await without(home)).toMatchObject({ status: 429, retryAfter: 60 * 60 });
    expect(await without("192.0.2.44")).toMatchObject({ status: 429, retryAfter: 60 });
  });

  // admits: algorithmic: a wait is the earlier of two, and the wrong one keeps a passenger away after a code has come free.
  test("tells a known browser to wait for a kept code when that frees first", async () => {
    const world = makeWorld();
    const { known } = await signIn(world);
    const ask = () => world.accounts.startEmail({ email: EMAIL, known: known! });
    world.pass(HOUR);
    for (let sent = 1; sent <= 5; sent += 1) await ask();
    world.pass(10 * MINUTE);
    for (let kept = 1; kept <= 5; kept += 1) expect(await ask()).toMatchObject({ ok: true });
    expect(await ask()).toMatchObject({ status: 429, retryAfter: 50 * 60 });
    world.pass(50 * MINUTE);
    for (let sent = 1; sent <= 5; sent += 1) expect(await ask()).toMatchObject({ ok: true });
    expect(await ask()).toMatchObject({ status: 429, retryAfter: 10 * 60 });
  });

  // admits: algorithmic: the signature binds an address, an account and an end, and a token works elsewhere if one is left out.
  test("knows a browser for 90 days, at one address and one account", async () => {
    const world = makeWorld();
    const known = (await signIn(world)).known!;
    const other = (await signIn(world, "ben@example.com")).known!;
    const later = `${Number(known.slice(0, 13)) + 1}${known.slice(13)}` as typeof known;
    /** Whether `token` gets a code after this network's five. */
    const works = async (token: typeof known) => {
      world.pass(HOUR);
      for (let sent = 1; sent <= 5; sent += 1) await mailedCode(world);
      return (await world.accounts.startEmail({ email: EMAIL, known: token })).ok;
    };
    expect(await works(known)).toBe(true);
    expect(await works(other)).toBe(false);
    // Were both addresses one passenger's, a token would still be for one of them.
    const held = (address: string, sql: string) => world.rows(address, sql);
    const [adas, bens] = world.stored().filter((name) => name.startsWith("email:"));
    const [ben] = held(bens!, "SELECT user_id FROM owner");
    const [ada] = held(adas!, "SELECT user_id FROM owner");
    held(adas!, `UPDATE owner SET user_id = '${ben!.user_id}'`);
    expect(await works(other)).toBe(false);
    held(adas!, `UPDATE owner SET user_id = '${ada!.user_id}'`);
    expect(await works(later)).toBe(false);
    world.pass(90 * DAY - 5 * HOUR - 1);
    expect(await works(known)).toBe(true);
    expect(await works(known)).toBe(false);

    world.pass(HOUR);
    const user = await signIn(world);
    expect(value(await world.accounts.deleteAccount(await presented(user)))).toEqual({ erasing: true });
    await world.settle(HOUR);
    await signIn(world);
    expect(await works(user.known!)).toBe(false);

    // An object still on the release before this one refuses a field it does not know, and a code is still sent.
    world.pass(HOUR);
    world.onCall((_object, method, input) =>
      method === "issueCode" && Object.hasOwn(input as object, "known")
        ? { ok: false, status: 400, code: "invalid_rpc_input", error: "invalid_rpc_input", message: "Invalid RPC input payload" }
        : undefined,
    );
    expect(await world.accounts.startEmail({ email: EMAIL, known })).toEqual(SENT);
    // Nor has it this method, and the code is spent by then.
    world.pass(HOUR);
    world.onCall((_object, method) => {
      if (method === "knownBrowser") throw new Error("no such method");
    });
    expect(await signIn(world)).not.toHaveProperty("known");
  });

  // admits: boundary-io: a code that was never sent must not count against the hour.
  test("does not count when the mail fails", async () => {
    const world = makeWorld();
    world.mailer.down = true;
    for (let tries = 0; tries < 6; tries += 1) {
      expect(await world.accounts.startEmail({ email: EMAIL })).toMatchObject(DOWN);
    }
    world.mailer.down = false;
    await mailedCode(world);
  });

  // admits: boundary-io: settings are strings read at run time, and a dev flag that works on a public origin hands anyone any account.
  test("is refused when email is not set up, and goes back to its caller only on this machine", async () => {
    const dev = { EMAIL_FROM: " ", ACCOUNTS_ALLOW_DEV_OTP: "true" };
    expect(await start({ EMAIL_FROM: "" })).toMatchObject(DOWN);
    expect(await start({ OTP_PEPPER: "short" })).toMatchObject(DOWN);
    expect(await start({ ...dev, ACCOUNTS_ALLOW_DEV_OTP: "1" })).toMatchObject(DOWN);
    for (const PASSKEY_ORIGIN of ["https://open-gbr.example", "https://localhost.example", ""]) {
      expect(await start({ ...dev, PASSKEY_ORIGIN })).toMatchObject(DOWN);
    }
    expect(await start({ ACCOUNTS_ALLOW_DEV_OTP: "true" })).toEqual(SENT);
    expect(await start(dev)).toEqual({ ok: true, value: { ...SENT.value, devCode: expect.stringMatching(/^\d{6}$/) } });
  });

  // admits: integration: the address of someone who never signed in must not stay behind.
  test("leaves nothing stored an hour after it was sent to an address with no account", async () => {
    const world = makeWorld();
    await mailedCode(world);
    const [address = ""] = world.stored();
    expect(address).toStartWith("email:");
    await world.settle(HOUR);
    expect(world.stored()).toEqual([]);
  });
});

// admits: algorithmic: the rolling expiry is written at most daily, so an error in it shows only days later.
test("a session lives 30 days from its last use", async () => {
  const world = makeWorld();
  const claim = await presented(await signIn(world));
  for (const [wait, ok] of [[20 * DAY, true], [20 * DAY, true], [30 * DAY, false]] as const) {
    world.pass(wait);
    expect((await world.accounts.account(claim)).ok).toBe(ok);
  }
});

/**
 * An enrolment whose second claim on the passkey's id goes to `rival`, so its row is taken back. `beforeDrop` runs once
 * before the rollback lands; a `refuse` answer stands in for a vault that will not take the rollback as sent.
 */
const lostRace = (world: World, rival: string, beforeDrop: () => Promise<void>, refuse?: (input: unknown) => unknown) => {
  let added = false;
  let answered = false;
  world.onCall(async (object, method, input) => {
    if (method === "addPasskey") added = true;
    if (added && !answered && method === "claim" && object.startsWith("passkey:")) {
      answered = true;
      return { ok: true, value: rival };
    }
    if (method === "dropPasskey") {
      const refused = refuse?.(input);
      if (refused !== undefined) return refused;
      world.onCall(() => undefined);
      await beforeDrop();
    }
  });
};

/** Whether a rollback carries more than the credential id, which a vault from before the fence refuses. */
const fenced = (input: unknown) => Object.keys(input as object).some((key) => key !== "id");

describe("a passkey", () => {
  // admits: integration: a challenge opened for one flow or one user must be worthless in any other.
  test("needs a live challenge opened for the same flow, user and site", async () => {
    const world = makeWorld();
    const { accounts } = world;
    const [ada, ben] = [await signIn(world), await signIn(world, "ben@example.com")];
    const passkey = await softPasskey(SITE);
    const add = async (user: SignedIn, challenge: string) =>
      accounts.finishPasskeyEnrolment({ presented: await presented(user), registration: await passkey.register(challenge) });
    const { challenge: forSignIn } = value(await accounts.startPasskeySignIn());
    const { challenge: forBen } = value(await accounts.startPasskeyEnrolment(await presented(ben)));
    const { challenge: forSignUp } = value(await accounts.startPasskeyRegister());
    for (const challenge of [forSignIn, forBen, forSignUp]) expect(await add(ada, challenge)).toMatchObject(REFUSED);
    expect(await accounts.finishPasskeyRegister(await passkey.register(forBen))).toMatchObject(REFUSED);
    expect(await enrol(world, ada, passkey, { ...SITE, origin: "https://evil.example" })).toMatchObject(REFUSED);
    expect(await enrol(world, ada, passkey)).toEqual({ ok: true, value: { enrolled: true } });

    const elsewhere = value(await accounts.startPasskeySignIn()).challenge;
    const phished = await passkey.assert(elsewhere, 1, { ...SITE, origin: "https://evil.example" });
    expect(await accounts.verifyPasskeySignIn(phished)).toMatchObject(REFUSED);
    const late = await passkey.assert(value(await accounts.startPasskeySignIn()).challenge, 1);
    world.pass(5 * MINUTE);
    expect(await accounts.verifyPasskeySignIn(late)).toMatchObject(REFUSED);
  });

  // admits: integration: the credential id's owner lives in another object, so a second sign-up with a known id must not take it over.
  test("cannot be registered again by another sign-up", async () => {
    const { accounts } = makeWorld();
    const passkey = await softPasskey(SITE);
    const register = async () =>
      accounts.finishPasskeyRegister(await passkey.register(value(await accounts.startPasskeyRegister()).challenge));
    expect((await register()).ok).toBe(true);
    expect(await register()).toMatchObject(REFUSED);
  });

  // admits: algorithmic: adding or removing a passkey or deleting the account with an old stolen bearer turns on one clock comparison.
  test("cannot be added or removed, nor the account deleted, by a session older than 15 minutes", async () => {
    const world = makeWorld();
    const claim = await presented(await signIn(world));
    world.pass(15 * MINUTE + 1);
    const stale = { ok: false, status: 403, code: "reauth_required" };
    expect(await world.accounts.startPasskeyEnrolment(claim)).toMatchObject(stale);
    expect(await world.accounts.removePasskey({ presented: claim, id: "gone" })).toMatchObject(stale);
    expect(await world.accounts.deleteAccount(claim)).toMatchObject(stale);
    expect((await world.accounts.account(claim)).ok).toBe(true);
  });

  // admits: integration: a claim and the vault write behind it are in two objects, so a call that dies between them would hold the passkey for good.
  test.each(["addPasskey", "openWithNewPasskey"])("is free again a minute after %s was lost", async (lost) => {
    const world = makeWorld();
    const { accounts } = world;
    const [ada, ben] = [await signIn(world), await signIn(world, "ben@example.com")];
    const passkey = await softPasskey(SITE);
    world.onCall((_object, method) => {
      if (method === lost) throw new Error("no answer");
    });
    if (lost === "addPasskey") expect((await enrol(world, ada, passkey)).ok).toBe(false);
    else {
      const { challenge } = value(await accounts.startPasskeyRegister());
      expect((await accounts.finishPasskeyRegister(await passkey.register(challenge))).ok).toBe(false);
    }
    world.onCall(() => undefined);
    await world.settle(MINUTE);
    expect(await enrol(world, ben, passkey)).toEqual({ ok: true, value: { enrolled: true } });
  });

  // admits: integration: two enrolments of one passkey share its claim, so the one that loses must not let go of it.
  test("still signs in after a second enrolment of it was refused", async () => {
    const world = makeWorld();
    const ada = await signIn(world);
    const passkey = await softPasskey(SITE);
    let first = true;
    let inner: Awaited<ReturnType<typeof enrol>> | undefined;
    world.onCall(async (_object, method) => {
      if (method !== "addPasskey" || !first) return;
      first = false;
      inner = await enrol(world, ada, passkey);
    });
    const outer = await enrol(world, ada, passkey);
    expect([inner?.ok, outer.ok]).toEqual([true, false]);
    await world.settle(MINUTE);
    const { challenge } = value(await world.accounts.startPasskeySignIn());
    expect((await world.accounts.verifyPasskeySignIn(await passkey.assert(challenge, 1))).ok).toBe(true);
  });

  // admits: integration: an erasure can purge the vault between the add and its rollback, and the rollback must not bring it back.
  test("that loses its id's claim leaves a purged vault purged", async () => {
    const world = makeWorld();
    const [ada, ben] = [await signIn(world), await signIn(world, "ben@example.com")];
    const vault = `user:${ada.userId}`;
    const claim = await presented(ada);
    lostRace(world, ben.userId, async () => {
      await world.accounts.deleteAccount(claim);
      await world.settle(MINUTE);
      await world.settle(MINUTE);
      expect(world.stored()).not.toContain(vault);
    });
    expect(await enrol(world, ada, await softPasskey(SITE))).toMatchObject({ ok: false, code: "already_linked" });
    expect(world.stored()).not.toContain(vault);
  });

  // admits: integration: a rollback that lands after the same credential id was removed and enrolled again in the same millisecond must not take the new row.
  test("that loses its id's claim does not take a passkey enrolled again under its id in the same millisecond", async () => {
    const world = makeWorld();
    const [ada, ben] = [await signIn(world), await signIn(world, "ben@example.com")];
    const first = await softPasskey(SITE);
    const again = await softPasskey(SITE, first.id);
    const vault = `user:${ada.userId}`;
    let reenrolled: Awaited<ReturnType<typeof enrol>> | undefined;
    lostRace(world, ben.userId, async () => {
      expect((await remove(world, ada, first)).ok).toBe(true);
      reenrolled = await enrol(world, ada, again);
    });
    expect(await enrol(world, ada, first)).toMatchObject({ ok: false, code: "already_linked" });
    expect(reenrolled).toEqual({ ok: true, value: { enrolled: true } });
    expect(world.rows(vault, "SELECT id FROM passkeys")).toEqual([{ id: first.id }]);
    expect(value(await signInWith(world, again)).userId).toBe(ada.userId);
  });

  describe("across releases", () => {
    const refused = { ok: false, status: 400, code: "invalid_rpc_input", error: "invalid_rpc_input", message: "Invalid RPC input payload" };

    // admits: integration: a vault from before the fence refuses the whole input, and the refused rollback must be asked again with the id alone or its row strands.
    test("is taken back by a vault that refuses the fence, and asked again with the id alone", async () => {
      const world = makeWorld();
      const [ada, ben] = [await signIn(world), await signIn(world, "ben@example.com")];
      let refusals = 0;
      lostRace(world, ben.userId, async () => {}, (input) => {
        if (!fenced(input)) return undefined;
        refusals += 1;
        return refused;
      });
      expect(await enrol(world, ada, await softPasskey(SITE))).toMatchObject({ ok: false, code: "already_linked" });
      expect(refusals).toBe(1);
      expect(world.rows(`user:${ada.userId}`, "SELECT id FROM passkeys")).toEqual([]);
    });

    // admits: integration: a vault from before the fence gives none to send, and the rollback must then carry the id alone.
    test("is taken back by a vault that does not give a fence, asked with the id alone", async () => {
      const world = makeWorld();
      const [ada, ben] = [await signIn(world), await signIn(world, "ben@example.com")];
      const asked: string[][] = [];
      lostRace(world, ben.userId, async () => {});
      world.reshape({
        output: (_object, method, reply) => {
          if (method !== "addPasskey") return undefined;
          const { createdAt: _, ...older } = (reply as { value: object }).value as { createdAt: number };
          return { ...(reply as object), value: older };
        },
        input: (_object, method, input) => {
          if (method === "dropPasskey") asked.push(Object.keys(input as object));
          return undefined;
        },
      });
      expect(await enrol(world, ada, await softPasskey(SITE))).toMatchObject({ ok: false, code: "already_linked" });
      expect(asked).toEqual([["id"]]);
      expect(world.rows(`user:${ada.userId}`, "SELECT id FROM passkeys")).toEqual([]);
    });

    // admits: integration: a Worker from before the fence sends the id alone, and a vault with the fence must still take the row back.
    test("is taken back by a vault from the fence's release when a Worker from before it asks with the id alone", async () => {
      const world = makeWorld();
      const [ada, ben] = [await signIn(world), await signIn(world, "ben@example.com")];
      lostRace(world, ben.userId, async () => {});
      world.reshape({ input: (_object, method, input) => (method === "dropPasskey" ? { id: (input as { id: string }).id } : undefined) });
      expect(await enrol(world, ada, await softPasskey(SITE))).toMatchObject({ ok: false, code: "already_linked" });
      expect(world.rows(`user:${ada.userId}`, "SELECT id FROM passkeys")).toEqual([]);
    });
  });
});

describe("removing a passkey", () => {
  // admits: integration: the vault, the pointer and the sessions must all let go, and the id must be free for anyone after.
  test("shuts it out with every other session, and frees its id", async () => {
    const world = makeWorld();
    const { user, passkey } = await withPasskey(world);
    const lost = value(await signInWith(world, passkey));
    const mailed = await signIn(world);
    expect(value(await remove(world, user, passkey)).passkeys).toEqual([]);
    for (const other of [lost, mailed]) {
      expect(await world.accounts.account(await presented(other))).toMatchObject({ ok: false, code: "unauthenticated" });
    }
    expect(await signInWith(world, passkey)).toMatchObject(REFUSED);
    expect((await remove(world, user, passkey)).ok).toBe(true);
    expect((await world.accounts.account(await presented(user))).ok).toBe(true);
    const ben = await signIn(world, "ben@example.com");
    expect(await enrol(world, ben, passkey)).toEqual({ ok: true, value: { enrolled: true } });
    expect(value(await signInWith(world, passkey)).userId).toBe(ben.userId);
  });

  // admits: integration: the count and the delete share a transaction, so two removals at once cannot each leave the other's passkey as the last.
  test("is refused when nothing else signs in, also to two removals at once", async () => {
    const world = makeWorld();
    const { accounts } = world;
    const [first, second] = [await softPasskey(SITE), await softPasskey(SITE)];
    const { challenge } = value(await accounts.startPasskeyRegister());
    const user = value(await accounts.finishPasskeyRegister(await first.register(challenge)));
    const last = { ok: false, status: 409, code: "last_way_in" };
    expect(await remove(world, user, first)).toMatchObject(last);
    value(await enrol(world, user, second));
    // A passkey made for another site is no way in to this one.
    const vault = `user:${user.userId}`;
    world.rows(vault, `UPDATE passkeys SET rp_id = 'elsewhere' WHERE id = '${second.id}'`);
    expect(await remove(world, user, first)).toMatchObject(last);
    world.rows(vault, `UPDATE passkeys SET rp_id = '${SITE.rpId}'`);
    const both = await Promise.all([first, second].map((passkey) => remove(world, user, passkey)));
    expect(both.map(({ ok }) => ok).toSorted()).toEqual([false, true]);
    const left = both[0]!.ok ? second : first;
    expect((await signInWith(world, left)).ok).toBe(true);
  });

  // admits: integration: the row and the pointer are in two objects, so a release that got no answer must be finished by someone.
  test.each(["the alarm", "an erasure"])("leaves no pointer when its release is lost and %s comes next", async (next) => {
    const world = makeWorld();
    const { user, passkey } = await withPasskey(world);
    for (let minute = 0; minute < 2; minute += 1) await world.settle(MINUTE); // the identity has asked about its claim, and will not ask again
    world.onCall((object, method) => {
      if (method === "release" && object.startsWith("passkey:")) throw new Error("no answer");
    });
    expect(value(await remove(world, user, passkey)).passkeys).toEqual([]);
    expect(await signInWith(world, passkey)).toMatchObject(REFUSED);
    expect(await enrol(world, user, passkey)).toMatchObject(DOWN);
    world.onCall(() => undefined);
    if (next === "an erasure") {
      value(await world.accounts.deleteAccount(await presented(user)));
      await world.settle(SECOND); // the storage goes before the release falls due
      expect(world.stored()).not.toContain(`user:${user.userId}`);
    }
    for (let minute = 0; minute < 3; minute += 1) await world.settle(MINUTE);
    expect(pointers(world)).toEqual([]);
  });

  // admits: integration: the release of a passkey can land between another enrolment's claim of it and its add, and only an interleaving shows who holds it then.
  test("does not take the pointer from an enrolment that claimed it first", async () => {
    const world = makeWorld();
    const { user, passkey } = await withPasskey(world);
    const claimed = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    world.onCall(async (_object, method) => {
      if (method === "release") await claimed.promise;
      if (method === "addPasskey") {
        claimed.resolve();
        await released.promise;
      }
    });
    const removal = remove(world, user, passkey).then((answer) => (released.resolve(), answer));
    while (world.rows(`user:${user.userId}`, "SELECT id FROM passkeys").length > 0) await Bun.sleep(1);
    expect(await enrol(world, user, passkey)).toEqual({ ok: true, value: { enrolled: true } });
    expect((await removal).ok).toBe(true);
    world.onCall(() => undefined);
    for (let minute = 0; minute < 3; minute += 1) await world.settle(MINUTE);
    expect((await signInWith(world, passkey)).ok).toBe(true);
  });

  // admits: integration: a release still on its way would undo an enrolment made after a second one was answered, and only two objects and an interleaving show it.
  test.each(["another removal", "the alarm"])("takes its id back only after the release on its way has landed, though %s asks again", async (next) => {
    const world = makeWorld();
    const { user, passkey } = await withPasskey(world);
    const [sent, landing] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let releases = 0;
    world.onCall(async (object, method) => {
      if (method !== "release" || !object.startsWith("passkey:") || ++releases > 1) return;
      sent.resolve();
      await landing.promise;
    });
    const first = remove(world, user, passkey);
    await sent.promise;
    const second = next === "the alarm" ? world.settle(MINUTE) : remove(world, user, passkey);
    await Promise.race([second, Bun.sleep(50)]);
    expect(await enrol(world, user, passkey)).toMatchObject(DOWN);
    landing.resolve();
    await Promise.all([first, second]);
    expect(await enrol(world, user, passkey)).toEqual({ ok: true, value: { enrolled: true } });
    for (let minute = 0; minute < 3; minute += 1) await world.settle(MINUTE);
    expect((await signInWith(world, passkey)).ok).toBe(true);
  });

  // admits: integration: an enrolment that lost its passkey to another account must take back its own row and nothing else, however old the session is by then.
  test("is not how an enrolment that lost the passkey to another account is undone", async () => {
    const world = makeWorld();
    const [ada, elsewhere] = [await signIn(world), await signIn(world)];
    const passkey = await softPasskey(SITE);
    let ben: SignedIn | undefined;
    let added = false;
    world.onCall(async (object, method) => {
      if (method === "addPasskey") added = true;
      if (method !== "claim" || !added) return;
      world.onCall(() => undefined);
      world.rows(object, "DELETE FROM owner"); // an earlier release lands
      world.pass(15 * MINUTE + 1);
      ben = await signIn(world, "ben@example.com");
      value(await enrol(world, ben, passkey));
    });
    expect(await enrol(world, ada, passkey)).toMatchObject({ ok: false, status: 409, code: "already_linked" });
    for (const session of [ada, elsewhere]) {
      expect(value(await world.accounts.account(await presented(session))).passkeys).toEqual([]);
    }
    for (let minute = 0; minute < 3; minute += 1) await world.settle(MINUTE);
    expect(value(await signInWith(world, passkey)).userId).toBe(ben!.userId);
  });

  // admits: integration: an enrolment that was under way on the lost device must not outlive the sessions.
  test("ends an enrolment another session had begun", async () => {
    const world = makeWorld();
    const { user, passkey } = await withPasskey(world);
    const lost = value(await signInWith(world, passkey));
    world.onCall(async (_object, method) => {
      if (method !== "addPasskey") return;
      world.onCall(() => undefined);
      value(await remove(world, user, passkey));
    });
    expect(await enrol(world, lost, await softPasskey(SITE))).toMatchObject({ ok: false, code: "unauthenticated" });
    for (let minute = 0; minute < 3; minute += 1) await world.settle(MINUTE);
    expect(pointers(world)).toEqual([]);
  });

  // admits: integration: a rename must change one row's label and nothing that signs in.
  test("is not what a rename does", async () => {
    const world = makeWorld();
    const { user, passkey } = await withPasskey(world);
    const claim = await presented(user);
    world.pass(HOUR);
    const renamed = value(await world.accounts.renamePasskey({ presented: claim, id: passkey.id, label: "Old phone" }));
    expect(renamed.passkeys).toMatchObject([{ id: passkey.id, label: "Old phone" }]);
    expect(await world.accounts.renamePasskey({ presented: claim, id: "gone", label: "x" })).toMatchObject({ ok: false, status: 404, code: "passkey_not_found" });
    expect((await signInWith(world, passkey)).ok).toBe(true);
  });
});

describe("a claim older than its account", () => {
  const consent = { purpose: "terms", action: "granted", documentVersion: "2026-12" } as const;

  // admits: algorithmic: the check that clears dead claims is timed from a claim, and one timed from an earlier claim deletes a live account.
  test("does not cost a passenger who retries as the check falls due", async () => {
    const world = makeWorld();
    const code = await mailedCode(world);
    world.onCall((_object, method) => {
      if (method === "openWithEmail") throw new Error("no answer");
    });
    expect((await world.accounts.verifyEmail({ email: EMAIL, code })).ok).toBe(false);
    world.onCall(() => undefined);
    world.pass(MINUTE - SECOND);
    const again = await mailedCode(world);
    world.onCall(async (_object, method) => {
      if (method !== "openWithEmail") return;
      world.onCall(() => undefined);
      await world.settle(SECOND);
    });
    const claim = await presented(value(await world.accounts.verifyEmail({ email: EMAIL, code: again })));
    value(await world.accounts.recordConsent({ presented: claim, change: consent }));
    for (let minute = 0; minute < 3; minute += 1) await world.settle(MINUTE);
    expect(value(await world.accounts.consents(claim))).toHaveLength(1);
  });

  // admits: integration: the vault answers for the moment it was asked, and the passenger may be on the way in by then.
  test("is not let go when its passenger comes back while the vault is answering", async () => {
    const world = makeWorld();
    const lost = await mailedCode(world);
    world.onCall((_object, method) => {
      if (method === "openWithEmail") throw new Error("no answer");
    });
    expect((await world.accounts.verifyEmail({ email: EMAIL, code: lost })).ok).toBe(false);
    world.onCall(() => undefined);
    const code = await mailedCode(world);

    const claimed = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<void>();
    let retry: ReturnType<World["accounts"]["verifyEmail"]> | undefined;
    world.onCall(async (_object, method) => {
      if (method === "holds" && retry === undefined) {
        retry = world.accounts.verifyEmail({ email: EMAIL, code });
        await claimed.promise;
      }
      if (method === "openWithEmail") {
        claimed.resolve();
        await answered.promise;
      }
    });
    await world.settle(MINUTE);
    answered.resolve();
    expect(await retry).toMatchObject({ ok: true });
  });
});

describe("erasure", () => {
  // admits: integration: the vault and its pointers are different objects, so a failure between them must be finished later.
  test("is finished by the alarm when a pointer could not be released", async () => {
    const world = makeWorld();
    const user = await signIn(world);
    await enrol(world, user, await softPasskey(SITE));
    const claim = await presented(user);
    const vault = `user:${user.userId}`;
    world.onCall((object, method) => {
      if (method === "release" && object.startsWith("passkey:")) throw new Error("no answer");
    });
    expect(await world.accounts.deleteAccount(claim)).toEqual({ ok: true, value: { erasing: true } });
    expect(await world.accounts.account(claim)).toMatchObject({ ok: false, status: 401 });
    expect(world.rows(vault, "SELECT status FROM vault")).toEqual([{ status: "erasing" }]);

    world.onCall(() => undefined);
    await world.settle(MINUTE);
    await world.settle(MINUTE); // the identities it let go of delete their own storage
    expect(world.stored().filter((name) => name === vault || name.startsWith("passkey:"))).toEqual([]);
  });

  // admits: integration: a sign-in that read the pointer before the erasure would otherwise bring the account back with nothing pointing at it.
  test("wins over a sign-in that had already found the account", async () => {
    const world = makeWorld();
    const user = await signIn(world);
    const claim = await presented(user);
    const code = await mailedCode(world);
    world.onCall(async (_object, method) => {
      if (method !== "openWithEmail") return;
      world.onCall(() => undefined);
      expect(await world.accounts.deleteAccount(claim)).toEqual({ ok: true, value: { erasing: true } });
      await world.settle(SECOND);
    });
    expect(await world.accounts.verifyEmail({ email: EMAIL, code })).toMatchObject(REFUSED);
    await world.settle(SECOND);
    expect(world.stored()).not.toContain(`user:${user.userId}`);
    expect((await signIn(world)).userId).not.toBe(user.userId);
  });

  // admits: integration: that sign-in can itself die before it notices, and then only the vault can.
  test("wins even when that sign-in dies before it notices", async () => {
    const world = makeWorld();
    const user = await signIn(world);
    const claim = await presented(user);
    const code = await mailedCode(world);
    world.onCall(async (_object, method) => {
      if (method !== "openWithEmail") return;
      world.onCall((_name, next) => {
        if (next === "owner") throw new Error("no answer");
      });
      await world.accounts.deleteAccount(claim);
      await world.settle(SECOND);
    });
    expect((await world.accounts.verifyEmail({ email: EMAIL, code })).ok).toBe(false);
    expect(world.stored()).toContain(`user:${user.userId}`);
    world.onCall(() => undefined);
    await world.settle(MINUTE);
    expect(world.stored()).not.toContain(`user:${user.userId}`);
  });

  // admits: boundary-io: a purge drops the alarm before it deletes, so a delete that fails must be owed to the job that ran it.
  test("is run again when the storage could not be deleted", async () => {
    const world = makeWorld();
    const user = await signIn(world);
    const vault = `user:${user.userId}`;
    world.failNextDelete(vault);
    await world.accounts.deleteAccount(await presented(user));
    await world.settle(SECOND);
    expect(world.stored()).toContain(vault);
    await world.settle(MINUTE);
    expect(world.stored()).not.toContain(vault);
  });
});

const ticket = (utn: string, over: Record<string, unknown> = {}) => ({
  utn,
  barcode233: "A".repeat(233),
  originCrs: "PAD",
  destCrs: "CDF",
  travelDate: "2027-01-12",
  farePence: 4520,
  meta: JSON.stringify({ corridorLabel: "Paddington to Cardiff" }),
  ...over,
});

const numbered = (n: number) => `TKT${String(n).padStart(8, "0")}`;

describe("saved tickets", () => {
  // admits: integration: the same UTN twice must leave one row; only an executed double insert shows it.
  test("are kept once however often they are sent", async () => {
    const world = makeWorld();
    const claim = await presented(await signIn(world));
    const batch = { presented: claim, import: { tickets: [ticket("ABCDEFGH123"), ticket("ABCDEFGH124")] } };
    expect(await world.accounts.importTickets(batch)).toEqual({ ok: true, value: { added: 2, total: 2 } });
    expect(await world.accounts.importTickets(batch)).toEqual({ ok: true, value: { added: 0, total: 2 } });
    const listed = value(await world.accounts.tickets(claim));
    expect(listed.map(({ utn }) => utn).toSorted()).toEqual(["ABCDEFGH123", "ABCDEFGH124"]);
    expect(listed[0]).toMatchObject({ originCrs: "PAD", farePence: 4520 });
  });

  // admits: integration: these two reads take no session, so what they leave out and when they stop is decided in the vault alone.
  test("are shown to an app the passenger agreed to, without the browser's notes, until the account goes", async () => {
    const world = makeWorld();
    const claim = await presented(await signIn(world));
    const { userId } = claim;
    value(await world.accounts.importTickets({ presented: claim, import: { tickets: [ticket("ABCDEFGH123")] } }));
    const { meta: _, ...shown } = ticket("ABCDEFGH123");
    expect(await world.accounts.consentedTickets({ userId })).toEqual({ ok: true, value: [shown] });
    expect(await world.accounts.consentedAccount({ userId })).toEqual({ ok: true, value: { userId, email: EMAIL } });
    const over = { ok: false, status: 401, code: "unauthenticated" };
    expect(await world.accounts.consentedAccount({ userId: "01JGBR0000000000000000000Z" })).toMatchObject(over);
    value(await world.accounts.deleteAccount(claim));
    expect(await world.accounts.consentedTickets({ userId })).toMatchObject(over);
    expect(await world.accounts.consentedAccount({ userId })).toMatchObject(over);
  });

  // admits: integration: `#authed` must wrap the new RPCs, and a signed-out session must store nothing.
  test("need a live session to be read or kept", async () => {
    const world = makeWorld();
    const user = await signIn(world);
    const claim = await presented(user);
    await world.accounts.signOut(claim);
    expect(await world.accounts.tickets(claim)).toMatchObject({ ok: false, code: "unauthenticated" });
    expect(await world.accounts.importTickets({ presented: claim, import: { tickets: [ticket("ABCDEFGH123")] } })).toMatchObject({
      ok: false,
      code: "unauthenticated",
    });
    expect(world.rows(`user:${user.userId}`, "SELECT utn FROM saved_tickets")).toEqual([]);
  });

  // admits: boundary-io: the closed schema at the RPC boundary guards stored money and the key.
  test("refuse a short UTN, fractional pence and meta that is not an object", async () => {
    const world = makeWorld();
    const claim = await presented(await signIn(world));
    for (const bad of [ticket("SHORT"), ticket("ABCDEFGH123", { farePence: 45.5 }), ticket("ABCDEFGH123", { farePence: -1 })]) {
      expect((await world.accounts.importTickets({ presented: claim, import: { tickets: [bad] } })).ok).toBe(false);
    }
    expect(await world.accounts.importTickets({ presented: claim, import: { tickets: [ticket("ABCDEFGH123", { meta: "[1]" })] } })).toMatchObject({
      ok: false,
      code: "ticket_refused",
    });
    expect(value(await world.accounts.tickets(claim))).toEqual([]);
  });

  // admits: integration: the cap is counted in the same transaction as the insert.
  test("stop at the per-account cap without keeping part of a batch", async () => {
    const world = makeWorld();
    const claim = await presented(await signIn(world));
    for (let from = 0; from < 192; from += 12) {
      const tickets = Array.from({ length: 12 }, (_, i) => ticket(numbered(from + i)));
      expect(value(await world.accounts.importTickets({ presented: claim, import: { tickets } })).total).toBe(from + 12);
    }
    const over = Array.from({ length: 12 }, (_, i) => ticket(numbered(1000 + i)));
    expect(await world.accounts.importTickets({ presented: claim, import: { tickets: over } })).toMatchObject({ ok: false, code: "too_many_tickets" });
    expect(value(await world.accounts.tickets(claim))).toHaveLength(192);
  });

  // admits: integration: exercises SAVED_TICKETS.transition, ticketOf, and SQLite immutability triggers across real DO storage.
  test("moves a live ticket to ended once, never back, and refuses direct SQL mutations on an ended row", async () => {
    const world = makeWorld();
    const user = await signIn(world);
    const claim = await presented(user);
    const original = ticket("ABCDEFGH123");
    expect(await world.accounts.importTickets({ presented: claim, import: { tickets: [original] } })).toEqual({
      ok: true,
      value: { added: 1, total: 1 },
    });

    const ended = {
      ...original,
      ended: { how: "refunded" as const, paidBackPence: 4020 },
      meta: JSON.stringify({ corridorLabel: "Rewritten" }),
    };
    expect(await world.accounts.importTickets({ presented: claim, import: { tickets: [ended] } })).toEqual({
      ok: true,
      value: { added: 0, total: 1 },
    });
    const [stored] = value(await world.accounts.tickets(claim));
    expect(stored).toEqual({
      ...original,
      ended: { how: "refunded", paidBackPence: 4020 },
    });

    // Sending a live copy or a different ended copy leaves the ended row unchanged.
    const changed = { ...original, ended: { how: "changed" as const, replacedBy: "ZZZZZZZZZ99" } };
    expect(await world.accounts.importTickets({ presented: claim, import: { tickets: [original] } })).toEqual({
      ok: true,
      value: { added: 0, total: 1 },
    });
    expect(await world.accounts.importTickets({ presented: claim, import: { tickets: [changed] } })).toEqual({
      ok: true,
      value: { added: 0, total: 1 },
    });
    expect(value(await world.accounts.tickets(claim))).toEqual([
      { ...original, ended: { how: "refunded", paidBackPence: 4020 } },
    ]);

    // consentedTickets still omits both meta and ended.
    const { meta: _, ...consented } = original;
    expect(await world.accounts.consentedTickets({ userId: claim.userId })).toEqual({ ok: true, value: [consented] });

    // SQLite triggers abort direct UPDATE or INSERT OR REPLACE against an ended row.
    expect(() =>
      world.rows(`user:${user.userId}`, "UPDATE saved_tickets SET status = 'live', ended_how = NULL WHERE utn = 'ABCDEFGH123'"),
    ).toThrow(/final/);
    expect(() =>
      world.rows(
        `user:${user.userId}`,
        "INSERT OR REPLACE INTO saved_tickets (utn, barcode233, origin_crs, dest_crs, travel_date, fare_pence, meta_json, status) VALUES ('ABCDEFGH123', 'x', 'PAD', 'CDF', '2027-01-12', 4520, '{}', 'live')",
      ),
    ).toThrow(/final/);
  });

  // admits: algorithmic: order-independent deduplication when one batch carries both live and ended copies of a UTN.
  test("prefers an ended copy in the same batch and allows ending an existing ticket at the 200-ticket cap", async () => {
    const world = makeWorld();
    const claim = await presented(await signIn(world));
    const live = ticket("ABCDEFGH123");
    const ended = { ...live, ended: { how: "changed" as const, replacedBy: "ABCDEFGH124" } };
    expect(await world.accounts.importTickets({ presented: claim, import: { tickets: [ended, live] } })).toEqual({
      ok: true,
      value: { added: 1, total: 1 },
    });
    expect(value(await world.accounts.tickets(claim))).toEqual([ended]);

    // Fill to the 200-ticket cap, then mark one existing live ticket as ended.
    const existingLive = ticket("TKT00000000");
    for (let from = 0; from < 192; from += 12) {
      const tickets = Array.from({ length: 12 }, (_, i) => ticket(numbered(from + i)));
      value(await world.accounts.importTickets({ presented: claim, import: { tickets } }));
    }
    const rest = Array.from({ length: 7 }, (_, i) => ticket(numbered(200 + i)));
    expect(value(await world.accounts.importTickets({ presented: claim, import: { tickets: rest } })).total).toBe(200);
    const endedExisting = { ...existingLive, ended: { how: "ended" as const } };
    expect(await world.accounts.importTickets({ presented: claim, import: { tickets: [endedExisting] } })).toEqual({
      ok: true,
      value: { added: 0, total: 200 },
    });
    expect(value(await world.accounts.tickets(claim)).find(({ utn }) => utn === existingLive.utn)).toEqual(endedExisting);
  });

  // admits: boundary-io: closed TicketEnded schema guards stored refund pence and replacement UTN at the RPC boundary.
  test("refuses malformed ended payloads", async () => {
    const world = makeWorld();
    const claim = await presented(await signIn(world));
    for (const badEnded of [
      { how: "cancelled" },
      { how: "refunded", paidBackPence: 10.5 },
      { how: "refunded", paidBackPence: -1 },
      { how: "changed", replacedBy: "short" },
      { how: "ended", extra: true },
    ]) {
      const bad = ticket("ABCDEFGH123", { ended: badEnded as never });
      expect((await world.accounts.importTickets({ presented: claim, import: { tickets: [bad] } })).ok).toBe(false);
    }
    expect(value(await world.accounts.tickets(claim))).toEqual([]);
  });
});

describe("passkey signers", () => {
  // admits: boundary-io: a stored COSE key must come back as the P-256 JWK the Mandate verifies against.
  test("list the public key of each passkey made for this site", async () => {
    const world = makeWorld();
    const user = await signIn(world);
    const passkey = await softPasskey(SITE);
    expect(await enrol(world, user, passkey)).toEqual({ ok: true, value: { enrolled: true } });
    const [signer] = value(await world.accounts.passkeySigners(await presented(user)));
    expect(signer).toMatchObject({ id: passkey.id, rpId: SITE.rpId, publicKey: { kty: "EC", crv: "P-256" } });
    expect(signer?.publicKey.x).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(signer)).not.toContain("counter");
  });

  // admits: integration: a passkey stored for another relying party must not be offered as a signer here.
  test("leave out a passkey made for another site", async () => {
    const world = makeWorld();
    const user = await signIn(world);
    expect(await enrol(world, user, await softPasskey(SITE))).toMatchObject({ ok: true });
    world.rows(`user:${user.userId}`, "UPDATE passkeys SET rp_id = 'other.example'");
    expect(value(await world.accounts.passkeySigners(await presented(user)))).toEqual([]);
  });
});
