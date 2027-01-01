import { describe, expect, test } from "bun:test";
import { MINUTE, makeWorld } from "./support/world.ts";

const EMAIL = "ada@example.com";
const PASSENGER = "203.0.113.7";
const STRANGER = "198.51.100.9";
const TRAIN = "192.0.2.44";
const REFUSED = { ok: false, status: 401, code: "verification_refused" };
const wrong = (code: string): string => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

describe("an open letter verification code", () => {
  // admits: algorithmic: two sliding counts share one table, and a limit read from the wrong one lets a network use up the hour or stops an address too soon.
  test("is capped at five an hour for each network and twenty for the address", async () => {
    const { campaign, mail, pass } = makeWorld();
    const ask = (network: string) => campaign.startVerification({ email: EMAIL, purpose: "participate", network });
    for (let sent = 1; sent <= 20; sent += 1) {
      expect(await ask(`198.51.100.${sent % 4}`)).toMatchObject({ ok: true });
      pass(MINUTE);
    }
    expect(await ask("198.51.100.2")).toMatchObject({ ok: false, status: 429, code: "code_rate_limited" });
    expect(await ask("203.0.113.7")).toMatchObject({ ok: false, status: 429, code: "code_rate_limited" });
    expect(mail).toHaveLength(20);
    pass(40 * MINUTE);
    expect(await ask("203.0.113.7")).toMatchObject({ ok: true });
  });

  // admits: integration: whose code a stranger's requests and guesses reach turns on the real Durable Object's storage and the entrypoint's schemas.
  test("cannot be stopped, replaced or locked by another network", async () => {
    const { campaign, lastCode, pass } = makeWorld();
    const start = (network: string) => campaign.startVerification({ email: EMAIL, purpose: "participate", network });
    const verify = (network: string, code: string, attempt?: string) =>
      campaign.verifyCode({ email: EMAIL, purpose: "participate", code, network, ...(attempt === undefined ? {} : { attempt }) });
    const started = await start(PASSENGER);
    const code = lastCode();
    const attempt = (started as { value: { attempt: string } }).value.attempt;

    const asked = [];
    for (let ask = 0; ask < 6; ask += 1) asked.push((await start(STRANGER)) as { ok: boolean });
    expect(asked.map(({ ok }) => ok)).toEqual([true, true, true, true, true, false]);
    for (let guess = 0; guess < 6; guess += 1) expect(await verify(STRANGER, wrong(code))).toMatchObject(REFUSED);
    pass(MINUTE);

    expect(await verify(TRAIN, code, attempt)).toMatchObject({ ok: true, value: { purpose: "participate" } });
  });

  // admits: boundary-io: an attempt that is no longer pending must refuse, not fall back to whatever the network last asked for.
  test("is refused, not found by network, when its attempt is not pending", async () => {
    const { campaign, lastCode } = makeWorld();
    const start = () => campaign.startVerification({ email: EMAIL, purpose: "participate", network: PASSENGER });
    await start();
    const code = lastCode();
    const lost = "0".repeat(26);
    expect(await campaign.verifyCode({ email: EMAIL, purpose: "participate", code, network: PASSENGER, attempt: lost })).toMatchObject(REFUSED);
    expect(await campaign.verifyCode({ email: EMAIL, purpose: "participate", code, network: PASSENGER })).toMatchObject({ ok: true });
  });

  // admits: boundary-io: a stored network must not be readable back to an address in a leaked ledger.
  test("keeps its network only as a hash", async () => {
    const { campaign, rows } = makeWorld();
    await campaign.startVerification({ email: EMAIL, purpose: "participate", network: PASSENGER });
    const [stored] = rows("SELECT network FROM email_codes") as { network: string }[];
    expect(stored?.network).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows("SELECT * FROM email_codes"))).not.toContain(PASSENGER);
  });
});
