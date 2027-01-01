/**
 * EU-resident SQLite Durable Object holding the Open GBR open letter ledger, short-lived email verification
 * codes/tokens, and anti-spam MP send records.
 *
 * Invariants:
 *  - Public signatories never store a raw email address; only a peppered HMAC-SHA-256 hash (`email_hash`)
 *    deduplicates one signature per person and enables self-service GDPR withdrawal.
 *  - A verified session token holds the verified email strictly for 30 minutes (for `Reply-To` + `CC` on a
 *    direct MP letter) and is automatically pruned by a scheduled Hera job.
 *  - One email address can send at most one direct letter per MP, and each MP has a daily direct-send cap so
 *    parliament.uk can never be flooded from Open GBR.
 *  - A verification code is reached by its id, which only whoever asked for it is told, or else from the network that asked.
 *    So nobody on another network can spend, replace or lock a supporter's code. Each takes five guesses.
 *  - Codes are counted for each network (5 an hour) under a cap on the address (20 an hour), so no network can use up the
 *    hour for the others. A network is stored as a peppered hash, and goes with its code.
 */
import type { HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { constantTimeEqual } from "@sibylline-labs/hera/core";
import { type HeraJobNames, type HeraJobScheduler, KeyedDurableObject } from "@sibylline-labs/hera/durable-object";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Effect, Schema } from "effect";
import {
  CampaignCodes,
  EmailAddress,
  ListSignatories,
  type MailtoRecordedResult,
  type PublicSignatory,
  type SignedResult,
  type VerificationConfirmed,
  VerificationPurpose,
  VerificationToken,
  type WithdrawnResult,
} from "./contract.ts";
import { type CampaignEnv, SERVICE } from "./env.ts";
import { VERIFICATION_CODES } from "./lifecycle.ts";
import { log, misconfigured } from "./log.ts";
import { campaignKey } from "./namer.ts";
import { answer } from "./rpc.ts";
import { drawCode, hmacHex, mintId, randomSecret, usablePepper } from "./secrets.ts";

const CODE_TTL_MS = 10 * 60 * 1000;
const TOKEN_TTL_MS = 30 * 60 * 1000;
const CODE_WINDOW_MS = 60 * 60 * 1000;
const CODES_PER_NETWORK = 5;
const CODES_PER_ADDRESS = 20;
const GUESSES_PER_CODE = 5;
const MP_DAILY_CAP = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
const TOTAL_UK_CONSTITUENCIES = 650;

const IssueCodeInput = HeraSchema.closedStruct({
  email: EmailAddress,
  purpose: VerificationPurpose,
  network: Schema.String,
});

const WithdrawCodeInput = HeraSchema.closedStruct({
  id: Schema.String,
});

const RedeemCodeInput = HeraSchema.closedStruct({
  email: EmailAddress,
  code: Schema.String,
  purpose: VerificationPurpose,
  network: Schema.String,
  attempt: Schema.optionalKey(Schema.String),
});

const CommitSignatureInput = HeraSchema.closedStruct({
  token: VerificationToken,
  displayName: Schema.String,
  roleOrOrg: Schema.NullOr(Schema.String),
  constituencyId: Schema.NullOr(Schema.Int),
  constituencyName: Schema.NullOr(Schema.String),
  mpName: Schema.NullOr(Schema.String),
});

const ReserveMpSendInput = HeraSchema.closedStruct({
  token: VerificationToken,
  memberId: Schema.Int,
  constituencyId: Schema.Int,
});

const ReleaseMpSendInput = HeraSchema.closedStruct({
  id: Schema.String,
});

const RecordMailtoInput = HeraSchema.closedStruct({
  postcode: Schema.String,
});

const WithdrawInput = HeraSchema.closedStruct({
  token: VerificationToken,
});

type CodeRow = { id: string; code_hash: string; guesses: number; expires_at: number };
type TokenRow = { email_hash: string; email: string; purpose: string; expires_at: number };
type SignatoryRow = {
  id: string;
  display_name: string;
  role_or_org: string | null;
  constituency_name: string | null;
  signed_at: number;
};

