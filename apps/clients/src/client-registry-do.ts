/**
 * The registry: one object for each app, origin, builder and GitHub account. `namer.ts` says which methods are for which.
 * An app's and an origin's are Hera's. A builder's and a GitHub account's are this site's own.
 *
 * Invariants:
 *  - A closed builder registers nothing more. A GitHub account belongs to one builder until that builder lets go.
 *  - What other objects have to be told is owed as a job, from the same transaction as the change.
 */
import type { HeraRpcInvokeMeta, HeraRpcResult } from "@sibylline-labs/hera";
import { constantTimeEqual } from "@sibylline-labs/hera/core";
import type { AppOrigin } from "@sibylline-labs/hera/edge";
import type { HeraKeyedSyncTx } from "@sibylline-labs/hera/durable-object";
import { HeraError } from "@sibylline-labs/hera/errors";
import { ClientRegistry } from "@sibylline-labs/hera/oauth";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Effect, Redacted, Schema } from "effect";
import { UserId } from "../../accounts/src/contract.ts";
import { codeRoute } from "../../accounts/src/mail.ts";
import { usablePepper } from "../../accounts/src/secrets.ts";
import { APPS_PER_BUILDER, AppDetails, type BuilderApp, ClientId, ClientsCodes, Nothing, QUOTAS, type QuotaKind } from "./contract.ts";
import { type ClientsEnv, SERVICE } from "./env.ts";
import { log } from "./log.ts";
import { sendNotice } from "./mail.ts";
import { githubAccount, grantsOf, registeredClient, registryKey } from "./namer.ts";
import { answer, objectClient } from "./rpc.ts";
import { REGISTRY_MIGRATIONS } from "./schema.ts";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Counted by builder, so that registering an app again earns no more. */
const CODES_PER_HOUR = 10;
const GITHUB_STATE_TTL_MS = 10 * MINUTE;
/** How old GitHub's word on an account may be before it is asked again. */
const GITHUB_RECHECK_MS = HOUR;
/** A link that GitHub has not confirmed for this long counts as none. */
const GITHUB_TRUST_MS = 30 * DAY;
/** A place on a builder's list whose app has not appeared by now is one whose registration died. */
const PLACE_KEPT_MS = MINUTE;

const ByOwner = HeraSchema.closedStruct({ owner: UserId });
const ByClient = HeraSchema.closedStruct({ clientId: ClientId });
const ById = HeraSchema.closedStruct({ id: Schema.String });
const Admission = HeraSchema.closedStruct({ needsGithub: Schema.Boolean });
const AddApp = HeraSchema.closedStruct({ needsGithub: Schema.Boolean, clientId: ClientId });
const OpenState = HeraSchema.closedStruct({ stateHash: Schema.String, verifier: Schema.String });
const SpendState = HeraSchema.closedStruct({ stateHash: Schema.String });
const Operation = HeraSchema.closedStruct({ to: Schema.Literals(["suspend", "reinstate"]) });
const Profile = HeraSchema.closedStruct({ id: Schema.Int, login: Schema.String, createdAt: Schema.String });

type Tx = HeraKeyedSyncTx<string>;
interface GithubRow {
  readonly github_id: number;
  readonly login: string;
  readonly created_at: string;
  readonly checked_at: number;
}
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

const Base = ClientRegistry.configure<ClientsEnv, typeof AppDetails, QuotaKind>({
  service: SERVICE,
  key: registryKey,
  migrations: REGISTRY_MIGRATIONS,
  details: AppDetails,
  contactOf: ({ contactEmail }) => contactEmail,
  // `contract.ts` also takes an IP address, which Hera's brand does not name: the edge answers no such origin.
  originsOf: (details) => (details.mode === "spa" ? (details.origins as readonly string[] as readonly AppOrigin[]) : []),
  mayReplace: (before, after) => before.mode === after.mode,
  quotas: QUOTAS,
  objects: (env) => ({ registry: env.REGISTRY, grants: env.GRANTS, jurisdiction: "eu" }),
  otpKey: (env) => {
    const pepper = usablePepper(env.OTP_PEPPER);
    return pepper === null ? undefined : Redacted.make(pepper);
  },
  // A contact is emailed where there is a sender. Where there is none, nothing is owed to anybody.
  sendNotice: ({ kind, clientId, details }, env) => {
    const route = codeRoute(env, env.EMAIL);
    if (route?.via !== "mail") return Effect.void;
    return sendNotice(route.mailer, route.from, { to: details.contactEmail, kind, name: details.name, clientId }).pipe(
      Effect.tapError((error_name) => log.error("clients.notice_failed", { client_id: ClientId.make(clientId), error_name })),
    );
  },
});

