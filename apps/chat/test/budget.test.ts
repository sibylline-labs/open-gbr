import { describe, expect, test } from "bun:test";
import { ACCOUNT, HOUR, makeBudget, SESSION } from "./support/world.ts";

const other = (digit: string) => digit.repeat(64);
const hold = { sessionKey: SESSION, accountKey: null, turns: 0, toolCalls: 0, tokens: 0, micropence: 0 } as const;
const spent = (tier: string) => ({ ok: false, status: 429, code: "chat_budget_exhausted", fields: { tier } });

describe("the concierge's budget", () => {
  // admits: algorithmic: three counters on one row are each at their own line, and a refusal must move none of them.
  test("lets one conversation have 20 turns, 40,000 tokens and 16 tool calls", async () => {
    for (const [most, one] of [
      [20, { turns: 1 }],
      [16, { toolCalls: 1 }],
      [40, { tokens: 1_000 }],
    ] as const) {
      const { object, rows } = makeBudget();
      for (let n = 0; n < most; n += 1) expect(await object.reserve({ ...hold, ...one })).toMatchObject({ ok: true });
      const before = rows("sessions");
      expect(await object.reserve({ ...hold, ...one })).toMatchObject(spent("session"));
      expect(rows("sessions")).toEqual(before);
      // Somebody else's conversation goes on.
      expect(await object.reserve({ ...hold, ...one, sessionKey: other("c") })).toMatchObject({ ok: true });
    }
  });

  // admits: algorithmic: an account's count runs across its conversations and starts again at midnight, not 24 hours on.
  test("lets one account have 100,000 tokens in a UTC day, over all its conversations", async () => {
    const { object, advance } = makeBudget();
    const ask = (digit: string, tokens: number) =>
      object.reserve({ ...hold, sessionKey: other(digit), accountKey: ACCOUNT, tokens });
    for (const digit of ["1", "2", "3"]) expect(await ask(digit, 33_000)).toMatchObject({ ok: true });
    expect(await ask("4", 1_001)).toMatchObject({ ...spent("account"), retryAfter: 15 * 3600 });
    expect(await ask("4", 1_000)).toMatchObject({ ok: true });
    advance(15 * HOUR);
    expect(await ask("5", 33_000)).toMatchObject({ ok: true });
  });

  // admits: algorithmic: the cap is in pence and the count in millionths of one, and the last penny must be spendable and no more.
  test("stops everyone at the day's cap, to the millionth of a penny", async () => {
    const { object, rows } = makeBudget({ CHAT_DAILY_BUDGET_PENCE: "2" });
    expect(await object.reserve({ ...hold, tokens: 1, micropence: 1_999_999 })).toMatchObject({ ok: true });
    expect(await object.reserve({ ...hold, sessionKey: other("c"), tokens: 1, micropence: 2 })).toMatchObject(spent("global"));
    expect(rows("sessions")).toHaveLength(1);
    expect(await object.reserve({ ...hold, sessionKey: other("c"), tokens: 1, micropence: 1 })).toMatchObject({ ok: true });
    expect(await object.reserve({ ...hold, sessionKey: other("d"), turns: 1 })).toMatchObject({ ok: true });
  });

  // admits: algorithmic: 0 must refuse a turn that costs nothing, and a cap that is not a whole number of pence must not pass for one.
  test("is switched off by 0, is 500 when unset, and refuses a cap it cannot read", async () => {
    const turn = { ...hold, turns: 1 } as const;
    expect(await makeBudget({ CHAT_DAILY_BUDGET_PENCE: "0" }).object.reserve(turn)).toMatchObject(spent("global"));
    for (const wrong of ["", "  ", "5.5", "-1", "£5", "99999999999"]) {
      expect(await makeBudget({ CHAT_DAILY_BUDGET_PENCE: wrong }).object.reserve(turn)).toMatchObject({ status: 503 });
    }
    const { object } = makeBudget();
    expect(await object.reserve({ ...hold, tokens: 1, micropence: 500_000_001 })).toMatchObject(spent("global"));
    expect(await object.reserve({ ...hold, tokens: 1, micropence: 500_000_000 })).toMatchObject({ ok: true });
  });

  // admits: algorithmic: a settle arrives late, twice or never, and the counts must be right or high and never low.
  test("gives back what a call did not use, once", async () => {
    const { object, rows } = makeBudget();
    const held = await object.reserve({ ...hold, accountKey: ACCOUNT, tokens: 5_000, micropence: 900 });
    if (!held.ok) throw new Error(held.code);
    const settle = { reservationId: held.value.reservationId!, tokens: 1_200, micropence: 300 };
    expect(await object.settle(settle)).toMatchObject({ value: { settled: true } });
    expect(await object.settle(settle)).toMatchObject({ value: { settled: false } });
    expect(rows("sessions")).toMatchObject([{ tokens: 1_200 }]);
    expect(rows("account_days")).toMatchObject([{ tokens: 1_200 }]);
    expect(rows("global_days")).toMatchObject([{ micropence: 300 }]);
  });

  // admits: integration: the job, the clock and four tables decide together when nothing about a passenger is left.
  test("forgets a conversation after a day, and then itself", async () => {
    const { object, advance, rows, alarm } = makeBudget();
    await object.reserve({ ...hold, accountKey: ACCOUNT, turns: 1, tokens: 10, micropence: 10 });
    advance(HOUR);
    await alarm();
    expect(rows("reservations")).toEqual([]);
    expect(rows("sessions")).toHaveLength(1);
    advance(24 * HOUR);
    await alarm();
    for (const table of ["sessions", "account_days", "global_days", "reservations"]) expect(rows(table)).toEqual([]);
  });
});
