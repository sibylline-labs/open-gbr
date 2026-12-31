/**
 * One passenger's vault, named `user:<ulid>`: sessions, sign-in identities, passkeys, consents and saved travel data.
 *
 * Invariants:
 *  - The passenger is the object's own name. No door takes a user id.
 *  - A door checks the credential's hash in the transaction that does the work, and caches nothing, so a session that
 *    ended fails on its next call.
 *  - A vault nobody signed in to answers `unauthenticated` and stores nothing.
 *  - An `erasing` vault has no session and opens none, and its `erase` job is owed until the storage is gone.
 */
import type { HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import {
  type HeraJobNames,
  type HeraJobScheduler,
  type HeraKeyedSyncTx,
  KeyedDurableObject,
  type SyncEffect,
} from "@sibylline-labs/hera/durable-object";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Effect, Schema } from "effect";
import {
  type Account,
  AccountsCodes,
  ConsentChange,
  type ConsentEvent,
  CredentialHash,
  PasskeyAssertion,
  type UserId,
} from "./contract.ts";
import { type AccountsEnv, SERVICE } from "./env.ts";
import { VAULTS } from "./lifecycle.ts";
import { errorName, log } from "./log.ts";
import { identity, vaultKey } from "./namer.ts";
import { relyingParty, verifyAssertion } from "./passkeys.ts";
import { answer } from "./rpc.ts";
import { VAULT_MIGRATIONS } from "./vault-schema.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 30 * DAY_MS;
const SESSIONS_PER_USER = 20;
const PASSKEYS_PER_USER = 10;
/** How recent a sign-in must be to add a passkey or delete the account, so an old stolen bearer can do neither. */
const FRESH_MS = 15 * 60 * 1000;
/** When the alarm takes over an erasure that its own request did not finish. */
const ERASE_RETRY_MS = 30 * 1000;

const ByHash = HeraSchema.closedStruct({ hash: CredentialHash });
const NewPasskey = HeraSchema.closedStruct({
  id: Schema.String,
  publicKey: Schema.Uint8Array,
  counter: Schema.Number,
  rpId: Schema.String,
  label: Schema.String,
});
const WithEmail = HeraSchema.closedStruct({ hash: CredentialHash, email: Schema.String });
const WithNewPasskey = HeraSchema.closedStruct({ hash: CredentialHash, passkey: NewPasskey });
const WithAssertion = HeraSchema.closedStruct({ hash: CredentialHash, assertion: PasskeyAssertion });
const WithConsent = HeraSchema.closedStruct({ hash: CredentialHash, change: ConsentChange });

type Tx = HeraKeyedSyncTx<UserId>;
type ConsentRow = {
  seq: number;
  purpose: string;
  action: string;
  document_version: string;
  at: number;
};

const consentEvent = (row: ConsentRow): ConsentEvent => ({
  ...HeraSchema.decodeSync(ConsentChange, {
    purpose: row.purpose,
    action: row.action,
    documentVersion: row.document_version,
  }),
  seq: row.seq,
  at: new Date(row.at).toISOString(),
});

/** Stores a session's hash, dropping dead ones and the oldest beyond the cap. Creates the account on the first. */
const openSession = (tx: Tx, hash: string, now: number) =>
  tx.gen(function* () {
    const [held] = yield* tx.query<{ status: string }>("SELECT status FROM vault WHERE id = 1");
    if (held === undefined) yield* VAULTS.insert(tx, { id: 1, status: "active", created_at: now });
    else if (held.status !== "active") return yield* AccountsCodes.make("sign_in_refused");
    const expiresAt = now + SESSION_TTL_MS;
    yield* tx.exec("DELETE FROM sessions WHERE expires_at <= ?", [now]);
    yield* tx.exec("INSERT INTO sessions (hash, created_at, expires_at) VALUES (?, ?, ?)", [hash, now, expiresAt]);
    yield* tx.exec(
      "DELETE FROM sessions WHERE hash NOT IN (SELECT hash FROM sessions ORDER BY created_at DESC, rowid DESC LIMIT ?)",
      [SESSIONS_PER_USER],
    );
    return { expiresAt };
  });

const passkeyIds = (tx: Tx) =>
  tx.gen(function* () {
    return (yield* tx.query<{ id: string }>("SELECT id FROM passkeys")).map(({ id }) => id);
  });

