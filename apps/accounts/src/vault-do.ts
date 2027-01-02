/**
 * One passenger's vault, named `user:<ulid>`: sessions, sign-in identities, passkeys, consents and saved travel data.
 *
 * Invariants:
 *  - The passenger is the object's own name. No door takes a user id.
 *  - A door checks the credential's hash in the transaction that does the work, and caches nothing, so a session that
 *    ended fails on its next call.
 *  - Two reads take no credential: what an app sees once the passenger has agreed. They need only a live account.
 *  - A vault nobody signed in to answers `unauthenticated` and stores nothing.
 *  - An `erasing` vault has no session and opens none, and its `erase` job is owed until the storage is gone.
 *  - A removed passkey signs nobody in from that transaction on. Letting go of its identity is owed from the same
 *    transaction, as the `release` job under its id. One release per id runs at a time, and no passkey is added again
 *    while its release is owed or still on its way: one that landed later would take the new claim.
 *  - A minute after it is made, a vault that none of its own identities points to erases itself.
 */
import { decodeCredentialPublicKey } from "@simplewebauthn/server/helpers";
import type { HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import {
  type HeraJobScheduler,
  type HeraKeyedSyncTx,
  KeyedDurableObject,
  type SyncEffect,
} from "@sibylline-labs/hera/durable-object";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Effect, Fiber, Schema } from "effect";
import {
  type Account,
  type AccountExport,
  AccountsCodes,
  AssistProfile,
  CommuteInput,
  type ConsentedAccount,
  type ConsentedTicket,
  ConsentChange,
  type ConsentEvent,
  CredentialHash,
  CredentialId,
  DelayRepayPreference,
  PasskeyAssertion,
  PasskeyLabel,
  type PasskeySigner,
  RailcardCode,
  RailcardInput,
  SavedTicket,
  TICKETS_PER_USER,
  type TicketEnded,
  type UserId,
} from "./contract.ts";
import { type AccountsEnv, SERVICE } from "./env.ts";
import { SAVED_TICKETS, VAULTS } from "./lifecycle.ts";
import { errorName, log } from "./log.ts";
import { CONFIRM_AFTER_MS, type IdentityKind, identity, identityName, vaultKey } from "./namer.ts";
import { relyingParty, verifyAssertion } from "./passkeys.ts";
import { answer } from "./rpc.ts";
import * as profile from "./vault-profile.ts";
import { VAULT_MIGRATIONS } from "./vault-schema.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 30 * DAY_MS;
const SESSIONS_PER_USER = 20;
const PASSKEYS_PER_USER = 10;
/** How recent a sign-in must be to add or remove a passkey or delete the account, so an old stolen bearer can do none of them. */
const FRESH_MS = 15 * 60 * 1000;
/** How soon an erasure deletes the storage: long enough for its own answer to leave first. */
const ERASE_AFTER_MS = 1000;
/** How long a caller waits for the identities to be let go. A job lets go of any that did not answer. */
const RELEASE_LIMIT_MS = 5000;
/** When a release or a step of an erasure that failed is run again. */
const RETRY_MS = 30 * 1000;

const Nothing = HeraSchema.closedStruct({});
const ByIdentity = HeraSchema.closedStruct({ identity: Schema.String });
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
const WithPasskeyId = HeraSchema.closedStruct({ hash: CredentialHash, id: CredentialId });
/** The fence is optional: a caller from before it sends the id alone, and a vault from before it refuses the whole input. */
const ByPasskey = HeraSchema.closedStruct({
  id: CredentialId,
  createdAt: Schema.optionalKey(Schema.Number),
  publicKey: Schema.optionalKey(Schema.Uint8Array),
});
const WithPasskeyName = HeraSchema.closedStruct({ hash: CredentialHash, id: CredentialId, label: PasskeyLabel });
const WithConsent = HeraSchema.closedStruct({ hash: CredentialHash, change: ConsentChange });

