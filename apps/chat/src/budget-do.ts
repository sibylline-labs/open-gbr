/**
 * What the concierge has spent, in one EU object: by conversation, by account and in all.
 *
 * Invariants:
 *  - Nothing is spent that was not reserved first. One transaction reads all three caps and writes all three counts, or
 *    refuses and writes nothing.
 *  - Money is counted in millionths of a penny, which are whole numbers: at P pence for a million tokens, one token
 *    costs exactly P of them.
 *  - A reservation that is never settled stays charged, so a lost reply or a dead Worker can only overcount.
 *  - It holds hashes and counts for a day or so, and never a message.
 */
import type { HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { type HeraJobNames, type HeraJobScheduler, KeyedDurableObject } from "@sibylline-labs/hera/durable-object";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Effect, Schema } from "effect";
import { type BudgetTier, ChatCodes, SELF_HOST_URL } from "./contract.ts";
import { type ChatEnv, dailyBudget, SERVICE } from "./env.ts";
import { log, misconfigured } from "./log.ts";
import { chatBudgetKey } from "./namer.ts";
import { answer } from "./rpc.ts";

const SESSION_TURNS = 20;
const SESSION_TOKENS = 40_000;
const SESSION_TOOL_CALLS = 16;
const ACCOUNT_DAY_TOKENS = 100_000;
const MICROPENCE = 1_000_000;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Far longer than a turn may take. */
const RESERVATION_MS = HOUR_MS;

const KeyHash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const Count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000_000_000 }));

const ReserveInput = HeraSchema.closedStruct({
  sessionKey: KeyHash,
  accountKey: Schema.NullOr(KeyHash),
  /** 1 for the first reservation of a turn, and 0 for the rest of it. */
  turns: Schema.Literals([0, 1]),
  toolCalls: Count,
  tokens: Count,
  micropence: Count,
});
const SettleInput = HeraSchema.closedStruct({
  reservationId: Schema.String.check(Schema.isMaxLength(36)),
  tokens: Count,
  micropence: Count,
});

export interface Reserved {
  /** Null when no tokens were reserved, so there is nothing to settle. */
  readonly reservationId: string | null;
  readonly turnsLeft: number;
}

type SessionRow = { turns: number; tokens: number; tool_calls: number; opened_at: number };
type ReservationRow = { session_key: string; account_key: string | null; day: number; tokens: number; micropence: number };

const Base = KeyedDurableObject.configure<ChatEnv>({
  service: SERVICE,
  key: chatBudgetKey,
  migrations: [
    {
      version: 1,
      name: "chat_budget",
      sql: [
        `CREATE TABLE sessions (
          session_key TEXT NOT NULL PRIMARY KEY,
          turns INTEGER NOT NULL,
          tokens INTEGER NOT NULL,
          tool_calls INTEGER NOT NULL,
          opened_at INTEGER NOT NULL
        )`,
        `CREATE INDEX idx_sessions_opened ON sessions (opened_at)`,
        `CREATE TABLE account_days (
          account_key TEXT NOT NULL,
          day INTEGER NOT NULL,
          tokens INTEGER NOT NULL,
          PRIMARY KEY (account_key, day)
        )`,
        `CREATE TABLE global_days (
          day INTEGER NOT NULL PRIMARY KEY,
          micropence INTEGER NOT NULL
        )`,
        `CREATE TABLE reservations (
          id TEXT NOT NULL PRIMARY KEY,
          session_key TEXT NOT NULL,
          account_key TEXT,
          day INTEGER NOT NULL,
          tokens INTEGER NOT NULL,
          micropence INTEGER NOT NULL,
          reserved_at INTEGER NOT NULL
        )`,
      ],
    },
  ],
});

const secondsUntil = (at: number, now: number): number => Math.max(1, Math.ceil((at - now) / 1000));
const refused = (tier: BudgetTier, until: number, now: number) => ({ ok: false as const, tier, retryAfter: secondsUntil(until, now) });

export class ChatBudgetDO extends Base {
  static readonly jobs = {
    prune: (now: number, self: ChatBudgetDO) => self.#prune(now),
  };
  declare readonly jobs: HeraJobScheduler<HeraJobNames<typeof ChatBudgetDO>>;

