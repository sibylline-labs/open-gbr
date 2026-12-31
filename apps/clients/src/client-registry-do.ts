/**
 * The registry: one object for each app, origin, builder and GitHub account. `namer.ts` says which methods are for which.
 *
 * Invariants:
 *  - An app's own object is the only word on whether it works. An origin's list of apps is a hint, and is checked here.
 *  - A contact code is spent in the transaction that makes its app active, and belongs to the address it was sent to.
 *  - A retired app holds its status and nothing else, and no app is ever registered under its id again.
 *  - A closed builder registers nothing more. A GitHub account belongs to one builder until that builder lets go.
 *  - A passenger who lets an app act for them is written down by the app before the grant exists. Retiring the app owes the
 *    end of all those grants.
 *  - A call is counted in the transaction that finds the app active, and a day's count never passes its quota.
 *  - The contact is emailed from a job, so no call waits for an email or fails with one.
 *  - What other objects have to be told is owed as a job, from the same transaction as the change.
 */
import type { HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { constantTimeEqual } from "@sibylline-labs/hera/core";
import {
  type HeraJobNames,
  type HeraJobScheduler,
  type HeraKeyedSyncTx,
  KeyedDurableObject,
} from "@sibylline-labs/hera/durable-object";
import { HeraError } from "@sibylline-labs/hera/errors";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Effect, Schema } from "effect";
import { UserId } from "../../accounts/src/contract.ts";
import { codeRoute } from "../../accounts/src/mail.ts";
import { drawCode, hashCode, usablePepper } from "../../accounts/src/secrets.ts";
import {
  APPS_PER_BUILDER,
  AppDetails,
  type BuilderApp,
  ClientId,
  ClientsCodes,
  type ClientStanding,
  type ClientStatus,
  Nothing,
  type QuotaBucket,
  QuotaKind,
  QUOTAS,
} from "./contract.ts";
import { type ClientsEnv, SERVICE } from "./env.ts";
import { APPS } from "./lifecycle.ts";
import { log, misconfigured } from "./log.ts";
import { type NoticeKind, sendNotice } from "./mail.ts";
import { githubAccount, grantsOf, registeredClient, registeredOrigin, registryKey } from "./namer.ts";
import { answer } from "./rpc.ts";
import { REGISTRY_MIGRATIONS } from "./schema.ts";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const CODE_TTL_MS = 5 * MINUTE;
const GUESSES_PER_CODE = 5;
/** Counted by builder, so that registering an app again earns no more. */
const CODES_PER_HOUR = 10;
const GITHUB_STATE_TTL_MS = 10 * MINUTE;
/** How old GitHub's word on an account may be before it is asked again. */
const GITHUB_RECHECK_MS = HOUR;
/** A link that GitHub has not confirmed for this long counts as none. */
const GITHUB_TRUST_MS = 30 * DAY;
/** A place on a builder's list whose app has not appeared by now is one whose registration died. */
const PLACE_KEPT_MS = MINUTE;
/** The apps an origin offers to be asked about. All but a moment's leavings are active, so the first one settles it. */
const APPS_PER_ORIGIN_READ = 10;
/** The passengers whose grants one run of the job ends. */
const HOLDERS_PER_RUN = 50;
/** The share of a day's quota at which the contact is warned. */
const WARN_AT = 0.8;
/** How long after one warning the next may go. An email that has not got through by then is given up. */
const NOTICE_MS = DAY;
const NOTICE_AGAIN_MS = HOUR;

const ByOwner = HeraSchema.closedStruct({ owner: UserId });
const ByPassenger = HeraSchema.closedStruct({ passenger: UserId });
const ByClient = HeraSchema.closedStruct({ clientId: ClientId });
const ById = HeraSchema.closedStruct({ id: Schema.String });
const Details = HeraSchema.closedStruct({ owner: UserId, details: AppDetails });
const Guess = HeraSchema.closedStruct({ owner: UserId, code: Schema.String });
const Retire = HeraSchema.closedStruct({
  owner: UserId,
  /** Retires an id that holds no app yet, so that one on its way in is refused. */
  evenUnknown: Schema.Boolean,
});
const Admission = HeraSchema.closedStruct({ needsGithub: Schema.Boolean });
const AddApp = HeraSchema.closedStruct({ needsGithub: Schema.Boolean, clientId: ClientId });
const OpenState = HeraSchema.closedStruct({ stateHash: Schema.String, verifier: Schema.String });
const SpendState = HeraSchema.closedStruct({ stateHash: Schema.String });
const Spend = HeraSchema.closedStruct({ kind: QuotaKind });
const Profile = HeraSchema.closedStruct({ id: Schema.Int, login: Schema.String, createdAt: Schema.String });