const insertPasskey = (tx: Tx, { id, publicKey, counter, rpId, label }: typeof NewPasskey.Type, now: number) =>
  tx.exec(
    "INSERT INTO passkeys (id, public_key, counter, rp_id, label, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    [id, publicKey, counter, rpId, label, now],
  );

const Base = KeyedDurableObject.configure<AccountsEnv, UserId>({
  service: SERVICE,
  key: vaultKey,
  migrations: VAULT_MIGRATIONS,
});

export class PassengerVaultDO extends Base {
  static readonly jobs = {
    erase: (_now: number, self: PassengerVaultDO) => Effect.as(self.#finishErasure(), null),
  };
  declare readonly jobs: HeraJobScheduler<HeraJobNames<typeof PassengerVaultDO>>;

  /** Opens a session for a proven address. */
  openWithEmail(input: typeof WithEmail.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("vault.openWithEmail", WithEmail, input, ({ hash, email }) =>
      this.db.transactSync((tx) =>
        tx.gen(function* () {
          const session = yield* openSession(tx, hash, now);
          yield* tx.exec("INSERT INTO identities (kind, subject) VALUES ('email', ?) ON CONFLICT DO NOTHING", [email]);
          return session;
        }),
      ), meta);
  }

  /** Opens the first session of an account made with a passkey. */
  openWithNewPasskey(input: typeof WithNewPasskey.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("vault.openWithNewPasskey", WithNewPasskey, input, ({ hash, passkey }) =>
      this.db.transactSync((tx) =>
        tx.gen(function* () {
          const session = yield* openSession(tx, hash, now);
          yield* insertPasskey(tx, passkey, now);
          return session;
        }),
      ), meta);
  }

  /**
   * Opens a session for a passkey assertion. The verify awaits between the read and the write, so the write matches the
   * counter it read: two assertions signed at one counter open one session.
   */
  openWithPasskey(input: typeof WithAssertion.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.openWithPasskey", WithAssertion, input, ({ hash, assertion }) =>
      Effect.gen({ self: this }, function* () {
        const refused = AccountsCodes.make("sign_in_refused");
        const rp = yield* relyingParty(this.env);
        if (!this.isInitialized()) return yield* refused;
        const [stored] = yield* this.db.query<{ public_key: ArrayBuffer; counter: number }>(
          "SELECT public_key, counter FROM passkeys WHERE id = ?",
          [assertion.id],
        );
        if (stored === undefined) return yield* refused;
        const counter = yield* verifyAssertion(rp, assertion, {
          publicKey: new Uint8Array(stored.public_key),
          counter: stored.counter,
        });
        const now = this.now();
        return yield* this.db.transactSync((tx) =>
          tx.gen(function* () {
            const moved = yield* tx.query(
              "UPDATE passkeys SET counter = ? WHERE id = ? AND counter = ? RETURNING id",
              [counter, assertion.id, stored.counter],
            );
            if (moved.length === 0) return yield* refused;
            return yield* openSession(tx, hash, now);
          }),
        );
      }), meta);
  }

