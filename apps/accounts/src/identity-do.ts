/**
 * One email address or passkey, named by its kind and hash: the user it belongs to and, for an address, the codes sent
 * to it.
 *
 * Invariants:
 *  - The first claimant keeps the identity until that same account is erased. The vault is asked whether it holds
 *    this identity, and a claim it knows nothing of is let go. Only a claim that has stood for a minute is asked about,
 *    and it is let go only if nobody claimed again while the vault was answering. `claimed_at` tells claims apart.
 *  - A code is stored as a peppered hash, and the right guess spends it in the same transaction, so one code answers one
 *    sign-in.
 *  - A code is reached by its id, which only whoever asked for it is told, or else from the network that asked. So nobody
 *    on another network can spend, replace or lock a passenger's code. Each takes five guesses.
 *  - The rows are the hourly caps: each goes an hour after it was issued, so their count is the codes sent in that hour.
 *    One network's cap is below the address's, so no network can use up the hour for the others.
 *  - A browser that signed in with a code is known for 90 days, by a signed token that only it holds. Refused by either
 *    cap, known browsers share a few codes more. Those are left out of both caps and are found by their id alone, so
 *    nobody without the token is told anything by them, not even on the same network.
 *  - The token is good for this address and the account that holds it. It is stored nowhere. One that is not good is
 *    checked and answered just as none is.
 *  - A network is stored as a peppered hash, and goes with its code.
 *  - Nothing here depends on whether the address has an account, and every refusal of a code is the same answer.
 *  - An identity with no owner and no code left deletes itself. An erased account's address keeps its spent codes, which
 *    name nobody, until the hour is up: erasing them would reset the cap.
 */
import type { HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { constantTimeEqual } from "@sibylline-labs/hera/core";
import { type HeraJobNames, type HeraJobScheduler, KeyedDurableObject } from "@sibylline-labs/hera/durable-object";
import { HeraError } from "@sibylline-labs/hera/errors";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Effect, Schema } from "effect";
import { AccountsCodes, KnownBrowser, UserId } from "./contract.ts";
import { type AccountsEnv, SERVICE } from "./env.ts";
import { CODES } from "./lifecycle.ts";
import { log, misconfigured } from "./log.ts";
import { CONFIRM_AFTER_MS, identityKey, vault } from "./namer.ts";
import { answer, answerBare } from "./rpc.ts";
import { drawCode, keyedHash, signKnown, usablePepper } from "./secrets.ts";

const CODE_TTL_MS = 5 * 60 * 1000;
const WINDOW_MS = 60 * 60 * 1000;
const CODES_PER_NETWORK = 5;
const CODES_PER_ADDRESS = 20;
/** Sent to known browsers above both caps. */
const CODES_KEPT_FOR_KNOWN = 5;
const KNOWN_MS = 90 * 24 * 60 * 60 * 1000;
const GUESSES_PER_CODE = 5;

const ByUser = HeraSchema.closedStruct({ userId: UserId });
const IssueInput = HeraSchema.closedStruct({ network: Schema.String, known: Schema.optionalKey(KnownBrowser) });
const RedeemInput = HeraSchema.closedStruct({
  code: Schema.String,
  network: Schema.String,
  attempt: Schema.optionalKey(Schema.String),
});
const WithdrawInput = HeraSchema.closedStruct({ id: Schema.String });

type OwnerRow = { user_id: string; claimed_at: number };
type CodeRow = { id: string; code_hash: string; guesses: number; expires_at: number };

const Base = KeyedDurableObject.configure<AccountsEnv>({
  service: SERVICE,
  key: identityKey,
  migrations: [
    {
      version: 1,
      name: "identity",
      sql: [
        "CREATE TABLE owner (id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1), user_id TEXT NOT NULL, claimed_at INTEGER NOT NULL)",
        `CREATE TABLE email_codes (
          id TEXT NOT NULL PRIMARY KEY,
          code_hash TEXT NOT NULL,
          guesses INTEGER NOT NULL,
          issued_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('pending', 'used', 'expired', 'locked'))
        )`,
      ],
    },
    {
      version: 2,
      name: "code_network",
      sql: ["ALTER TABLE email_codes ADD COLUMN network TEXT NOT NULL DEFAULT ''"],
    },
    {
      version: 3,
      name: "reserved_codes",
      sql: ["ALTER TABLE email_codes ADD COLUMN reserved INTEGER NOT NULL DEFAULT 0 CHECK (reserved IN (0, 1))"],
    },
  ],
});