type Tx = HeraKeyedSyncTx<string>;
interface AppRow {
  readonly status: typeof ClientStatus.Type;
  readonly owner_user_id: string | null;
  readonly details_json: string | null;
  readonly created_at: number | null;
}
interface CodeRow {
  readonly code_hash: string;
  readonly guesses: number;
  readonly expires_at: number;
}
interface GithubRow {
  readonly github_id: number;
  readonly login: string;
  readonly created_at: string;
  readonly checked_at: number;
}
/** An app that is not retired. The table's own check keeps the two apart. */
interface LiveApp {
  readonly status: BuilderApp["status"];
  readonly owner: string;
  readonly details: AppDetails;
  readonly createdAt: number;
}

const readDetails = HeraSchema.decodeSync(Schema.fromJsonString(AppDetails));
const writeDetails = HeraSchema.encodeSync(Schema.fromJsonString(AppDetails));

const appIn = (tx: Tx) =>
  tx.gen(function* () {
    const [row] = yield* tx.query<AppRow & Record<string, SqlStorageValue>>(
      "SELECT status, owner_user_id, details_json, created_at FROM app WHERE id = 1",
    );
    if (row === undefined) return null;
    if (row.status === "deleted_retired" || row.owner_user_id === null || row.details_json === null) return "retired";
    return {
      status: row.status,
      owner: row.owner_user_id,
      details: readDetails(row.details_json),
      createdAt: row.created_at ?? 0,
    } satisfies LiveApp;
  });

/** The app, or a refusal that does not say whether it is someone else's. */
const ownApp = (tx: Tx, owner: UserId) =>
  tx.gen(function* () {
    const app = yield* appIn(tx);
    if (app === null || app === "retired" || app.owner !== owner) return yield* ClientsCodes.make("app_not_found");
    return app;
  });

/** Erases an app that is not retired, and keeps its id for good. */
const erase = (tx: Tx, jobs: ClientRegistryDO["jobs"], now: number) =>
  tx.gen(function* () {
    yield* tx.exec("DELETE FROM contact_code");
    yield* tx.exec("DELETE FROM quota");
    yield* tx.exec("DELETE FROM notices");
    yield* APPS.transition(tx, 1, {
      from: ["pending_contact", "active", "suspended"],
      to: "deleted_retired",
      set: { owner_user_id: null, details_json: null, contact_verified_at: null, created_at: null },
    });
    yield* jobs.schedule("settle", now);
    yield* jobs.schedule("revoke", now);
  });

/** Owes the contact an email of this kind, in place of the last. */
const owe = (tx: Tx, jobs: ClientRegistryDO["jobs"], now: number, kind: NoticeKind) =>
  tx.gen(function* () {
    yield* tx.exec("INSERT OR REPLACE INTO notices (kind, owed_at, sent) VALUES (?, ?, 0)", [kind, now]);
    yield* jobs.schedule("notify", now);
  });

const githubIn = (tx: Tx, now: number) =>
  tx.gen(function* () {
    const [row] = yield* tx.query<GithubRow & Record<string, SqlStorageValue>>(
      "SELECT github_id, login, created_at, checked_at FROM github_link WHERE id = 1",
    );
    return row === undefined || row.checked_at <= now - GITHUB_TRUST_MS
      ? null
      : { id: row.github_id, login: row.login, createdAt: row.created_at, due: row.checked_at <= now - GITHUB_RECHECK_MS };
  });

/** Refuses a builder whose account is closed, or who has no GitHub account where one is needed. */
const admitted = (tx: Tx, now: number, needsGithub: boolean) =>
  tx.gen(function* () {
    if ((yield* tx.query("SELECT 1 FROM builder")).length > 0) return yield* ClientsCodes.make("builder_closed");
    if (needsGithub && (yield* githubIn(tx, now)) === null) return yield* ClientsCodes.make("github_required");
    return { admitted: true as const };
  });

const Base = KeyedDurableObject.configure<ClientsEnv>({
  service: SERVICE,
  key: registryKey,
  migrations: REGISTRY_MIGRATIONS,
});

export class ClientRegistryDO extends Base {
  static readonly jobs = {
    settle: (_now: number, self: ClientRegistryDO): Effect.Effect<null, unknown> => Effect.as(self.#settle(), null),
    revoke: (now: number, self: ClientRegistryDO): Effect.Effect<number | null, unknown> => self.#revoke(now),
    notify: (now: number, self: ClientRegistryDO): Effect.Effect<number | null, unknown> => self.#notify(now),
  };
  declare readonly jobs: HeraJobScheduler<HeraJobNames<typeof ClientRegistryDO>>;

  // ── client ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** The app this object is named for, retired ones included, or null. Asking stores nothing. */
  standing(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.standing", Nothing, input, () => this.#standing(), meta);
  }

  /** What signing in to this app is checked against, or null when it is unknown or retired. For this Worker only. */
  credentials(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.credentials", Nothing, input, () =>
      this.isInitialized()
        ? Effect.map(this.db.transactSync(appIn), (app) =>
            app === null || app === "retired" ? null : { status: app.status, details: app.details },
          )
        : Effect.succeed(null), meta);
  }