  #prune(now: number) {
    const today = Math.floor(now / DAY_MS);
    return this.db.transactSync((tx) =>
      tx.gen(function* () {
        yield* tx.exec("DELETE FROM sessions WHERE opened_at <= ?", [now - DAY_MS]);
        yield* tx.exec("DELETE FROM account_days WHERE day < ?", [today]);
        yield* tx.exec("DELETE FROM global_days WHERE day < ?", [today]);
        yield* tx.exec("DELETE FROM reservations WHERE reserved_at <= ?", [now - RESERVATION_MS]);
        const [left] = yield* tx.query<{ count: number }>(
          `SELECT (SELECT COUNT(*) FROM sessions) + (SELECT COUNT(*) FROM account_days)
                + (SELECT COUNT(*) FROM global_days) + (SELECT COUNT(*) FROM reservations) AS count`,
        );
        return (left?.count ?? 0) > 0 ? now + HOUR_MS : null;
      }),
    );
  }

  /** Holds tokens, money and tool calls against all three caps, or fails with `chat_budget_exhausted`. */
  reserve(input: typeof ReserveInput.Encoded, meta?: HeraRpcInvokeMeta) {
    const { db, jobs, env } = this;
    const now = this.now();
    const day = Math.floor(now / DAY_MS);
    const midnight = (day + 1) * DAY_MS;
    return answer(
      "chat_budget.reserve",
      ReserveInput,
      input,
      ({ sessionKey, accountKey, turns, toolCalls, tokens, micropence }) =>
        Effect.gen(function* () {
          const cap = dailyBudget(env);
          if (cap === null) return yield* misconfigured("CHAT_DAILY_BUDGET_PENCE");
          const id = crypto.randomUUID();
          const outcome = yield* db.transactSync((tx) =>
            tx.gen(function* () {
              const [global] = yield* tx.query<{ micropence: number }>("SELECT micropence FROM global_days WHERE day = ?", [day]);
              if (cap === 0 || (global?.micropence ?? 0) + micropence > cap * MICROPENCE) return refused("global", midnight, now);

              if (accountKey !== null) {
                const [account] = yield* tx.query<{ tokens: number }>(
                  "SELECT tokens FROM account_days WHERE account_key = ? AND day = ?",
                  [accountKey, day],
                );
                if ((account?.tokens ?? 0) + tokens > ACCOUNT_DAY_TOKENS) return refused("account", midnight, now);
              }

              yield* tx.exec("DELETE FROM sessions WHERE session_key = ? AND opened_at <= ?", [sessionKey, now - DAY_MS]);
              const [session = { turns: 0, tokens: 0, tool_calls: 0, opened_at: now }] = yield* tx.query<SessionRow>(
                "SELECT turns, tokens, tool_calls, opened_at FROM sessions WHERE session_key = ?",
                [sessionKey],
              );
              if (
                session.turns + turns > SESSION_TURNS ||
                session.tokens + tokens > SESSION_TOKENS ||
                session.tool_calls + toolCalls > SESSION_TOOL_CALLS
              ) {
                return refused("session", session.opened_at + DAY_MS, now);
              }

              yield* tx.exec(
                `INSERT INTO sessions (session_key, turns, tokens, tool_calls, opened_at) VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (session_key) DO UPDATE SET turns = turns + excluded.turns,
                   tokens = tokens + excluded.tokens, tool_calls = tool_calls + excluded.tool_calls`,
                [sessionKey, turns, tokens, toolCalls, now],
              );
              yield* jobs.ensure("prune", now + HOUR_MS);
              const turnsLeft = SESSION_TURNS - session.turns - turns;
              if (tokens === 0 && micropence === 0) return { ok: true as const, reservationId: null, turnsLeft };

              if (accountKey !== null) {
                yield* tx.exec(
                  `INSERT INTO account_days (account_key, day, tokens) VALUES (?, ?, ?)
                   ON CONFLICT (account_key, day) DO UPDATE SET tokens = tokens + excluded.tokens`,
                  [accountKey, day, tokens],
                );
              }
              yield* tx.exec(
                `INSERT INTO global_days (day, micropence) VALUES (?, ?)
                 ON CONFLICT (day) DO UPDATE SET micropence = micropence + excluded.micropence`,
                [day, micropence],
              );
              yield* tx.exec(
                `INSERT INTO reservations (id, session_key, account_key, day, tokens, micropence, reserved_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [id, sessionKey, accountKey, day, tokens, micropence, now],
              );
              return { ok: true as const, reservationId: id, turnsLeft };
            }),
          );

          if (!outcome.ok) {
            yield* log.warn("chat.budget_refused", { tier: outcome.tier });
            return yield* ChatCodes.make("chat_budget_exhausted", {
              retryAfter: outcome.retryAfter,
              fields: { tier: outcome.tier, selfHost: SELF_HOST_URL },
            });
          }
          const { reservationId, turnsLeft } = outcome;
          return { reservationId, turnsLeft } satisfies Reserved;
        }),
      meta,
    );
  }

  /** Puts what was used in place of what was reserved. A reservation is settled once, and a second call changes nothing. */
  settle(input: typeof SettleInput.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer(
      "chat_budget.settle",
      SettleInput,
      input,
      ({ reservationId, tokens, micropence }) =>
        this.db.transactSync((tx) =>
          tx.gen(function* () {
            const [held] = yield* tx.query<ReservationRow>(
              "SELECT session_key, account_key, day, tokens, micropence FROM reservations WHERE id = ?",
              [reservationId],
            );
            if (held === undefined) return { settled: false };
            yield* tx.exec("DELETE FROM reservations WHERE id = ?", [reservationId]);
            yield* tx.exec("UPDATE sessions SET tokens = MAX(0, tokens + ?) WHERE session_key = ?", [tokens - held.tokens, held.session_key]);
            yield* tx.exec("UPDATE account_days SET tokens = tokens + ? WHERE account_key = ? AND day = ?", [
              tokens - held.tokens,
              held.account_key,
              held.day,
            ]);
            yield* tx.exec("UPDATE global_days SET micropence = micropence + ? WHERE day = ?", [
              micropence - held.micropence,
              held.day,
            ]);
            return { settled: true };
          }),
        ),
      meta,
    );
  }
}