export class IdentityDO extends Base {
  static readonly jobs = {
    confirm: (now: number, self: IdentityDO): Effect.Effect<number | null, unknown> => self.#confirm(now),
    prune: (now: number, self: IdentityDO) => self.#prune(now),
  };
  declare readonly jobs: HeraJobScheduler<HeraJobNames<typeof IdentityDO>>;

  /** The user this identity belongs to, or null. */
  owner(meta?: HeraRpcInvokeMeta) {
    return answerBare(
      "identity.owner",
      () =>
        this.isInitialized()
          ? Effect.map(this.#claim(), (held) => held?.userId ?? null)
          : Effect.succeed(null),
      meta,
    );
  }

  /** Gives the identity to `userId` if nobody holds it, and answers its holder. */
  claim(input: typeof ByUser.Encoded, meta?: HeraRpcInvokeMeta) {
    const { jobs } = this;
    const now = this.now();
    return answer(
      "identity.claim",
      ByUser,
      input,
      ({ userId }) =>
        this.db.transactSync((tx) =>
          tx.gen(function* () {
            const [held] = yield* tx.query<OwnerRow>("SELECT user_id, claimed_at FROM owner WHERE id = 1");
            if (held === undefined) {
              yield* tx.exec("INSERT INTO owner (id, user_id, claimed_at) VALUES (1, ?, ?)", [userId, now]);
              yield* jobs.schedule("confirm", now + CONFIRM_AFTER_MS);
              return userId;
            }
            // Whoever claims is about to use the answer, so a check that is due waits for them.
            yield* tx.exec("UPDATE owner SET claimed_at = ? WHERE id = 1", [Math.max(now, held.claimed_at + 1)]);
            return HeraSchema.decodeSync(UserId, held.user_id);
          }),
        ),
      meta,
    );
  }

  /** Lets go of the identity if `userId` still holds it. Repeating it changes nothing. */
  release(input: typeof ByUser.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer(
      "identity.release",
      ByUser,
      input,
      ({ userId }) =>
        Effect.as(this.isInitialized() ? this.#release(userId) : Effect.void, { released: true as const }),
      meta,
    );
  }

  /** What makes the caller's browser known to this address, or null if `userId` no longer holds it. */
  knownBrowser(input: typeof ByUser.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("identity.knownBrowser", ByUser, input, ({ userId }) => this.#mintKnown(userId), meta);
  }

  /**
   * Mints a code, or refuses when this network or this address has had its codes for the hour and the browser is not
   * known, or the codes kept for known ones have gone too.
   */
  issueCode(input: typeof IssueInput.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("identity.issueCode", IssueInput, input, ({ network, known }) => this.#issue(network, known), meta);
  }

  /** Forgets a code that was never sent, so it does not count. */
  withdrawCode(input: typeof WithdrawInput.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer(
      "identity.withdrawCode",
      WithdrawInput,
      input,
      ({ id }) =>
        Effect.as(this.db.exec("DELETE FROM email_codes WHERE id = ?", [id]), { withdrawn: true as const }),
      meta,
    );
  }

  /** Spends the pending code of this attempt, or else the last one this network asked for within its cap, if `code` is right. */
  redeemCode(input: typeof RedeemInput.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("identity.redeemCode", RedeemInput, input, (guess) => this.#redeem(guess), meta);
  }

  /** Runs with no other event before the storage goes, so an identity claimed since the last look is kept. */
  protected override beforePurge() {
    return Effect.flatMap(this.#isEmpty(), (empty) =>
      empty ? Effect.void : Effect.fail(HeraError.conflict("The identity is in use again")),
    );
  }

  #claim() {
    return Effect.map(this.db.query<OwnerRow>("SELECT user_id, claimed_at FROM owner WHERE id = 1"), ([row]) =>
      row === undefined
        ? null
        : { userId: HeraSchema.decodeSync(UserId, row.user_id), claimedAt: row.claimed_at },
    );
  }

  /** The `prune` job deletes the storage. A purge resets its object, so one made in a call can lose the call's answer. */
  #release(userId: UserId) {
    const { jobs } = this;
    const now = this.now();
    return this.db.transactSync((tx) =>
      tx.gen(function* () {
        yield* tx.exec("DELETE FROM owner WHERE id = 1 AND user_id = ?", [userId]);
        yield* jobs.schedule("prune", now + CONFIRM_AFTER_MS);
      }),
    );
  }

  /** Answers when to look again, or null when done. A vault that does not answer fails the job, which is then run again. */
  #confirm(now: number): Effect.Effect<number | null, unknown> {
    return Effect.gen({ self: this }, function* () {
      const asked = yield* this.#claim();
      if (asked === null) return null;
      const due = asked.claimedAt + CONFIRM_AFTER_MS;
      if (due > now) return due;
      if (yield* vault(this.env, asked.userId).holds({ identity: this.key })) return null;
      const current = yield* this.#claim();
      if (current === null) return null;
      if (current.claimedAt !== asked.claimedAt || current.userId !== asked.userId) {
        return current.claimedAt + CONFIRM_AFTER_MS;
      }
      yield* this.#release(asked.userId);
      return null;
    });
  }

  #isEmpty() {
    return Effect.map(
      this.db.query<{ held: number }>(
        "SELECT (SELECT COUNT(*) FROM owner) + (SELECT COUNT(*) FROM email_codes) AS held",
      ),
      ([row]) => row?.held === 0,
    );
  }

  /** Losing the race to a new claim or code is fine: the identity then has a reason to stay. */
  #eraseIfEmpty() {
    return Effect.gen({ self: this }, function* () {
      if (!(yield* this.#isEmpty())) return;
      yield* Effect.tryPromise({ try: () => this.purgeStorage(), catch: (error) => error }).pipe(
        Effect.catch((error) => Effect.flatMap(this.#isEmpty(), (empty) => (empty ? Effect.fail(error) : Effect.void))),
      );
    });
  }

  #pepper() {
    const pepper = usablePepper(this.env.OTP_PEPPER);
    return pepper === null ? misconfigured("OTP_PEPPER") : Effect.succeed(pepper);
  }

  #mintKnown(userId: UserId) {
    return Effect.gen({ self: this }, function* () {
      if (!this.isInitialized()) return null;
      const pepper = yield* this.#pepper();
      if ((yield* this.#claim())?.userId !== userId) return null;
      const until = String(this.now() + KNOWN_MS);
      return KnownBrowser.make(`${until}.${yield* this.#signKnown(pepper, userId, until)}`);
    });
  }

  #signKnown(pepper: string, holder: string, until: string) {
    return Effect.promise(() => signKnown(pepper, this.key, holder, until));
  }

  /** Signs whether or not anyone holds the address, so the time it takes does not tell. */
  #isKnown(pepper: string, known: KnownBrowser) {
    return Effect.gen({ self: this }, function* () {
      const [until = "", signature = ""] = known.split(".");
      const holder = this.isInitialized() ? yield* this.#claim() : null;
      const expected = yield* this.#signKnown(pepper, holder?.userId ?? "", until);
      return constantTimeEqual(signature, expected) && holder !== null && Number(until) > this.now();
    });
  }

  #issue(from: string, token: KnownBrowser | undefined) {
    return Effect.gen({ self: this }, function* () {
      const pepper = yield* this.#pepper();
      const issued = { id: crypto.randomUUID(), code: drawCode() };
      const [codeHash, network] = yield* Effect.promise(() =>
        Promise.all([keyedHash(pepper, this.key, issued.code), keyedHash(pepper, this.key, from)]),
      );
      const known = token !== undefined && (yield* this.#isKnown(pepper, token));
      const now = this.now();
      const { db, jobs } = this;
      const over = yield* db.transactSync((tx) =>
        tx.gen(function* () {
          yield* tx.exec("DELETE FROM email_codes WHERE issued_at <= ?", [now - WINDOW_MS]);
          const rows = yield* tx.query<{ issued_at: number; network: string; reserved: number }>(
            "SELECT issued_at, network, reserved FROM email_codes ORDER BY issued_at",
          );
          const sent = rows.filter((code) => code.reserved === 0);
          const kept = rows.filter((code) => code.reserved === 1);
          const own = sent.filter((code) => code.network === network);
          const full =
            own[0] !== undefined && own.length >= CODES_PER_NETWORK
              ? { limit: "network", since: own[0].issued_at }
              : sent[0] !== undefined && sent.length >= CODES_PER_ADDRESS
                ? { limit: "address", since: sent[0].issued_at }
                : null;
          if (full !== null && !known) return full;
          if (full !== null && kept[0] !== undefined && kept.length >= CODES_KEPT_FOR_KNOWN) {
            return { limit: full.limit, since: Math.min(full.since, kept[0].issued_at) };
          }
          yield* CODES.insert(tx, {
            id: issued.id,
            code_hash: codeHash,
            guesses: 0,
            issued_at: now,
            expires_at: now + CODE_TTL_MS,
            status: "pending",
            network,
            reserved: full === null ? 0 : 1,
          });
          yield* jobs.ensure("prune", now + WINDOW_MS);
          return null;
        }),
      );
      if (over === null) return issued;
      yield* log.warn("accounts.code_limited", { limit: over.limit });
      return yield* HeraError.rateLimited("Too many codes were sent to this address", {
        retryAfter: Math.max(1, Math.ceil((over.since + WINDOW_MS - now) / 1000)),
      });
    });
  }

  #redeem({ code, network: from, attempt }: typeof RedeemInput.Type) {
    return Effect.gen({ self: this }, function* () {
      const pepper = yield* this.#pepper();
      const [codeHash, network] = yield* Effect.promise(() =>
        Promise.all([keyedHash(pepper, this.key, code), keyedHash(pepper, this.key, from)]),
      );
      const outcome = this.isInitialized() ? yield* this.#guess(codeHash, network, attempt) : "refused";
      if (outcome === "right") return { redeemed: true as const };
      if (outcome === "locked") yield* log.warn("accounts.code_locked");
      return yield* AccountsCodes.make("sign_in_refused");
    });
  }

  /** Commits the guess whatever it was: a failure inside the transaction would roll the counter back. */
  #guess(codeHash: string, network: string, attempt: string | undefined) {
    const now = this.now();
    return this.db.transactSync((tx) =>
      tx.gen(function* () {
        const [held] = yield* tx.query<CodeRow>(
          `SELECT id, code_hash, guesses, expires_at FROM email_codes WHERE status = 'pending'
            AND (id = ? OR (? IS NULL AND network = ? AND reserved = 0)) ORDER BY issued_at DESC, rowid DESC LIMIT 1`,
          [attempt ?? null, attempt ?? null, network],
        );
        if (held === undefined) return "refused";
        if (held.expires_at <= now) {
          yield* CODES.transition(tx, held.id, { from: ["pending"], to: "expired" });
          return "refused";
        }
        if (constantTimeEqual(codeHash, held.code_hash)) {
          yield* CODES.transition(tx, held.id, { from: ["pending"], to: "used" });
          return "right";
        }
        const guesses = held.guesses + 1;
        if (guesses >= GUESSES_PER_CODE) {
          yield* CODES.transition(tx, held.id, { from: ["pending"], to: "locked", set: { guesses } });
          return "locked";
        }
        yield* tx.exec("UPDATE email_codes SET guesses = ? WHERE id = ?", [guesses, held.id]);
        return "refused";
      }),
    );
  }

  /** Deletes codes an hour old; answers when the next one is due, or null when none is left. */
  #prune(now: number) {
    return Effect.gen({ self: this }, function* () {
      yield* this.db.exec("DELETE FROM email_codes WHERE issued_at <= ?", [now - WINDOW_MS]);
      const [oldest] = yield* this.db.query<{ issued_at: number | null }>(
        "SELECT MIN(issued_at) AS issued_at FROM email_codes",
      );
      if (oldest?.issued_at != null) return oldest.issued_at + WINDOW_MS;
      yield* this.#eraseIfEmpty();
      return null;
    });
  }
}
