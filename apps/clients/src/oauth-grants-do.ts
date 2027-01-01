/**
 * What one passenger has let apps do in their name, and which assertions one server app has used. `namer.ts` says which
 * methods are for which.
 *
 * Invariants:
 *  - Each method decides and writes in one transaction, so of two uses of one code, refresh token or assertion, one works.
 *  - A code or refresh token that is used twice was copied, so its grant ends, with every token that came of it.
 *  - A grant is live while its row exists. Nothing here knows whether its app may still work: whoever issues asks the app.
 *  - Only hashes are stored. An object nobody consented in answers no, and stores nothing.
 *  - A closed account takes no new grant.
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
import { ClientId, ClientsCodes, Nothing, Scope } from "./contract.ts";
import { type ClientsEnv, SERVICE } from "./env.ts";
import { grantsKey } from "./namer.ts";
import { REPLAY_WINDOW_MS } from "./proof.ts";
import { answer } from "./rpc.ts";
import { GRANTS_MIGRATIONS } from "./schema.ts";

const CODE_TTL_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const REFRESH_TTL_MS = 30 * DAY_MS;

const Hash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const Scopes = Schema.Array(Scope);
const StoredScopes = Schema.fromJsonString(Scopes);
const readScopes = HeraSchema.decodeSync(StoredScopes);
const writeScopes = HeraSchema.encodeSync(StoredScopes);

const NewCode = HeraSchema.closedStruct({
  code: Hash,
  clientId: ClientId,
  redirectUri: Schema.String,
  challenge: Schema.String,
  scopes: Scopes,
});
const Redemption = HeraSchema.closedStruct({
  code: Hash,
  clientId: ClientId,
  /** Null when the app did not repeat it. PKCE already ties the code to whoever asked for it. */
  redirectUri: Schema.NullOr(Schema.String),
  challenge: Schema.String,
  /** The refresh token that comes of it. */
  next: Hash,
});
const Rotation = HeraSchema.closedStruct({ presented: Hash, clientId: ClientId, next: Hash });
const ByClient = HeraSchema.closedStruct({ clientId: ClientId });
const Assertion = HeraSchema.closedStruct({ jti: Hash });
/** More than any passenger will consent to. It bounds the reply and the registry reads that follow. */
const APPS_LISTED = 200;

type Tx = HeraKeyedSyncTx<string>;
/** `reused` is a copy being used, which has just ended its grant. */
export type Outcome =
  | { readonly outcome: "granted"; readonly scopes: readonly Scope[] }
  | { readonly outcome: "refused" | "reused" };
const REFUSED: Outcome = { outcome: "refused" };

const endGrant = (tx: Tx, grantId: string) =>
  tx.gen(function* () {
    yield* tx.exec("DELETE FROM refresh_tokens WHERE grant_id = ?", [grantId]);
    yield* tx.exec("DELETE FROM grants WHERE id = ?", [grantId]);
    return { outcome: "reused" } satisfies Outcome;
  });

const keepRefresh = (tx: Tx, hash: string, grantId: string, now: number) =>
  tx.exec("INSERT INTO refresh_tokens (hash, grant_id, expires_at, spent) VALUES (?, ?, ?, 0)", [
    hash,
    grantId,
    now + REFRESH_TTL_MS,
  ]);

const Base = KeyedDurableObject.configure<ClientsEnv>({
  service: SERVICE,
  key: grantsKey,
  migrations: GRANTS_MIGRATIONS,
});