  signOut(input: typeof ByHash.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.signOut", ByHash, input, ({ hash }) =>
      Effect.gen({ self: this }, function* () {
        if (this.isInitialized()) yield* this.db.exec("DELETE FROM sessions WHERE hash = ?", [hash]);
        return { signedOut: true as const };
      }), meta);
  }

  account(input: typeof ByHash.Encoded, meta?: HeraRpcInvokeMeta) {
    const userId = this.key;
    return answer("vault.account", ByHash, input, ({ hash }) =>
      this.#authed(hash, (tx) =>
        tx.gen(function* () {
          const [email] = yield* tx.query<{ subject: string }>("SELECT subject FROM identities WHERE kind = 'email'");
          const passkeys = yield* tx.query<{ id: string; label: string; created_at: number }>(
            "SELECT id, label, created_at FROM passkeys ORDER BY created_at, id",
          );
          return {
            userId,
            email: email?.subject ?? null,
            passkeys: passkeys.map(({ id, label, created_at }) => ({
              id,
              label,
              createdAt: new Date(created_at).toISOString(),
            })),
          } satisfies Account;
        }),
      ), meta);
  }

  /** The passkeys already held, for a session fresh enough to add another and a vault with room for it. */
  passkeyRoom(input: typeof ByHash.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.passkeyRoom", ByHash, input, ({ hash }) =>
      this.#authed(hash, (tx) =>
        tx.gen(function* () {
          const held = yield* passkeyIds(tx);
          if (held.length >= PASSKEYS_PER_USER) return yield* AccountsCodes.make("already_linked");
          return held;
        }), FRESH_MS), meta);
  }

  addPasskey(input: typeof WithNewPasskey.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("vault.addPasskey", WithNewPasskey, input, ({ hash, passkey }) =>
      this.#authed(hash, (tx) =>
        tx.gen(function* () {
          const held = yield* passkeyIds(tx);
          if (held.includes(passkey.id) || held.length >= PASSKEYS_PER_USER) {
            return yield* AccountsCodes.make("already_linked");
          }
          yield* insertPasskey(tx, passkey, now);
          return { enrolled: true as const };
        }), FRESH_MS), meta);
  }

  recordConsent(input: typeof WithConsent.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("vault.recordConsent", WithConsent, input, ({ hash, change }) =>
      this.#authed(hash, (tx) =>
        tx.gen(function* () {
          const [row] = yield* tx.query<{ seq: number }>(
            "INSERT INTO consent_events (purpose, action, document_version, at) VALUES (?, ?, ?, ?) RETURNING seq",
            [change.purpose, change.action, change.documentVersion, now],
          );
          return { ...change, seq: row?.seq ?? 0, at: new Date(now).toISOString() };
        }),
      ), meta);
  }

  consents(input: typeof ByHash.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.consents", ByHash, input, ({ hash }) =>
      this.#authed(hash, (tx) =>
        tx.gen(function* () {
          return (yield* tx.query<ConsentRow>("SELECT * FROM consent_events ORDER BY seq")).map(consentEvent);
        }),
      ), meta);
  }

  /**
   * Ends every session, then releases the identities and deletes the storage. Past the first transaction the erasure is
   * owed: a step that fails here is run again by the alarm.
   */
  erase(input: typeof ByHash.Encoded, meta?: HeraRpcInvokeMeta) {
    const { jobs } = this;
    const retryAt = this.now() + ERASE_RETRY_MS;
    return answer("vault.erase", ByHash, input, ({ hash }) =>
      Effect.gen({ self: this }, function* () {
        yield* this.#authed(hash, (tx) =>
          tx.gen(function* () {
            yield* VAULTS.transition(tx, 1, { from: ["active"], to: "erasing" });
            yield* tx.exec("DELETE FROM sessions");
            yield* jobs.schedule("erase", retryAt);
          }), FRESH_MS);
        return yield* this.#finishErasure().pipe(
          Effect.as({ status: "erased" as const }),
          Effect.catch((error) =>
            Effect.as(log.warn("accounts.erasure_deferred", { error_name: errorName(error) }), {
              status: "erasing" as const,
            }),
          ),
        );
      }), meta);
  }

  /** Each step can be repeated: a release matches the owner, and the rows it reads go last. */
  #finishErasure() {
    return Effect.gen({ self: this }, function* () {
      const userId = this.key;
      const held = yield* this.db.query<{ kind: "email" | "passkey"; subject: string }>(
        "SELECT kind, subject FROM identities WHERE kind = 'email' UNION ALL SELECT 'passkey', id FROM passkeys",
      );
      for (const { kind, subject } of held) {
        const pointer = yield* Effect.promise(() => identity(this.env, kind, subject));
        yield* pointer.release({ userId });
      }
      yield* Effect.tryPromise({ try: () => this.purgeStorage(), catch: (error) => error });
    });
  }

  /** Runs `body` for the live session behind `hash`, signed in within `freshMs`. A use extends it, at most once a day. */
  #authed<A, E>(hash: string, body: (tx: Tx) => SyncEffect<A, E>, freshMs = Number.POSITIVE_INFINITY) {
    if (!this.isInitialized()) return Effect.fail(AccountsCodes.make("unauthenticated"));
    const now = this.now();
    return this.db.transactSync((tx) =>
      tx.gen(function* () {
        const [session] = yield* tx.query<{ created_at: number; expires_at: number }>(
          "SELECT created_at, expires_at FROM sessions WHERE hash = ? AND expires_at > ?",
          [hash, now],
        );
        if (session === undefined) return yield* AccountsCodes.make("unauthenticated");
        if (now - session.created_at > freshMs) return yield* AccountsCodes.make("reauth_required");
        const expiresAt = now + SESSION_TTL_MS;
        if (expiresAt - session.expires_at >= DAY_MS) {
          yield* tx.exec("UPDATE sessions SET expires_at = ? WHERE hash = ?", [expiresAt, hash]);
        }
        return yield* body(tx);
      }),
    );
  }
}