export class ClientRegistryDO extends Base {
  static override readonly jobs = {
    ...Base.jobs,
    settle: (now: number, self: Parameters<typeof Base.jobs.settle>[1]): Effect.Effect<null, unknown> =>
      self.key.startsWith("builder:") ? (self as ClientRegistryDO).settleBuilder() : Base.jobs.settle(now, self),
    /** The name that a row written before the registry was Hera's holds. */
    revoke: Base.jobs.endGrants,
  };

  // ── operator ────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Suspends or reinstates the app, and answers its mode too, so that nothing is asked after the change. The mode is
   * read first: `mayReplace` never lets it change.
   */
  operate(input: typeof Operation.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.operate", Operation, input, ({ to }) =>
      Effect.gen({ self: this }, function* () {
        const own = objectClient<ClientRegistryDO>(this);
        const app = yield* own.credentials({});
        if (app === null) return yield* ClientsCodes.make("invalid_client");
        const standing = yield* own[to]({});
        return { ...standing, clientId: ClientId.make(this.#name()), mode: app.details.mode };
      }), meta);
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

  /** This object's name without its kind. */
  #name() {
    return this.key.slice(this.key.indexOf(":") + 1);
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

  /** Lets go of the GitHub accounts that are owed, and once the builder has closed, ends what they had. */
  settleBuilder(): Effect.Effect<null, unknown> {
    return Effect.gen({ self: this }, function* () {
      const owner = UserId.make(this.#name());
      for (const { github_id: id } of yield* this.db.query<{ github_id: number }>("SELECT github_id FROM github_releases")) {
        yield* githubAccount(this.env, id).release({ owner });
        yield* this.db.exec("DELETE FROM github_releases WHERE github_id = ?", [id]);
      }
      if ((yield* this.db.query("SELECT 1 FROM builder")).length === 0) return null;
      // The same account, as a passenger of other people's apps.
      yield* grantsOf(this.env, owner).close({});
      for (const { client_id } of yield* this.db.query<{ client_id: string }>("SELECT client_id FROM builder_apps")) {
        const clientId = ClientId.make(client_id);
        yield* registeredClient(this.env, clientId).retire({ owner, evenUnknown: true });
        yield* this.db.exec("DELETE FROM builder_apps WHERE client_id = ?", [clientId]);
      }
      return null;
    });
  }
}

/** A method answering `Output`. Hera types an id as text, and these were read from an object named by one. */
type Answers<K extends keyof ClientRegistryDO, Output> = ClientRegistryDO[K] extends (...args: infer Args) => unknown
  ? (...args: Args) => Promise<HeraRpcResult<Output>>
  : never;

export type AppMethods = Pick<
  ClientRegistryDO,
  | "standing"
  | "credentials"
  | "addHolder"
  | "register"
  | "issueCode"
  | "withdrawCode"
  | "retire"
  | "suspend"
  | "reinstate"
  | "operate"
  | "spend"
> & {
  readonly read: Answers<"read", BuilderApp | null>;
  readonly update: Answers<"update", BuilderApp>;
  readonly redeemCode: Answers<"redeemCode", BuilderApp>;
  readonly purge: Answers<"purge", { readonly owner: UserId | null }>;
};
export type OriginMethods = Pick<ClientRegistryDO, "list" | "unlist"> & { readonly listed: Answers<"listed", readonly ClientId[]> };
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