export class OAuthGrantsDO extends Base {
  static readonly jobs = {
    /**
     * Drops what has run out, once a day while anything is left. A code is kept for a day after it was used, and a spent
     * refresh token for as long as it would have lived, so that a second use is still seen.
     */
    sweep: (now: number, { db }: OAuthGrantsDO): Effect.Effect<number | null, unknown> =>
      db.transactSync((tx) =>
        tx.gen(function* () {
          yield* tx.exec("DELETE FROM codes WHERE expires_at <= ?", [now - DAY_MS]);
          yield* tx.exec("DELETE FROM refresh_tokens WHERE expires_at <= ?", [now]);
          yield* tx.exec("DELETE FROM grants WHERE id NOT IN (SELECT grant_id FROM refresh_tokens)");
          yield* tx.exec("DELETE FROM assertions WHERE expires_at <= ?", [now]);
          const left = yield* tx.query(
            "SELECT 1 FROM codes UNION ALL SELECT 1 FROM refresh_tokens UNION ALL SELECT 1 FROM assertions LIMIT 1",
          );
          return left.length > 0 ? now + DAY_MS : null;
        }),
      ),
  };
  declare readonly jobs: HeraJobScheduler<HeraJobNames<typeof OAuthGrantsDO>>;

  // ── user ────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Keeps the code for what the passenger has just agreed to. */
  storeCode(input: typeof NewCode.Encoded, meta?: HeraRpcInvokeMeta) {
    const { jobs } = this;
    const now = this.now();
    return answer("grants.storeCode", NewCode, input, ({ code, clientId, redirectUri, challenge, scopes }) =>
      this.db.transactSync((tx) =>
        tx.gen(function* () {
          if ((yield* tx.query("SELECT 1 FROM closed")).length > 0) return yield* ClientsCodes.make("consent_refused");
          yield* tx.exec(
            "INSERT INTO codes (hash, client_id, redirect_uri, challenge, scopes, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
            [code, clientId, redirectUri, challenge, writeScopes(scopes), now + CODE_TTL_MS],
          );
          yield* jobs.ensure("sweep", now + DAY_MS);
          return { stored: true as const };
        }),
      ), meta);
  }