const Base = KeyedDurableObject.configure<CampaignEnv>({
  service: SERVICE,
  key: campaignKey,
  migrations: [
    {
      version: 1,
      name: "open_letter",
      sql: [
        `CREATE TABLE email_codes (
          id TEXT NOT NULL PRIMARY KEY,
          email_hash TEXT NOT NULL,
          purpose TEXT NOT NULL,
          code_hash TEXT NOT NULL,
          guesses INTEGER NOT NULL,
          issued_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('pending', 'used', 'expired', 'locked'))
        )`,
        `CREATE INDEX idx_email_codes_hash_issued ON email_codes (email_hash, issued_at)`,
        `CREATE TABLE verification_tokens (
          token_hash TEXT NOT NULL PRIMARY KEY,
          email_hash TEXT NOT NULL,
          email TEXT NOT NULL,
          purpose TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        )`,
        `CREATE INDEX idx_verification_tokens_expires ON verification_tokens (expires_at)`,
        `CREATE TABLE signatories (
          id TEXT NOT NULL PRIMARY KEY,
          email_hash TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL,
          role_or_org TEXT,
          constituency_id INTEGER,
          constituency_name TEXT,
          mp_name TEXT,
          signed_at INTEGER NOT NULL
        )`,
        `CREATE INDEX idx_signatories_signed_at ON signatories (signed_at DESC)`,
        `CREATE INDEX idx_signatories_constituency ON signatories (constituency_id)`,
        `CREATE TABLE mp_sends (
          id TEXT NOT NULL PRIMARY KEY,
          email_hash TEXT NOT NULL,
          member_id INTEGER NOT NULL,
          constituency_id INTEGER NOT NULL,
          sent_at INTEGER NOT NULL,
          UNIQUE (email_hash, member_id)
        )`,
        `CREATE INDEX idx_mp_sends_member_sent ON mp_sends (member_id, sent_at)`,
        `CREATE TABLE counters (
          key TEXT NOT NULL PRIMARY KEY,
          value INTEGER NOT NULL
        )`,
      ],
    },
    {
      version: 2,
      name: "code_network",
      sql: ["ALTER TABLE email_codes ADD COLUMN network TEXT NOT NULL DEFAULT ''"],
    },
  ],
});

function toPublicSignatory(row: SignatoryRow): PublicSignatory {
  return {
    id: row.id,
    displayName: row.display_name,
    roleOrOrg: row.role_or_org,
    constituencyName: row.constituency_name,
    signedAt: new Date(row.signed_at).toISOString(),
  };
}

export class OpenLetterDO extends Base {
  static readonly jobs = {
    prune: (now: number, self: OpenLetterDO) => self.#prune(now),
  };
  declare readonly jobs: HeraJobScheduler<HeraJobNames<typeof OpenLetterDO>>;