const Railcards = HeraSchema.closedStruct({ hash: CredentialHash, railcard: RailcardInput });
const WithRailcardCode = HeraSchema.closedStruct({ hash: CredentialHash, code: RailcardCode });
const WithCommute = HeraSchema.closedStruct({ hash: CredentialHash, commute: CommuteInput });
const WithCommuteId = HeraSchema.closedStruct({ hash: CredentialHash, id: Schema.String });
const WithAssist = HeraSchema.closedStruct({ hash: CredentialHash, profile: AssistProfile });
const WithDelayRepay = HeraSchema.closedStruct({ hash: CredentialHash, preference: DelayRepayPreference });

const WithTickets = HeraSchema.closedStruct({ hash: CredentialHash, tickets: Schema.Array(SavedTicket) });

type Tx = HeraKeyedSyncTx<UserId>;
type TicketRow = {
  utn: string;
  barcode233: string;
  origin_crs: string;
  dest_crs: string;
  travel_date: string;
  fare_pence: number;
  meta_json: string;
  status: "live" | "ended";
  ended_how: TicketEnded["how"] | null;
  ended_paid_back_pence: number | null;
  ended_replaced_by: string | null;
};

const endedColumns = (ended: TicketEnded | undefined) => ({
  ended_how: ended?.how ?? null,
  ended_paid_back_pence: ended?.paidBackPence ?? null,
  ended_replaced_by: ended?.replacedBy ?? null,
});

const ticketOf = (row: TicketRow): SavedTicket => ({
  utn: row.utn,
  barcode233: row.barcode233,
  originCrs: row.origin_crs,
  destCrs: row.dest_crs,
  travelDate: row.travel_date,
  farePence: row.fare_pence,
  meta: row.meta_json,
  ...(row.status === "ended" && row.ended_how !== null
    ? {
        ended: {
          how: row.ended_how,
          ...(row.ended_paid_back_pence === null ? {} : { paidBackPence: row.ended_paid_back_pence }),
          ...(row.ended_replaced_by === null ? {} : { replacedBy: row.ended_replaced_by }),
        },
      }
    : {}),
});

/** Whether `text` is a JSON object, which is all the vault asks of what the browser wrote. */
const isJsonObject = (text: string): boolean => {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
};

const base64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};

/** The P-256 public key of a stored COSE key, or null when it is not an ES256 key. */
function signerKey(cose: Uint8Array<ArrayBuffer>): PasskeySigner["publicKey"] | null {
  const key = decodeCredentialPublicKey(cose) as Map<number, unknown>;
  const [x, y] = [key.get(-2), key.get(-3)];
  if (key.get(1) !== 2 || key.get(3) !== -7 || key.get(-1) !== 1) return null;
  if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array)) return null;
  return { kty: "EC", crv: "P-256", x: base64Url(x), y: base64Url(y) };
}

const savedTickets = (tx: Tx) =>
  tx.gen(function* () {
    return (yield* tx.query<TicketRow>("SELECT * FROM saved_tickets ORDER BY travel_date DESC, utn")).map(ticketOf);
  });

type Jobs = HeraJobScheduler<"confirm" | "erase" | "release">;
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

const accountOf = (tx: Tx, userId: UserId) =>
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
  });

/** Stores a session's hash, dropping dead ones and the oldest beyond the cap. Creates the account on the first. */
const openSession = (tx: Tx, jobs: Jobs, hash: string, now: number) =>
  tx.gen(function* () {
    const [held] = yield* tx.query<{ status: string }>("SELECT status FROM vault WHERE id = 1");
    if (held === undefined) {
      yield* VAULTS.insert(tx, { id: 1, status: "active", created_at: now });
      yield* jobs.schedule("confirm", now + CONFIRM_AFTER_MS);
    } else if (held.status !== "active") {
      return yield* AccountsCodes.make("sign_in_refused");
    }
    const expiresAt = now + SESSION_TTL_MS;
    yield* tx.exec("DELETE FROM sessions WHERE expires_at <= ?", [now]);
    yield* tx.exec("INSERT INTO sessions (hash, created_at, expires_at) VALUES (?, ?, ?)", [hash, now, expiresAt]);
    yield* tx.exec(
      "DELETE FROM sessions WHERE hash NOT IN (SELECT hash FROM sessions ORDER BY created_at DESC, rowid DESC LIMIT ?)",
      [SESSIONS_PER_USER],
    );
    return { expiresAt };
  });