  /** Turns a code into a grant and its first refresh token. */
  redeem(input: typeof Redemption.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("grants.redeem", Redemption, input, ({ code, clientId, redirectUri, challenge, next }) =>
      this.#held((tx) =>
        tx.gen(function* () {
          const [row] = yield* tx.query<{
            client_id: string;
            redirect_uri: string;
            challenge: string;
            scopes: string;
            expires_at: number;
            grant_id: string | null;
          }>("SELECT client_id, redirect_uri, challenge, scopes, expires_at, grant_id FROM codes WHERE hash = ?", [code]);
          if (row === undefined) return REFUSED;
          if (row.grant_id !== null) return yield* endGrant(tx, row.grant_id);
          const sameRedirect = redirectUri === null || redirectUri === row.redirect_uri;
          if (row.client_id !== clientId || !sameRedirect || row.challenge !== challenge) return REFUSED;
          if (row.expires_at <= now) return REFUSED;
          const grantId = crypto.randomUUID();
          yield* tx.exec("UPDATE codes SET grant_id = ? WHERE hash = ?", [grantId, code]);
          yield* tx.exec("INSERT INTO grants (id, client_id, scopes, created_at) VALUES (?, ?, ?, ?)", [
            grantId,
            clientId,
            row.scopes,
            now,
          ]);
          yield* keepRefresh(tx, next, grantId, now);
          return { outcome: "granted", scopes: readScopes(row.scopes) } satisfies Outcome;
        }),
      ), meta);
  }

  /** Spends a refresh token for the next one. */
  rotate(input: typeof Rotation.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("grants.rotate", Rotation, input, ({ presented, clientId, next }) =>
      this.#held((tx) =>
        tx.gen(function* () {
          const [row] = yield* tx.query<{
            grant_id: string;
            expires_at: number;
            spent: number;
            client_id: string;
            scopes: string;
          }>(
            `SELECT t.grant_id, t.expires_at, t.spent, g.client_id, g.scopes
             FROM refresh_tokens t JOIN grants g ON g.id = t.grant_id WHERE t.hash = ?`,
            [presented],
          );
          if (row === undefined) return REFUSED;
          if (row.spent === 1) return yield* endGrant(tx, row.grant_id);
          if (row.client_id !== clientId || row.expires_at <= now) return REFUSED;
          yield* tx.exec("UPDATE refresh_tokens SET spent = 1 WHERE hash = ?", [presented]);
          yield* keepRefresh(tx, next, row.grant_id, now);
          return { outcome: "granted", scopes: readScopes(row.scopes) } satisfies Outcome;
        }),
      ), meta);
  }

  /** What can still be refreshed or redeemed: one row for each app and set of scopes, with its oldest grant's date, oldest first. */
  listGrants(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("grants.listGrants", Nothing, input, () =>
      Effect.map(
        this.isInitialized()
          ? this.db.query<{ client_id: string; scopes: string; created_at: number }>(
              `WITH live AS (
                 SELECT client_id, scopes, created_at FROM grants g WHERE EXISTS
                   (SELECT 1 FROM refresh_tokens t WHERE t.grant_id = g.id AND t.spent = 0 AND t.expires_at > ?)
                 UNION ALL
                 SELECT client_id, scopes, expires_at - ? AS created_at FROM codes WHERE grant_id IS NULL AND expires_at > ?
               )
               SELECT client_id, scopes, MIN(created_at) AS created_at FROM live
               WHERE client_id IN (SELECT client_id FROM live GROUP BY client_id ORDER BY MIN(created_at) LIMIT ?)
               GROUP BY client_id, scopes ORDER BY created_at`,
              [now, CODE_TTL_MS, now, APPS_LISTED],
            )
          : Effect.succeed([]),
        (rows) => ({
          grants: rows.map((row) => ({
            clientId: ClientId.make(row.client_id),
            scopes: readScopes(row.scopes),
            createdAt: row.created_at,
          })),
        }),
      ), meta);
  }

  /** Ends all that this passenger let one app do. */
  forget(input: typeof ByClient.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("grants.forget", ByClient, input, ({ clientId }) =>
      Effect.as(
        this.isInitialized()
          ? this.db.transactSync((tx) =>
              tx.gen(function* () {
                yield* tx.exec("DELETE FROM refresh_tokens WHERE grant_id IN (SELECT id FROM grants WHERE client_id = ?)", [clientId]);
                yield* tx.exec("DELETE FROM grants WHERE client_id = ?", [clientId]);
                yield* tx.exec("DELETE FROM codes WHERE client_id = ?", [clientId]);
              }),
            )
          : Effect.void,
        { forgotten: true as const },
      ), meta);
  }

  /** Ends every grant of a passenger whose account is gone, and takes no more. */
  close(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("grants.close", Nothing, input, () =>
      this.db.transactSync((tx) =>
        tx.gen(function* () {
          yield* tx.exec("INSERT OR IGNORE INTO closed (id, at) VALUES (1, ?)", [now]);
          yield* tx.exec("DELETE FROM refresh_tokens");
          yield* tx.exec("DELETE FROM grants");
          yield* tx.exec("DELETE FROM codes");
          return { closed: true as const };
        }),
      ), meta);
  }

  // ── client ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Remembers a server app's assertion for as long as it could pass. `first` is false for one that was seen. */
  spendAssertion(input: typeof Assertion.Encoded, meta?: HeraRpcInvokeMeta) {
    const { jobs } = this;
    const now = this.now();
    return answer("grants.spendAssertion", Assertion, input, ({ jti }) =>
      this.db.transactSync((tx) =>
        tx.gen(function* () {
          yield* tx.exec("DELETE FROM assertions WHERE expires_at <= ?", [now]);
          const kept = yield* tx.query("INSERT OR IGNORE INTO assertions (jti, expires_at) VALUES (?, ?) RETURNING jti", [
            jti,
            now + REPLAY_WINDOW_MS,
          ]);
          yield* jobs.ensure("sweep", now + DAY_MS);
          return { first: kept.length === 1 };
        }),
      ), meta);
  }

  // ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  #held<E>(decide: (tx: Tx) => SyncEffect<Outcome, E>) {
    return this.isInitialized() ? this.db.transactSync(decide) : Effect.succeed(REFUSED);
  }
}

export type PassengerGrantMethods = Pick<OAuthGrantsDO, "storeCode" | "redeem" | "rotate" | "listGrants" | "forget" | "close">;
export type AssertionMethods = Pick<OAuthGrantsDO, "spendAssertion">;