  #prune(now: number) {
    return this.db.transactSync((tx) =>
      tx.gen(function* () {
        yield* tx.exec("DELETE FROM email_codes WHERE issued_at <= ?", [now - CODE_WINDOW_MS]);
        yield* tx.exec("DELETE FROM verification_tokens WHERE expires_at <= ?", [now]);
        const [nextCode] = yield* tx.query<{ next: number | null }>(
          "SELECT MIN(issued_at + ?) AS next FROM email_codes",
          [CODE_WINDOW_MS],
        );
        const [nextToken] = yield* tx.query<{ next: number | null }>(
          "SELECT MIN(expires_at) AS next FROM verification_tokens",
          [],
        );
        const times = [nextCode?.next, nextToken?.next].filter((t): t is number => typeof t === "number");
        return times.length > 0 ? Math.min(...times) : null;
      }),
    );
  }

  summary(input: typeof ListSignatories.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer(
      "open_letter.summary",
      ListSignatories,
      input,
      ({ search = "", limit = 25, offset = 0 }) =>
        this.db.transactSync((tx) =>
          tx.gen(function* () {
            const [sigCount] = yield* tx.query<{ count: number }>("SELECT COUNT(*) AS count FROM signatories");
            const [constCount] = yield* tx.query<{ count: number }>(
              "SELECT COUNT(DISTINCT constituency_id) AS count FROM signatories WHERE constituency_id IS NOT NULL",
            );
            const [sentCount] = yield* tx.query<{ count: number }>("SELECT COUNT(*) AS count FROM mp_sends");
            const [openedRow] = yield* tx.query<{ value: number }>(
              "SELECT value FROM counters WHERE key = 'mailto_opened'",
            );

            const q = search.trim();
            let totalMatching = sigCount?.count ?? 0;
            let rows: readonly SignatoryRow[];
            if (q.length > 0) {
              const like = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
              const [matchCount] = yield* tx.query<{ count: number }>(
                `SELECT COUNT(*) AS count FROM signatories
                 WHERE display_name LIKE ? ESCAPE '\\'
                    OR COALESCE(role_or_org, '') LIKE ? ESCAPE '\\'
                    OR COALESCE(constituency_name, '') LIKE ? ESCAPE '\\'`,
                [like, like, like],
              );
              totalMatching = matchCount?.count ?? 0;
              rows = yield* tx.query<SignatoryRow>(
                `SELECT id, display_name, role_or_org, constituency_name, signed_at
                 FROM signatories
                 WHERE display_name LIKE ? ESCAPE '\\'
                    OR COALESCE(role_or_org, '') LIKE ? ESCAPE '\\'
                    OR COALESCE(constituency_name, '') LIKE ? ESCAPE '\\'
                 ORDER BY signed_at DESC, id DESC
                 LIMIT ? OFFSET ?`,
                [like, like, like, limit, offset],
              );
            } else {
              rows = yield* tx.query<SignatoryRow>(
                `SELECT id, display_name, role_or_org, constituency_name, signed_at
                 FROM signatories
                 ORDER BY signed_at DESC, id DESC
                 LIMIT ? OFFSET ?`,
                [limit, offset],
              );
            }

            return {
              signatoriesCount: sigCount?.count ?? 0,
              constituenciesCount: constCount?.count ?? 0,
              totalConstituencies: TOTAL_UK_CONSTITUENCIES,
              mpLettersSent: sentCount?.count ?? 0,
              mpLettersOpened: openedRow?.value ?? 0,
              totalMatching,
              signatories: rows.map(toPublicSignatory),
            };
          }),
        ),
      meta,
    );
  }

  issueCode(input: typeof IssueCodeInput.Encoded, meta?: HeraRpcInvokeMeta) {
    const { db, jobs, env } = this;
    const now = this.now();
    return answer(
      "open_letter.issueCode",
      IssueCodeInput,
      input,
      ({ email, purpose, network: from }) =>
        Effect.gen(function* () {
          const pepper = usablePepper(env.OTP_PEPPER);
          if (pepper === null) return yield* misconfigured("OTP_PEPPER");
          const emailHash = yield* Effect.promise(() => hmacHex(pepper, "email", email));
          const network = yield* Effect.promise(() => hmacHex(pepper, `network:${emailHash}`, from));
          const code = drawCode();
          const codeHash = yield* Effect.promise(() => hmacHex(pepper, `code:${emailHash}:${purpose}`, code));
          const id = mintId(now);
          const issued = yield* db.transactSync((tx) =>
            tx.gen(function* () {
              yield* tx.exec("DELETE FROM email_codes WHERE issued_at <= ?", [now - CODE_WINDOW_MS]);
              const sent = yield* tx.query<{ network: string }>(
                "SELECT network FROM email_codes WHERE email_hash = ? AND issued_at > ?",
                [emailHash, now - CODE_WINDOW_MS],
              );
              const own = sent.filter((row) => row.network === network).length;
              if (own >= CODES_PER_NETWORK) return { limited: true as const, limit: "network" };
              if (sent.length >= CODES_PER_ADDRESS) return { limited: true as const, limit: "address" };
              yield* VERIFICATION_CODES.insert(tx, {
                id,
                email_hash: emailHash,
                purpose,
                code_hash: codeHash,
                guesses: 0,
                issued_at: now,
                expires_at: now + CODE_TTL_MS,
                status: "pending",
                network,
              });
              yield* jobs.schedule("prune", now + CODE_WINDOW_MS);
              return { limited: false as const, id, code };
            }),
          );
          if (issued.limited) {
            yield* log.warn("campaign.code_limited", { purpose, limit: issued.limit });
            return yield* CampaignCodes.make("code_rate_limited");
          }
          return { id: issued.id, code: issued.code };
        }),
      meta,
    );
  }

  withdrawCode(input: typeof WithdrawCodeInput.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer(
      "open_letter.withdrawCode",
      WithdrawCodeInput,
      input,
      ({ id }) =>
        this.db.transactSync((tx) =>
          tx.gen(function* () {
            yield* tx.exec("DELETE FROM email_codes WHERE id = ?", [id]);
            return { withdrawn: true as const };
          }),
        ),
      meta,
    );
  }

  redeemCode(input: typeof RedeemCodeInput.Encoded, meta?: HeraRpcInvokeMeta) {
    const { db, jobs, env } = this;
    const now = this.now();
    return answer(
      "open_letter.redeemCode",
      RedeemCodeInput,
      input,
      ({ email, code, purpose, network: from, attempt }) =>
        Effect.gen(function* () {
          const pepper = usablePepper(env.OTP_PEPPER);
          if (pepper === null) return yield* misconfigured("OTP_PEPPER");
          const emailHash = yield* Effect.promise(() => hmacHex(pepper, "email", email));
          const network = yield* Effect.promise(() => hmacHex(pepper, `network:${emailHash}`, from));
          const presentedHash = yield* Effect.promise(() => hmacHex(pepper, `code:${emailHash}:${purpose}`, code));
          const rawToken = randomSecret();
          const tokenHash = yield* Effect.promise(() => hmacHex(pepper, "token", rawToken));
          const expiresAt = now + TOKEN_TTL_MS;

          const outcome = yield* db.transactSync((tx) =>
            tx.gen(function* () {
              const [row] = yield* tx.query<CodeRow>(
                `SELECT id, code_hash, guesses, expires_at FROM email_codes
                 WHERE email_hash = ? AND purpose = ? AND status = 'pending' AND (id = ? OR (? IS NULL AND network = ?))
                 ORDER BY issued_at DESC, rowid DESC LIMIT 1`,
                [emailHash, purpose, attempt ?? null, attempt ?? null, network],
              );
              if (!row) return { ok: false as const, locked: false };
              if (row.expires_at <= now) {
                yield* VERIFICATION_CODES.transition(tx, row.id, { from: ["pending"], to: "expired" });
                return { ok: false as const, locked: false };
              }
              if (constantTimeEqual(row.code_hash, presentedHash)) {
                yield* VERIFICATION_CODES.transition(tx, row.id, { from: ["pending"], to: "used" });
                yield* tx.exec("DELETE FROM verification_tokens WHERE expires_at <= ?", [now]);
                yield* tx.exec(
                  `INSERT INTO verification_tokens (token_hash, email_hash, email, purpose, created_at, expires_at)
                   VALUES (?, ?, ?, ?, ?, ?)`,
                  [tokenHash, emailHash, email, purpose, now, expiresAt],
                );
                yield* jobs.schedule("prune", expiresAt);
                const [signedRow] = yield* tx.query<{ id: string }>(
                  "SELECT id FROM signatories WHERE email_hash = ?",
                  [emailHash],
                );
                const [emailedRow] = yield* tx.query<{ id: string }>(
                  "SELECT id FROM mp_sends WHERE email_hash = ? LIMIT 1",
                  [emailHash],
                );
                return {
                  ok: true as const,
                  alreadySigned: signedRow !== undefined,
                  alreadyEmailedMp: emailedRow !== undefined,
                };
              }
              const guesses = row.guesses + 1;
              if (guesses >= GUESSES_PER_CODE) {
                yield* VERIFICATION_CODES.transition(tx, row.id, { from: ["pending"], to: "locked", set: { guesses } });
                return { ok: false as const, locked: true };
              }
              yield* tx.exec("UPDATE email_codes SET guesses = ? WHERE id = ?", [guesses, row.id]);
              return { ok: false as const, locked: false };
            }),
          );

          if (!outcome.ok) {
            if (outcome.locked) yield* log.warn("campaign.code_locked", { purpose });
            return yield* CampaignCodes.make("verification_refused");
          }

          return {
            token: rawToken,
            email,
            purpose,
            expiresAt: new Date(expiresAt).toISOString(),
            alreadySigned: outcome.alreadySigned,
            alreadyEmailedMp: outcome.alreadyEmailedMp,
          } satisfies VerificationConfirmed;
        }),
      meta,
    );
  }

  commitSignature(input: typeof CommitSignatureInput.Encoded, meta?: HeraRpcInvokeMeta) {
    const { db, env } = this;
    const now = this.now();
    return answer(
      "open_letter.commitSignature",
      CommitSignatureInput,
      input,
      ({ token, displayName, roleOrOrg, constituencyId, constituencyName, mpName }) =>
        Effect.gen(function* () {
          const pepper = usablePepper(env.OTP_PEPPER);
          if (pepper === null) return yield* misconfigured("OTP_PEPPER");
          const tokenHash = yield* Effect.promise(() => hmacHex(pepper, "token", token));
          const id = mintId(now);
          const result = yield* db.transactSync((tx) =>
            tx.gen(function* () {
              const [tok] = yield* tx.query<TokenRow>(
                "SELECT email_hash, email, purpose, expires_at FROM verification_tokens WHERE token_hash = ?",
                [tokenHash],
              );
              if (!tok || tok.expires_at <= now || tok.purpose !== "participate") {
                return { status: "expired" as const };
              }
              const [existing] = yield* tx.query<{ id: string }>(
                "SELECT id FROM signatories WHERE email_hash = ?",
                [tok.email_hash],
              );
              if (existing) {
                return { status: "duplicate" as const };
              }
              yield* tx.exec(
                `INSERT INTO signatories (id, email_hash, display_name, role_or_org, constituency_id, constituency_name, mp_name, signed_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [id, tok.email_hash, displayName, roleOrOrg, constituencyId, constituencyName, mpName, now],
              );
              const [sigCount] = yield* tx.query<{ count: number }>("SELECT COUNT(*) AS count FROM signatories");
              const [constCount] = yield* tx.query<{ count: number }>(
                "SELECT COUNT(DISTINCT constituency_id) AS count FROM signatories WHERE constituency_id IS NOT NULL",
              );
              return {
                status: "signed" as const,
                signatory: toPublicSignatory({
                  id,
                  display_name: displayName,
                  role_or_org: roleOrOrg,
                  constituency_name: constituencyName,
                  signed_at: now,
                }),
                signatoriesCount: sigCount?.count ?? 1,
                constituenciesCount: constCount?.count ?? 0,
              };
            }),
          );
          if (result.status === "expired") return yield* CampaignCodes.make("verification_expired");
          if (result.status === "duplicate") return yield* CampaignCodes.make("already_signed");
          return {
            signed: true as const,
            signatory: result.signatory,
            signatoriesCount: result.signatoriesCount,
            constituenciesCount: result.constituenciesCount,
          } satisfies SignedResult;
        }),
      meta,
    );
  }

  /**
   * Reserves one direct-send slot before mail dispatch so concurrent requests from the same verified
   * constituent cannot double-send, and enforces the per-MP 24h cap.
   */
  reserveMpSend(input: typeof ReserveMpSendInput.Encoded, meta?: HeraRpcInvokeMeta) {
    const { db, env } = this;
    const now = this.now();
    return answer(
      "open_letter.reserveMpSend",
      ReserveMpSendInput,
      input,
      ({ token, memberId, constituencyId }) =>
        Effect.gen(function* () {
          const pepper = usablePepper(env.OTP_PEPPER);
          if (pepper === null) return yield* misconfigured("OTP_PEPPER");
          const tokenHash = yield* Effect.promise(() => hmacHex(pepper, "token", token));
          const id = mintId(now);
          const reserved = yield* db.transactSync((tx) =>
            tx.gen(function* () {
              const [tok] = yield* tx.query<TokenRow>(
                "SELECT email_hash, email, purpose, expires_at FROM verification_tokens WHERE token_hash = ?",
                [tokenHash],
              );
              if (!tok || tok.expires_at <= now || tok.purpose !== "participate") {
                return { status: "expired" as const };
              }
              const [already] = yield* tx.query<{ id: string }>(
                "SELECT id FROM mp_sends WHERE email_hash = ? AND member_id = ?",
                [tok.email_hash, memberId],
              );
              if (already) return { status: "duplicate" as const };

              const [daily] = yield* tx.query<{ count: number }>(
                "SELECT COUNT(*) AS count FROM mp_sends WHERE member_id = ? AND sent_at > ?",
                [memberId, now - DAY_MS],
              );
              if ((daily?.count ?? 0) >= MP_DAILY_CAP) {
                return { status: "daily_limit" as const };
              }
              yield* tx.exec(
                "INSERT INTO mp_sends (id, email_hash, member_id, constituency_id, sent_at) VALUES (?, ?, ?, ?, ?)",
                [id, tok.email_hash, memberId, constituencyId, now],
              );
              const [total] = yield* tx.query<{ count: number }>("SELECT COUNT(*) AS count FROM mp_sends");
              return {
                status: "reserved" as const,
                id,
                replyToEmail: tok.email,
                mpLettersSent: total?.count ?? 1,
              };
            }),
          );
          if (reserved.status === "expired") return yield* CampaignCodes.make("verification_expired");
          if (reserved.status === "duplicate") return yield* CampaignCodes.make("already_emailed_mp");
          if (reserved.status === "daily_limit") {
            yield* log.warn("campaign.mp_daily_limited", { member_id: memberId });
            return yield* CampaignCodes.make("mp_daily_limit");
          }
          return {
            id: reserved.id,
            replyToEmail: reserved.replyToEmail,
            mpLettersSent: reserved.mpLettersSent,
          };
        }),
      meta,
    );
  }

  releaseMpSend(input: typeof ReleaseMpSendInput.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer(
      "open_letter.releaseMpSend",
      ReleaseMpSendInput,
      input,
      ({ id }) =>
        this.db.transactSync((tx) =>
          tx.gen(function* () {
            yield* tx.exec("DELETE FROM mp_sends WHERE id = ?", [id]);
            return { released: true as const };
          }),
        ),
      meta,
    );
  }

  recordMailto(input: typeof RecordMailtoInput.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer(
      "open_letter.recordMailto",
      RecordMailtoInput,
      input,
      () =>
        this.db.transactSync((tx) =>
          tx.gen(function* () {
            yield* tx.exec(
              `INSERT INTO counters (key, value) VALUES ('mailto_opened', 1)
               ON CONFLICT(key) DO UPDATE SET value = value + 1`,
            );
            const [row] = yield* tx.query<{ value: number }>(
              "SELECT value FROM counters WHERE key = 'mailto_opened'",
            );
            return { recorded: true as const, mpLettersOpened: row?.value ?? 1 } satisfies MailtoRecordedResult;
          }),
        ),
      meta,
    );
  }

  withdrawSignature(input: typeof WithdrawInput.Encoded, meta?: HeraRpcInvokeMeta) {
    const { db, env } = this;
    const now = this.now();
    return answer(
      "open_letter.withdrawSignature",
      WithdrawInput,
      input,
      ({ token }) =>
        Effect.gen(function* () {
          const pepper = usablePepper(env.OTP_PEPPER);
          if (pepper === null) return yield* misconfigured("OTP_PEPPER");
          const tokenHash = yield* Effect.promise(() => hmacHex(pepper, "token", token));
          const result = yield* db.transactSync((tx) =>
            tx.gen(function* () {
              const [tok] = yield* tx.query<TokenRow>(
                "SELECT email_hash, email, purpose, expires_at FROM verification_tokens WHERE token_hash = ?",
                [tokenHash],
              );
              if (!tok || tok.expires_at <= now || tok.purpose !== "withdraw") {
                return { status: "expired" as const };
              }
              const [existing] = yield* tx.query<{ id: string }>(
                "SELECT id FROM signatories WHERE email_hash = ?",
                [tok.email_hash],
              );
              if (!existing) {
                return { status: "not_found" as const };
              }
              yield* tx.exec("DELETE FROM signatories WHERE email_hash = ?", [tok.email_hash]);
              yield* tx.exec("DELETE FROM verification_tokens WHERE token_hash = ?", [tokenHash]);
              const [sigCount] = yield* tx.query<{ count: number }>("SELECT COUNT(*) AS count FROM signatories");
              const [constCount] = yield* tx.query<{ count: number }>(
                "SELECT COUNT(DISTINCT constituency_id) AS count FROM signatories WHERE constituency_id IS NOT NULL",
              );
              return {
                status: "withdrawn" as const,
                signatoriesCount: sigCount?.count ?? 0,
                constituenciesCount: constCount?.count ?? 0,
              };
            }),
          );
          if (result.status === "expired") return yield* CampaignCodes.make("verification_expired");
          if (result.status === "not_found") return yield* CampaignCodes.make("not_signed");
          return {
            withdrawn: true,
            signatoriesCount: result.signatoriesCount,
            constituenciesCount: result.constituenciesCount,
          } satisfies WithdrawnResult;
        }),
      meta,
    );
  }
}