  /** Writes down a passenger who is about to let this app act for them. Only an active app may be let. */
  addHolder(input: typeof ByPassenger.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.addHolder", ByPassenger, input, ({ passenger }) =>
      this.#initialized(
        this.db.transactSync((tx) =>
          tx.gen(function* () {
            const app = yield* appIn(tx);
            if (app === null || app === "retired" || app.status !== "active") return yield* ClientsCodes.make("app_not_active");
            yield* tx.exec("INSERT OR IGNORE INTO grant_holders (user_id) VALUES (?)", [passenger]);
            return { added: true as const };
          }),
        ),
      ), meta);
  }

  register(input: typeof Details.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("registry.register", Details, input, ({ owner, details }) =>
      this.db.transactSync((tx) =>
        tx.gen(function* () {
          if ((yield* appIn(tx)) !== null) return yield* ClientsCodes.make("client_id_taken");
          yield* APPS.insert(tx, {
            id: 1,
            status: "pending_contact",
            owner_user_id: owner,
            details_json: writeDetails(details),
            created_at: now,
          });
          return { registered: true as const };
        }),
      ).pipe(Effect.tap(() => this.#told("client.registered@1"))), meta);
  }

  /** The app, for its own builder, or null when it is not theirs or is no more. */
  read(input: typeof ByOwner.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.read", ByOwner, input, ({ owner }) =>
      this.isInitialized()
        ? this.db.transactSync((tx) =>
            tx.gen(function* () {
              const app = yield* appIn(tx);
              return app === null || app === "retired" || app.owner !== owner ? null : app;
            }),
          ).pipe(Effect.map((app) => (app === null ? null : this.#shown(app))))
        : Effect.succeed(null), meta);
  }

  /** Replaces the details. A new contact address takes an active app back to `pending_contact`, and ends its code. */
  update(input: typeof Details.Encoded, meta?: HeraRpcInvokeMeta) {
    const { jobs } = this;
    const now = this.now();
    return answer("registry.update", Details, input, ({ owner, details }) =>
      this.#initialized(
        this.db.transactSync((tx) =>
          tx.gen(function* () {
            const app = yield* ownApp(tx, owner);
            if (app.status === "suspended") return yield* ClientsCodes.make("client_suspended");
            if (app.details.mode !== details.mode) return yield* ClientsCodes.make("mode_fixed");
            const moved = app.details.contactEmail !== details.contactEmail;
            yield* tx.exec("UPDATE app SET details_json = ? WHERE id = 1", [writeDetails(details)]);
            if (moved) {
              yield* tx.exec("DELETE FROM contact_code");
              yield* APPS.transition(tx, 1, {
                from: ["active"],
                to: "pending_contact",
                set: { contact_verified_at: null },
              });
            }
            yield* jobs.schedule("settle", now);
            return { ...app, details, status: moved ? "pending_contact" : app.status } satisfies LiveApp;
          }),
        ),
      ).pipe(Effect.map((app) => this.#shown(app))), meta);
  }

  /** Makes a code for the app's contact address. The last one stops working. */
  issueCode(input: typeof ByOwner.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.issueCode", ByOwner, input, ({ owner }) =>
      Effect.gen({ self: this }, function* () {
        const pepper = yield* this.#pepper();
        const issued = { id: crypto.randomUUID(), code: drawCode() };
        const codeHash = yield* Effect.promise(() => hashCode(pepper, this.key, issued.code));
        const expiresAt = this.now() + CODE_TTL_MS;
        const to = yield* this.#initialized(
          this.db.transactSync((tx) =>
            tx.gen(function* () {
              const { status, details } = yield* ownApp(tx, owner);
              if (status !== "pending_contact") return yield* ClientsCodes.make("contact_confirmed");
              yield* tx.exec(
                "INSERT OR REPLACE INTO contact_code (id, issue_id, code_hash, guesses, expires_at) VALUES (1, ?, ?, 0, ?)",
                [issued.id, codeHash, expiresAt],
              );
              return details.contactEmail;
            }),
          ),
        );
        return { ...issued, to };
      }), meta);
  }

  /** Forgets a code that was never sent. */
  withdrawCode(input: typeof ById.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.withdrawCode", ById, input, ({ id }) =>
      Effect.as(this.db.exec("DELETE FROM contact_code WHERE issue_id = ?", [id]), { withdrawn: true as const }), meta);
  }

  /** Spends the code and makes the app active, or counts a wrong guess. */
  redeemCode(input: typeof Guess.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.redeemCode", Guess, input, ({ owner, code }) =>
      Effect.gen({ self: this }, function* () {
        const pepper = yield* this.#pepper();
        const codeHash = yield* Effect.promise(() => hashCode(pepper, this.key, code));
        const outcome = yield* this.#initialized(this.#guess(owner, codeHash));
        if (typeof outcome === "object") {
          yield* this.#told("client.activated@1");
          return this.#shown(outcome);
        }
        if (outcome === "locked") yield* log.warn("clients.code_locked");
        return yield* ClientsCodes.make("contact_refused");
      }), meta);
  }

  /** Erases the app and keeps its id for good. */
  retire(input: typeof Retire.Encoded, meta?: HeraRpcInvokeMeta) {
    const { jobs } = this;
    const now = this.now();
    return answer("registry.retire", Retire, input, ({ owner, evenUnknown }) => {
      const write = this.db.transactSync((tx) =>
        tx.gen(function* () {
          const held = yield* appIn(tx);
          if (evenUnknown && held === null) yield* APPS.insert(tx, { id: 1, status: "deleted_retired" });
          if (evenUnknown && (held === null || held === "retired")) return false;
          yield* ownApp(tx, owner);
          yield* erase(tx, jobs, now);
          return true;
        }),
      ).pipe(
        Effect.tap((ended) => (ended ? this.#told("client.retired@1") : Effect.void)),
        Effect.as({ retired: true as const }),
      );
      return evenUnknown ? write : this.#initialized(write);
    }, meta);
  }

  /** Erases the app for an operator, and answers whose it was, or null when it was retired before. */
  purge(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    const { jobs } = this;
    const now = this.now();
    return answer("registry.purge", Nothing, input, () =>
      Effect.gen({ self: this }, function* () {
        if (!this.isInitialized()) return yield* ClientsCodes.make("invalid_client");
        const owner = yield* this.db.transactSync((tx) =>
          tx.gen(function* () {
            const app = yield* appIn(tx);
            if (app === null) return yield* ClientsCodes.make("invalid_client");
            if (app === "retired") return null;
            yield* erase(tx, jobs, now);
            return UserId.make(app.owner);
          }),
        );
        if (owner !== null) yield* this.#told("client.retired@1");
        return { owner, standing: this.#standingOf("retired") };
      }), meta);
  }

  /** Counts one call against the app's day, or refuses it. */
  spend(input: typeof Spend.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.spend", Spend, input, ({ kind }) =>
      Effect.gen({ self: this }, function* () {
        if (!this.isInitialized()) return yield* ClientsCodes.make("invalid_client");
        const now = this.now();
        const most = QUOTAS[kind];
        const { used, warned } = yield* this.#count(kind, now);
        if (warned) yield* this.#told("client.quota_warned@1", { quota: kind });
        if (used === most) yield* this.#told("client.quota_exhausted@1", { quota: kind });
        if (used > most) {
          return yield* HeraError.rateLimited("This app has used all of its day", {
            retryAfter: Math.ceil((DAY - (now % DAY)) / 1000),
          });
        }
        const bucket: QuotaBucket = used === most ? "exhausted" : used >= most * WARN_AT ? "warning" : "ok";
        return { bucket };
      }), meta);
  }

  /** Stops an active app. Repeating it changes nothing. */
  suspend(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.suspend", Nothing, input, () => this.#operate("suspended"), meta);
  }

  /** Lets a suspended app work again. Repeating it changes nothing. */
  reinstate(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.reinstate", Nothing, input, () => this.#operate("active"), meta);
  }

  // ── origin ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Some of the apps that may be active at this origin. */
  listed(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.listed", Nothing, input, () =>
      this.isInitialized()
        ? Effect.map(
            this.db.query<{ client_id: string }>("SELECT client_id FROM origin_apps LIMIT ?", [APPS_PER_ORIGIN_READ]),
            (rows) => rows.map(({ client_id }) => ClientId.make(client_id)),
          )
        : Effect.succeed([]), meta);
  }

  list(input: typeof ByClient.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.list", ByClient, input, ({ clientId }) =>
      Effect.as(this.db.exec("INSERT OR IGNORE INTO origin_apps (client_id) VALUES (?)", [clientId]), { listed: true as const }), meta);
  }

  unlist(input: typeof ByClient.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.unlist", ByClient, input, ({ clientId }) =>
      Effect.as(this.db.exec("DELETE FROM origin_apps WHERE client_id = ?", [clientId]), { listed: false as const }), meta);
  }

  // ── builder ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** What the builder has. Asking stores nothing. */
  builder(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("registry.builder", Nothing, input, () =>
      this.isInitialized()
        ? this.db.transactSync((tx) =>
            tx.gen(function* () {
              const apps = yield* tx.query<{ client_id: string; added_at: number }>(
                "SELECT client_id, added_at FROM builder_apps ORDER BY added_at, client_id",
              );
              return {
                github: yield* githubIn(tx, now),
                apps: apps.map(({ client_id, added_at }) => ({ clientId: ClientId.make(client_id), stale: added_at <= now - PLACE_KEPT_MS })),
              };
            }),
          )
        : Effect.succeed({ github: null, apps: [] }), meta);
  }

  /** Whether the builder may change an app. */
  admit(input: typeof Admission.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("registry.admit", Admission, input, ({ needsGithub }) =>
      this.db.transactSync((tx) => admitted(tx, now, needsGithub)), meta);
  }

  /** Takes a place for an app that is about to be registered. */
  addApp(input: typeof AddApp.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("registry.addApp", AddApp, input, ({ clientId, needsGithub }) =>
      this.db.transactSync((tx) =>
        tx.gen(function* () {
          yield* admitted(tx, now, needsGithub);
          const held = yield* tx.query("SELECT 1 FROM builder_apps");
          if (held.length >= APPS_PER_BUILDER) return yield* ClientsCodes.make("too_many_apps");
          yield* tx.exec("INSERT INTO builder_apps (client_id, added_at) VALUES (?, ?)", [clientId, now]);
          return { added: true as const };
        }),
      ), meta);
  }

  dropApp(input: typeof ByClient.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.dropApp", ByClient, input, ({ clientId }) =>
      Effect.as(this.db.exec("DELETE FROM builder_apps WHERE client_id = ?", [clientId]), { dropped: true as const }), meta);
  }

  /** Counts a code before it is made, or refuses when the hour's are spent. */
  countCode(input: typeof Admission.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("registry.countCode", Admission, input, ({ needsGithub }) =>
      Effect.gen({ self: this }, function* () {
        const id = crypto.randomUUID();
        const waitMs = yield* this.db.transactSync((tx) =>
          tx.gen(function* () {
            yield* admitted(tx, now, needsGithub);
            yield* tx.exec("DELETE FROM code_sends WHERE at <= ?", [now - HOUR]);
            const sent = yield* tx.query<{ at: number }>("SELECT at FROM code_sends ORDER BY at");
            const [oldest] = sent;
            if (oldest !== undefined && sent.length >= CODES_PER_HOUR) return oldest.at + HOUR - now;
            yield* tx.exec("INSERT INTO code_sends (id, at) VALUES (?, ?)", [id, now]);
            return null;
          }),
        );
        if (waitMs === null) return { id };
        yield* log.warn("clients.code_limited");
        return yield* HeraError.rateLimited("Too many codes were sent for this account's apps", {
          retryAfter: Math.max(1, Math.ceil(waitMs / 1000)),
        });
      }), meta);
  }

  /** Takes back the count of a code that was not sent. */
  uncountCode(input: typeof ById.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.uncountCode", ById, input, ({ id }) =>
      Effect.as(this.db.exec("DELETE FROM code_sends WHERE id = ?", [id]), { uncounted: true as const }), meta);
  }

  /** Starts a trip to GitHub. The last one that was started stops working. */
  openState(input: typeof OpenState.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("registry.openState", OpenState, input, ({ stateHash, verifier }) =>
      this.db.transactSync((tx) =>
        tx.gen(function* () {
          yield* admitted(tx, now, false);
          yield* tx.exec(
            "INSERT OR REPLACE INTO github_state (id, state_hash, verifier, expires_at) VALUES (1, ?, ?, ?)",
            [stateHash, verifier, now + GITHUB_STATE_TTL_MS],
          );
          return { opened: true as const };
        }),
      ), meta);
  }

  /** Answers the verifier once, for the state that was started. Any other state changes nothing. */
  spendState(input: typeof SpendState.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("registry.spendState", SpendState, input, ({ stateHash }) =>
      this.isInitialized()
        ? this.db.transactSync((tx) =>
            tx.gen(function* () {
              const [held] = yield* tx.query<{ state_hash: string; verifier: string; expires_at: number }>(
                "SELECT state_hash, verifier, expires_at FROM github_state WHERE id = 1",
              );
              if (held === undefined || !constantTimeEqual(held.state_hash, stateHash)) return { verifier: null };
              yield* tx.exec("DELETE FROM github_state");
              return { verifier: held.expires_at > now ? held.verifier : null };
            }),
          )
        : Effect.succeed({ verifier: null }), meta);
  }

  /** Keeps the account that GitHub confirmed, and owes the release of the one it replaces. */
  linkGithub(input: typeof Profile.Encoded, meta?: HeraRpcInvokeMeta) {
    const { jobs } = this;
    const now = this.now();
    return answer("registry.linkGithub", Profile, input, ({ id, login, createdAt }) =>
      this.db.transactSync((tx) =>
        tx.gen(function* () {
          yield* admitted(tx, now, false);
          yield* tx.exec("INSERT OR IGNORE INTO github_releases SELECT github_id FROM github_link WHERE github_id <> ?", [id]);
          yield* tx.exec("DELETE FROM github_releases WHERE github_id = ?", [id]);
          yield* tx.exec(
            "INSERT OR REPLACE INTO github_link (id, github_id, login, created_at, checked_at) VALUES (1, ?, ?, ?, ?)",
            [id, login, createdAt, now],
          );
          yield* jobs.schedule("settle", now);
          return { linked: true as const };
        }),
      ), meta);
  }

  unlinkGithub(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.unlinkGithub", Nothing, input, () =>
      Effect.as(this.isInitialized() ? this.db.transactSync((tx) => this.#unlink(tx)) : Effect.void, {
        unlinked: true as const,
      }), meta);
  }

  /** From here the builder registers nothing. The job retires what they had. */
  close(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("registry.close", Nothing, input, () =>
      this.db.transactSync((tx) => {
        const unlink = this.#unlink(tx);
        return tx.gen(function* () {
          yield* tx.exec("INSERT OR IGNORE INTO builder (id, closed_at) VALUES (1, ?)", [now]);
          yield* tx.exec("DELETE FROM github_state");
          yield* unlink;
          return { closing: true as const };
        });
      }), meta);
  }

  // ── github ──────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Gives the GitHub account to a builder if nobody has it, and answers who does. */
  claim(input: typeof ByOwner.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.claim", ByOwner, input, ({ owner }) =>
      this.db.transactSync((tx) =>
        tx.gen(function* () {
          yield* tx.exec("INSERT OR IGNORE INTO github_owner (id, user_id) VALUES (1, ?)", [owner]);
          const [held] = yield* tx.query<{ user_id: string }>("SELECT user_id FROM github_owner WHERE id = 1");
          return { owner: UserId.make(held?.user_id ?? owner) };
        }),
      ), meta);
  }

  /** Lets go of the GitHub account if this builder still has it. */
  release(input: typeof ByOwner.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.release", ByOwner, input, ({ owner }) =>
      Effect.as(this.db.exec("DELETE FROM github_owner WHERE user_id = ?", [owner]), { released: true as const }), meta);
  }

  // ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** `use`, or the answer for an app nobody registered. An object that was only asked about stores nothing. */
  #initialized<A, E>(use: Effect.Effect<A, E>): Effect.Effect<A, E | HeraError> {
    return Effect.suspend((): Effect.Effect<A, E | HeraError> => (this.isInitialized() ? use : Effect.fail(ClientsCodes.make("app_not_found"))));
  }

  #pepper() {
    const pepper = usablePepper(this.env.OTP_PEPPER);
    return pepper === null ? misconfigured("OTP_PEPPER") : Effect.succeed(pepper);
  }

  /** This object's name without its kind. */
  #name() {
    return this.key.slice(this.key.indexOf(":") + 1);
  }

  #shown({ status, details, createdAt }: LiveApp): BuilderApp {
    return { clientId: ClientId.make(this.#name()), status, createdAt: new Date(createdAt).toISOString(), details };
  }

  #standing() {
    return this.isInitialized()
      ? Effect.map(this.db.transactSync(appIn), (app) => (app === null ? null : this.#standingOf(app)))
      : Effect.succeed(null);
  }

  #standingOf(app: LiveApp | "retired"): ClientStanding {
    const clientId = ClientId.make(this.#name());
    // What a retired app was is gone. `bff` is the kind with no origin to answer to.
    if (app === "retired") return { clientId, mode: "bff", status: "deleted_retired", origins: [] };
    const { status, details } = app;
    return { clientId, mode: details.mode, status, origins: details.mode === "spa" ? details.origins : [] };
  }

  #told(event: Extract<Parameters<typeof log.info>[0], `client.${string}`>, fields: { readonly quota?: QuotaKind } = {}) {
    return log.info(event, { client_id: this.#name(), ...fields });
  }

  /** The day's count with this call in it. A call over the quota is not written down, so the count comes back one over. */
  #count(kind: QuotaKind, now: number) {
    const { jobs } = this;
    const [day, most] = [Math.floor(now / DAY), QUOTAS[kind]];
    return this.db.transactSync((tx) =>
      tx.gen(function* () {
        const app = yield* appIn(tx);
        if (app === null || app === "retired") return yield* ClientsCodes.make("invalid_client");
        if (app.status !== "active") {
          return yield* ClientsCodes.make(app.status === "suspended" ? "client_suspended" : "contact_unverified");
        }
        const [held] = yield* tx.query<{ day: number; used: number }>("SELECT day, used FROM quota WHERE kind = ?", [kind]);
        const used = (held?.day === day ? held.used : 0) + 1;
        if (used > most) return { used, warned: false };
        yield* tx.exec("INSERT OR REPLACE INTO quota (kind, day, used) VALUES (?, ?, ?)", [kind, day, used]);
        if (used < most * WARN_AT) return { used, warned: false };
        const recent = yield* tx.query("SELECT 1 FROM notices WHERE kind = 'quota' AND owed_at > ?", [now - NOTICE_MS]);
        if (recent.length > 0) return { used, warned: false };
        yield* owe(tx, jobs, now, "quota");
        return { used, warned: true };
      }),
    );
  }

  /** Sends the emails that are owed. One that fails is tried again each hour. A suspension that has ended is not told. */
  #notify(now: number): Effect.Effect<number | null, unknown> {
    return Effect.gen({ self: this }, function* () {
      const app = yield* this.db.transactSync(appIn);
      if (app === null || app === "retired") return null;
      const route = codeRoute(this.env, this.env.EMAIL);
      const owed = yield* this.db.query<{ kind: NoticeKind; owed_at: number }>("SELECT kind, owed_at FROM notices WHERE sent = 0");
      let again: number | null = null;
      for (const { kind, owed_at } of owed) {
        const due = owed_at > now - NOTICE_MS && (kind !== "suspended" || app.status === "suspended");
        if (due && route?.via === "mail") {
          const { name, contactEmail: to } = app.details;
          const failure = yield* sendNotice(route.mailer, route.from, { to, kind, name, clientId: this.#name() }).pipe(
            Effect.as(null),
            Effect.catch((error_name: string) => Effect.succeed(error_name)),
          );
          if (failure !== null) {
            yield* log.error("clients.notice_failed", { client_id: this.#name(), error_name: failure });
            again = now + NOTICE_AGAIN_MS;
            continue;
          }
        }
        yield* this.db.exec("UPDATE notices SET sent = 1 WHERE kind = ? AND owed_at = ?", [kind, owed_at]);
      }
      return again;
    });
  }

  /** Commits the guess whatever it was: a failure inside the transaction would roll the counter back. */
  #guess(owner: UserId, codeHash: string) {
    const { jobs } = this;
    const now = this.now();
    return this.db.transactSync((tx) =>
      tx.gen(function* () {
        const app = yield* ownApp(tx, owner);
        const [held] = yield* tx.query<CodeRow & Record<string, SqlStorageValue>>(
          "SELECT code_hash, guesses, expires_at FROM contact_code WHERE id = 1",
        );
        if (held === undefined || held.expires_at <= now) return "refused" as const;
        if (constantTimeEqual(codeHash, held.code_hash)) {
          yield* tx.exec("DELETE FROM contact_code");
          const { matched } = yield* APPS.transition(tx, 1, {
            from: ["pending_contact"],
            to: "active",
            set: { contact_verified_at: now },
          });
          if (!matched) return "refused" as const;
          yield* jobs.schedule("settle", now);
          return { ...app, status: "active" } satisfies LiveApp;
        }
        if (held.guesses + 1 >= GUESSES_PER_CODE) {
          yield* tx.exec("DELETE FROM contact_code");
          return "locked" as const;
        }
        yield* tx.exec("UPDATE contact_code SET guesses = guesses + 1 WHERE id = 1");
        return "refused" as const;
      }),
    );
  }

  #operate(to: "active" | "suspended") {
    const { jobs } = this;
    const now = this.now();
    if (!this.isInitialized()) return Effect.fail(ClientsCodes.make("invalid_client"));
    return this.db
      .transactSync((tx) =>
        tx.gen(function* () {
          const app = yield* appIn(tx);
          if (app === null || app === "retired") return yield* ClientsCodes.make("invalid_client");
          if (app.status === to) return { app, changed: false };
          const { matched } =
            to === "suspended"
              ? yield* APPS.transition(tx, 1, { from: ["active"], to: "suspended" })
              : yield* APPS.transition(tx, 1, { from: ["suspended"], to: "active" });
          if (!matched) return yield* ClientsCodes.make("app_not_active");
          yield* jobs.schedule("settle", now);
          if (to === "suspended") yield* owe(tx, jobs, now, "suspended");
          return { app: { ...app, status: to } satisfies LiveApp, changed: true };
        }),
      )
      .pipe(
        Effect.tap(({ changed }) => (changed ? this.#told(to === "suspended" ? "client.suspended@1" : "client.reinstated@1") : Effect.void)),
        Effect.map(({ app }) => this.#standingOf(app)),
      );
  }

  #unlink(tx: Tx) {
    const { jobs } = this;
    const now = this.now();
    return tx.gen(function* () {
      yield* tx.exec("INSERT OR IGNORE INTO github_releases SELECT github_id FROM github_link");
      yield* tx.exec("DELETE FROM github_link");
      yield* jobs.schedule("settle", now);
    });
  }

  /** Tells other objects what has changed here. Each step can be repeated, and a failed one is run again. */
  #settle(): Effect.Effect<void, unknown> {
    if (this.key.startsWith("client:")) return this.#settleOrigins();
    if (this.key.startsWith("builder:")) return this.#settleBuilder();
    return Effect.void;
  }

  /** An origin is written down here before its object is told, so one that was told is always known. */
  #settleOrigins(): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const clientId = ClientId.make(this.#name());
      const app = yield* this.#standing();
      const wanted = app?.status === "active" ? app.origins : [];
      const told = yield* this.db.query<{ origin: string; told: number }>("SELECT origin, told FROM listed_origins");
      for (const origin of wanted) {
        if (told.some((row) => row.origin === origin && row.told === 1)) continue;
        yield* this.db.exec("INSERT OR IGNORE INTO listed_origins (origin, told) VALUES (?, 0)", [origin]);
        yield* (yield* Effect.promise(() => registeredOrigin(this.env, origin))).list({ clientId });
        yield* this.db.exec("UPDATE listed_origins SET told = 1 WHERE origin = ?", [origin]);
      }
      for (const { origin } of told) {
        if (wanted.includes(origin)) continue;
        yield* (yield* Effect.promise(() => registeredOrigin(this.env, origin))).unlist({ clientId });
        yield* this.db.exec("DELETE FROM listed_origins WHERE origin = ?", [origin]);
      }
    });
  }

  /** Ends the grants of a retired app, some at a time. A passenger is struck off once their grants are gone. */
  #revoke(now: number): Effect.Effect<number | null, unknown> {
    return Effect.gen({ self: this }, function* () {
      const clientId = ClientId.make(this.#name());
      const holders = yield* this.db.query<{ user_id: string }>("SELECT user_id FROM grant_holders LIMIT ?", [HOLDERS_PER_RUN]);
      for (const { user_id } of holders) {
        yield* grantsOf(this.env, UserId.make(user_id)).forget({ clientId });
        yield* this.db.exec("DELETE FROM grant_holders WHERE user_id = ?", [user_id]);
      }
      return holders.length === HOLDERS_PER_RUN ? now : null;
    });
  }

  #settleBuilder(): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const owner = UserId.make(this.#name());
      for (const { github_id: id } of yield* this.db.query<{ github_id: number }>("SELECT github_id FROM github_releases")) {
        yield* githubAccount(this.env, id).release({ owner });
        yield* this.db.exec("DELETE FROM github_releases WHERE github_id = ?", [id]);
      }
      if ((yield* this.db.query("SELECT 1 FROM builder")).length === 0) return;
      // The same account, as a passenger of other people's apps.
      yield* grantsOf(this.env, owner).close({});
      for (const { client_id } of yield* this.db.query<{ client_id: string }>("SELECT client_id FROM builder_apps")) {
        const clientId = ClientId.make(client_id);
        yield* registeredClient(this.env, clientId).retire({ owner, evenUnknown: true });
        yield* this.db.exec("DELETE FROM builder_apps WHERE client_id = ?", [clientId]);
      }
    });
  }
}

export type AppMethods = Pick<
  ClientRegistryDO,
  | "standing"
  | "credentials"
  | "addHolder"
  | "register"
  | "read"
  | "update"
  | "issueCode"
  | "withdrawCode"
  | "redeemCode"
  | "retire"
  | "suspend"
  | "reinstate"
  | "purge"
  | "spend"
>;
export type OriginMethods = Pick<ClientRegistryDO, "listed" | "list" | "unlist">;
export type BuilderMethods = Pick<
  ClientRegistryDO,
  | "builder"
  | "admit"
  | "addApp"
  | "dropApp"
  | "countCode"
  | "uncountCode"
  | "openState"
  | "spendState"
  | "linkGithub"
  | "unlinkGithub"
  | "close"
>;
export type GithubMethods = Pick<ClientRegistryDO, "claim" | "release">;