/** From here no session opens, and the `erase` job is owed. */
const beginErasure = (tx: Tx, jobs: Jobs, retryAt: number) =>
  tx.gen(function* () {
    yield* VAULTS.transition(tx, 1, { from: ["active"], to: "erasing" });
    yield* tx.exec("DELETE FROM sessions");
    yield* jobs.schedule("erase", retryAt);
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
    confirm: (_now: number, self: PassengerVaultDO): Effect.Effect<null, unknown> => Effect.as(self.#confirm(), null),
    erase: (_now: number, self: PassengerVaultDO): Effect.Effect<null, unknown> => Effect.as(self.#finishErasure(), null),
    release: (_now: number, self: PassengerVaultDO, ids: ReadonlyArray<string>): Effect.Effect<null, unknown> =>
      Effect.as(Effect.forEach(ids, (id) => self.#releaseOwed(id), { concurrency: "unbounded" }), null),
  };
  declare readonly jobs: Jobs;
  /** The releases on their way, by passkey id. The owed job outlives an instance that stops, and runs again. */
  readonly #releasing = new Map<string, Fiber.Fiber<void, unknown>>();
  /** The last time a passkey row was stamped, so a passkey added after another was removed never shares its stamp. */
  #lastPasskeyAt = 0;

  /** Opens a session for a proven address. */
  openWithEmail(input: typeof WithEmail.Encoded, meta?: HeraRpcInvokeMeta) {
    const { jobs } = this;
    const now = this.now();
    return answer("vault.openWithEmail", WithEmail, input, ({ hash, email }) =>
      this.db.transactSync((tx) =>
        tx.gen(function* () {
          const session = yield* openSession(tx, jobs, hash, now);
          yield* tx.exec("INSERT INTO identities (kind, subject) VALUES ('email', ?) ON CONFLICT DO NOTHING", [email]);
          return session;
        }),
      ), meta);
  }

  /** Opens the first session of an account made with a passkey. */
  openWithNewPasskey(input: typeof WithNewPasskey.Encoded, meta?: HeraRpcInvokeMeta) {
    const { jobs } = this;
    const now = this.now();
    return answer("vault.openWithNewPasskey", WithNewPasskey, input, ({ hash, passkey }) =>
      this.db.transactSync((tx) =>
        tx.gen(function* () {
          const session = yield* openSession(tx, jobs, hash, now);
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
        const { jobs } = this;
        const now = this.now();
        return yield* this.db.transactSync((tx) =>
          tx.gen(function* () {
            const moved = yield* tx.query(
              "UPDATE passkeys SET counter = ? WHERE id = ? AND counter = ? RETURNING id",
              [counter, assertion.id, stored.counter],
            );
            if (moved.length === 0) return yield* refused;
            return yield* openSession(tx, jobs, hash, now);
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
    return answer("vault.account", ByHash, input, ({ hash }) => this.#authed(hash, (tx) => accountOf(tx, userId)), meta);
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
    const releaseOwed = (id: string) => this.#releasing.has(id) || this.jobs.nextAt("release", id) !== null;
    const stamped = (newest: number) => (this.#lastPasskeyAt = Math.max(now, newest + 1, this.#lastPasskeyAt + 1));
    return answer("vault.addPasskey", WithNewPasskey, input, ({ hash, passkey }) =>
      this.#authed(hash, (tx) =>
        tx.gen(function* () {
          const held = yield* passkeyIds(tx);
          if (held.includes(passkey.id) || held.length >= PASSKEYS_PER_USER) {
            return yield* AccountsCodes.make("already_linked");
          }
          if (releaseOwed(passkey.id)) return yield* AccountsCodes.make("unavailable");
          const [newest] = yield* tx.query<{ at: number | null }>("SELECT MAX(created_at) AS at FROM passkeys");
          const createdAt = stamped(newest?.at ?? 0);
          yield* insertPasskey(tx, passkey, createdAt);
          return { enrolled: true as const, createdAt };
        }), FRESH_MS), meta);
  }

  /**
   * Takes back a passkey just added, whose id turned out to be another account's. It is not a removal: it asks for no
   * session, so none that has aged or ended can keep the row, and it ends none and owes no release. It deletes only the
   * row `addPasskey` stamped: the one with this `createdAt` and `publicKey`, whichever were sent, so a late rollback never
   * takes a later enrolment of the same id. It leaves a purged or purging vault alone.
   */
  dropPasskey(input: typeof ByPasskey.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.dropPasskey", ByPasskey, input, ({ id, createdAt, publicKey }) =>
      Effect.gen({ self: this }, function* () {
        if (!this.isInitialized() || this.isPurged()) return { dropped: true as const };
        // A fence field that was not sent matches any row: the statement stays one static string.
        yield* this.db.exec(
          "DELETE FROM passkeys WHERE id = ? AND (? IS NULL OR created_at = ?) AND (? IS NULL OR public_key = ?)",
          [id, createdAt ?? null, createdAt ?? null, publicKey ?? null, publicKey ?? null],
        );
        return { dropped: true as const };
      }), meta);
  }

  /**
   * Deletes a passkey and ends every session but this one: a session does not say what opened it, and the lost device may
   * hold one. What is left to sign in with is counted in the same transaction, so two removals cannot leave nothing.
   */
  removePasskey(input: typeof WithPasskeyId.Encoded, meta?: HeraRpcInvokeMeta) {
    const userId = this.key;
    const { jobs } = this;
    const now = this.now();
    return answer("vault.removePasskey", WithPasskeyId, input, ({ hash, id }) =>
      Effect.gen({ self: this }, function* () {
        const rp = yield* relyingParty(this.env);
        const account = yield* this.#authed(hash, (tx) =>
          tx.gen(function* () {
            if ((yield* passkeyIds(tx)).includes(id)) {
              // A passkey made for another site does not sign in to this one.
              const [left] = yield* tx.query<{ ways: number }>(
                "SELECT (SELECT COUNT(*) FROM identities WHERE kind = 'email') + (SELECT COUNT(*) FROM passkeys WHERE id <> ? AND rp_id = ?) AS ways",
                [id, rp.rpId],
              );
              if (left?.ways === 0) return yield* AccountsCodes.make("last_way_in");
              yield* tx.exec("DELETE FROM passkeys WHERE id = ?", [id]);
              yield* tx.exec("DELETE FROM sessions WHERE hash <> ?", [hash]);
              yield* jobs.schedule("release", id, now + RETRY_MS);
            }
            return yield* accountOf(tx, userId);
          }), FRESH_MS);
        yield* this.#releaseOwed(id).pipe(
          Effect.timeout(RELEASE_LIMIT_MS),
          Effect.catch((error) => log.warn("accounts.release_deferred", { error_name: errorName(error) })),
        );
        return account;
      }), meta);
  }

  renamePasskey(input: typeof WithPasskeyName.Encoded, meta?: HeraRpcInvokeMeta) {
    const userId = this.key;
    return answer("vault.renamePasskey", WithPasskeyName, input, ({ hash, id, label }) =>
      this.#authed(hash, (tx) =>
        tx.gen(function* () {
          const named = yield* tx.query("UPDATE passkeys SET label = ? WHERE id = ? RETURNING id", [label, id]);
          if (named.length === 0) return yield* AccountsCodes.make("passkey_not_found");
          return yield* accountOf(tx, userId);
        }),
      ), meta);
  }

  /** What an app the passenger agreed to may see of the account. */
  consentedAccount(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    const userId = this.key;
    return answer("vault.consentedAccount", Nothing, input, () =>
      this.#consented((tx) =>
        tx.gen(function* () {
          const { email } = yield* accountOf(tx, userId);
          return { userId, email } satisfies ConsentedAccount;
        }),
      ), meta);
  }

  consentedTickets(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.consentedTickets", Nothing, input, () =>
      this.#consented((tx) =>
        tx.gen(function* () {
          return (yield* savedTickets(tx)).map(({ utn, barcode233, originCrs, destCrs, travelDate, farePence }): ConsentedTicket => ({
            utn,
            barcode233,
            originCrs,
            destCrs,
            travelDate,
            farePence,
          }));
        }),
      ), meta);
  }

  /** Every saved ticket, the latest journey first. */
  tickets(input: typeof ByHash.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.tickets", ByHash, input, ({ hash }) => this.#authed(hash, savedTickets), meta);
  }

  /**
   * Keeps tickets the vault does not hold, and moves held live tickets to ended when told they are void. An ended row
   * is never reverted or rewritten, and the count and writes share one transaction so two imports cannot pass the cap.
   */
  saveTickets(input: typeof WithTickets.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.saveTickets", WithTickets, input, ({ hash, tickets }) =>
      this.#authed(hash, (tx) =>
        tx.gen(function* () {
          if (!tickets.every(({ meta: written }) => isJsonObject(written))) {
            return yield* AccountsCodes.make("ticket_refused");
          }
          // When one batch carries both a live and an ended copy of a UTN, the ended one wins regardless of order.
          const byUtn = new Map<string, SavedTicket>();
          for (const ticket of tickets) {
            const prior = byUtn.get(ticket.utn);
            if (prior === undefined || (prior.ended === undefined && ticket.ended !== undefined)) {
              byUtn.set(ticket.utn, ticket);
            }
          }
          const held = new Map(
            (yield* tx.query<{ utn: string; status: string }>("SELECT utn, status FROM saved_tickets")).map(
              ({ utn, status }) => [utn, status],
            ),
          );
          const deduped = [...byUtn.values()];
          const fresh = deduped.filter(({ utn }) => !held.has(utn));
          const ending = deduped.filter(({ utn, ended }) => held.get(utn) === "live" && ended !== undefined);
          if (held.size + fresh.length > TICKETS_PER_USER) return yield* AccountsCodes.make("too_many_tickets");
          for (const t of fresh) {
            yield* SAVED_TICKETS.insert(tx, {
              utn: t.utn,
              barcode233: t.barcode233,
              origin_crs: t.originCrs,
              dest_crs: t.destCrs,
              travel_date: t.travelDate,
              fare_pence: t.farePence,
              meta_json: t.meta,
              status: t.ended === undefined ? "live" : "ended",
              ...endedColumns(t.ended),
            });
          }
          for (const t of ending) {
            yield* SAVED_TICKETS.transition(tx, t.utn, {
              from: ["live"],
              to: "ended",
              set: endedColumns(t.ended),
            });
          }
          return { added: fresh.length, total: held.size + fresh.length };
        }),
      ), meta);
  }

  /** The public keys of the passkeys made for this site. A passkey made for another one cannot sign here. */
  passkeySigners(input: typeof ByHash.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.passkeySigners", ByHash, input, ({ hash }) =>
      Effect.gen({ self: this }, function* () {
        const rp = yield* relyingParty(this.env);
        return yield* this.#authed(hash, (tx) =>
          tx.gen(function* () {
            const rows = yield* tx.query<{ id: string; label: string; rp_id: string; public_key: ArrayBuffer }>(
              "SELECT id, label, rp_id, public_key FROM passkeys WHERE rp_id = ? ORDER BY created_at, id",
              [rp.rpId],
            );
            const signers: PasskeySigner[] = [];
            for (const { id, label, rp_id, public_key } of rows) {
              const publicKey = signerKey(new Uint8Array(public_key));
              if (publicKey !== null) signers.push({ id, label, rpId: rp_id, publicKey });
            }
            return signers;
          }),
        );
      }), meta);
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
          if (change.purpose === "assist_profile" && change.action === "withdrawn") yield* profile.clearAssistProfile(tx);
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

  railcards(input: typeof ByHash.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.railcards", ByHash, input, ({ hash }) => this.#authed(hash, profile.railcards), meta);
  }

  saveRailcard(input: typeof Railcards.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.saveRailcard", Railcards, input, ({ hash, railcard }) =>
      this.#authed(hash, (tx) => profile.saveRailcard(tx, railcard)), meta);
  }

  removeRailcard(input: typeof WithRailcardCode.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.removeRailcard", WithRailcardCode, input, ({ hash, code }) =>
      this.#authed(hash, (tx) => profile.removeRailcard(tx, code)), meta);
  }

  commutes(input: typeof ByHash.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.commutes", ByHash, input, ({ hash }) => this.#authed(hash, profile.commutes), meta);
  }

  saveCommute(input: typeof WithCommute.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.saveCommute", WithCommute, input, ({ hash, commute }) =>
      this.#authed(hash, (tx) => profile.saveCommute(tx, commute)), meta);
  }

  removeCommute(input: typeof WithCommuteId.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.removeCommute", WithCommuteId, input, ({ hash, id }) =>
      this.#authed(hash, (tx) => profile.removeCommute(tx, id)), meta);
  }

  assistProfile(input: typeof ByHash.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.assistProfile", ByHash, input, ({ hash }) => this.#authed(hash, profile.assistProfile), meta);
  }

  saveAssistProfile(input: typeof WithAssist.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("vault.saveAssistProfile", WithAssist, input, ({ hash, profile: written }) =>
      this.#authed(hash, (tx) => profile.saveAssistProfile(tx, written, now)), meta);
  }

  delayRepay(input: typeof ByHash.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.delayRepay", ByHash, input, ({ hash }) => this.#authed(hash, profile.delayRepay), meta);
  }

  saveDelayRepay(input: typeof WithDelayRepay.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.saveDelayRepay", WithDelayRepay, input, ({ hash, preference }) =>
      this.#authed(hash, (tx) => profile.saveDelayRepay(tx, preference)), meta);
  }

  /** Everything the vault holds about the passenger, read in one transaction so the parts agree. */
  exportAccount(input: typeof ByHash.Encoded, meta?: HeraRpcInvokeMeta) {
    const userId = this.key;
    const now = this.now();
    return answer("vault.exportAccount", ByHash, input, ({ hash }) =>
      this.#authed(hash, (tx) =>
        tx.gen(function* () {
          const tickets = yield* savedTickets(tx);
          const consents = yield* tx.query<ConsentRow>("SELECT * FROM consent_events ORDER BY seq");
          return {
            exportedAt: new Date(now).toISOString(),
            account: yield* accountOf(tx, userId),
            consents: consents.map(consentEvent),
            railcards: yield* profile.railcards(tx),
            commutes: yield* profile.commutes(tx),
            assistProfile: yield* profile.assistProfile(tx),
            delayRepay: yield* profile.delayRepay(tx),
            tickets,
          } satisfies AccountExport;
        }),
      ), meta);
  }

  /**
   * Ends every session and lets go of the identities, so the address and passkeys are free when this answers. The `erase`
   * job deletes the storage a moment later: a purge resets its object, so one made here could lose this answer. The job is
   * owed from the first transaction, whatever fails after it.
   */
  erase(input: typeof ByHash.Encoded, meta?: HeraRpcInvokeMeta) {
    const { jobs } = this;
    const now = this.now();
    return answer("vault.erase", ByHash, input, ({ hash }) =>
      Effect.gen({ self: this }, function* () {
        yield* this.#authed(hash, (tx) => beginErasure(tx, jobs, now + RETRY_MS), FRESH_MS);
        yield* this.#releaseIdentities().pipe(
          Effect.timeout(RELEASE_LIMIT_MS),
          Effect.andThen(jobs.schedule("erase", now + ERASE_AFTER_MS)),
          Effect.catch((error) => log.warn("accounts.erasure_deferred", { error_name: errorName(error) })),
        );
        return { erasing: true as const };
      }), meta);
  }

  /** Whether this account is the one that `identity`, an object's name, should point to. */
  holds(input: typeof ByIdentity.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("vault.holds", ByIdentity, input, ({ identity: name }) =>
      Effect.gen({ self: this }, function* () {
        if (!this.isInitialized()) return false;
        const held = yield* this.#identities();
        const names = yield* Effect.promise(() =>
          Promise.all(held.map(({ kind, subject }) => identityName(kind, subject))),
        );
        return names.includes(name);
      }), meta);
  }

  #identities() {
    return this.db.query<{ kind: "email" | "passkey"; subject: string }>(
      "SELECT kind, subject FROM identities WHERE kind = 'email' UNION ALL SELECT 'passkey', id FROM passkeys",
    );
  }

  /** An account brought back by a sign-in that overlapped its erasure has no identity pointing to it. */
  #confirm(): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      for (const { kind, subject } of yield* this.#identities()) {
        const pointer = yield* Effect.promise(() => identity(this.env, kind, subject));
        if ((yield* pointer.owner()) === this.key) return;
      }
      const { jobs } = this;
      const retryAt = this.now() + RETRY_MS;
      yield* this.db.transactSync((tx) => beginErasure(tx, jobs, retryAt));
      yield* this.#finishErasure();
    });
  }

  /** Each step can be repeated: a release matches the owner, and the rows it reads go last. */
  #finishErasure(): Effect.Effect<void, unknown> {
    return Effect.andThen(
      this.#releaseIdentities(),
      Effect.tryPromise({ try: () => this.purgeStorage(), catch: (error) => error }),
    );
  }

  /** Those the account holds, and those of removed passkeys, whose owed release would go with the storage. */
  #releaseIdentities(): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      for (const { kind, subject } of yield* this.#identities()) yield* this.#release(kind, subject);
      for (const { key } of this.jobs.rows("release")) yield* this.#releaseOwed(key);
    });
  }

  /**
   * Lets go of a removed passkey, if that is still owed. Whoever asks while it is on its way waits for the same answer,
   * and one that stops waiting does not stop it. So the job is cancelled only by the release that it was owed for.
   */
  #releaseOwed(id: string): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { jobs } = this;
      let release = this.#releasing.get(id);
      if (release === undefined) {
        if (jobs.nextAt("release", id) === null) return;
        release = yield* this.#release("passkey", id).pipe(
          Effect.andThen(jobs.cancel("release", id)),
          Effect.ensuring(Effect.sync(() => this.#releasing.delete(id))),
          Effect.forkDetach,
        );
        this.#releasing.set(id, release);
      }
      yield* Fiber.join(release);
    });
  }

  #release(kind: IdentityKind, subject: string): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const pointer = yield* Effect.promise(() => identity(this.env, kind, subject));
      yield* pointer.release({ userId: this.key });
    });
  }

  /** Runs `body` for an app the passenger agreed to. The account has only to exist: the gateway has checked the token. */
  #consented<A, E>(body: (tx: Tx) => SyncEffect<A, E>) {
    if (!this.isInitialized()) return Effect.fail(AccountsCodes.make("unauthenticated"));
    return this.db.transactSync((tx) =>
      tx.gen(function* () {
        const [vault] = yield* tx.query<{ status: string }>("SELECT status FROM vault WHERE id = 1");
        if (vault?.status !== "active") return yield* AccountsCodes.make("unauthenticated");
        return yield* body(tx);
      }),
    );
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
