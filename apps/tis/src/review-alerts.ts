/**
 * Consumes `tis.order.needs_review@1` from the `tis-events` queue and alerts an operator once.
 *
 * Invariants:
 *  - `reconcileKey` is dropped at decode time and never enters an alert email or log line.
 *  - Delivery is deduplicated by outbox `event_id` in `tis_review_alerts` (`REVIEW_ALERTS`).
 *  - A transient email failure moves `sending -> failed` and retries via the queue; a crashed
 *    sender's `sending` claim expires after `REVIEW_ALERT_LEASE_MS`.
 *  - Without email configured, the structured `tis.order_needs_review` error log still fires
 *    once and the message acks so unconfigured deploys do not drain into the DLQ.
 */
import { Effect, Schema } from "effect";
import { HeraError, HeraSchema, type HeraMigration, type HeraSqlClient } from "@sibylline-labs/hera";
import { SyncTx } from "@sibylline-labs/hera/durable-object";
import { createHeraLogger } from "@sibylline-labs/hera/logger";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import { setting } from "../../accounts/src/env.ts";
import { errorName } from "../../accounts/src/log.ts";
import { OPEN_GBR_DEFAULT_ORG_ID } from "./contract.ts";
import { REVIEW_ALERTS } from "./lifecycle.ts";

export const NEEDS_REVIEW_EVENT_TYPE = "tis.order.needs_review@1";
export const REVIEW_ALERT_LEASE_MS = 60_000;
export const REVIEW_ALERT_LEASE_SECONDS = Math.ceil(REVIEW_ALERT_LEASE_MS / 1000);
export const REVIEW_ALERT_EMAIL_RETRY_SECONDS = 30;
const ERROR_CODE_RE = /^[a-z0-9_]{1,64}$/;

/** @pragma:obj srn:obj:tis/review-alert#raw (entry) */
export type RawReviewAlertEvent = TisEventEnvelope;

export const reviewAlertsDoorSpec = defineDoor({
  door: "srn:door:open-gbr-tis/review-alerts",
  exposure: "queue",
  via: "queue:pull",
  from: "srn:res:cloudflare/queue/tis-events",
  accepts: ["srn:obj:tis/review-alert#raw"],
});

export const TisEventEnvelope = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  orgId: Schema.String,
  type: Schema.String,
  payload: Schema.Unknown,
  requestId: Schema.NullOr(Schema.String),
  createdAt: Schema.Number,
});
export type TisEventEnvelope = typeof TisEventEnvelope.Type;

/** Deliberately omits `reconcileKey` so it cannot propagate into operator alerts or logs. */
export const NeedsReviewAlertPayload = Schema.Struct({
  kind: Schema.Literals(["ticket_issue", "ticket_change"]),
  errorCode: Schema.String.check(Schema.isPattern(ERROR_CODE_RE)),
});

export interface ReviewAlert {
  readonly eventId: string;
  readonly kind: "ticket_issue" | "ticket_change";
  readonly errorCode: string;
}

export type ReviewAlertClaim =
  | { readonly kind: "claimed"; readonly leaseToken: number }
  | { readonly kind: "already_sent" }
  | { readonly kind: "in_progress"; readonly retryAfterSeconds: number };

export interface ReviewAlertEnv {
  readonly EMAIL?: SendEmail | undefined;
  readonly EMAIL_FROM?: string | undefined;
  readonly OPERATOR_ALERT_EMAIL?: string | undefined;
}

export interface ReviewAlertRoute {
  readonly mailer: SendEmail;
  readonly from: string;
  readonly to: string;
}

export interface ReviewAlertLedger {
  readonly claim: (eventId: string) => Effect.Effect<ReviewAlertClaim, HeraError>;
  readonly markSent: (eventId: string, leaseToken: number) => Effect.Effect<boolean, HeraError>;
  readonly markFailed: (eventId: string, leaseToken: number) => Effect.Effect<boolean, HeraError>;
}

const LOG_EVENTS = [
  "tis.order_needs_review",
  "tis.review_alert_email_failed",
  "tis.review_alert_invalid",
  "tis.review_alert_mark_failed",
] as const;

export const makeTisLogger = (sink?: Parameters<typeof createHeraLogger>[0]["sink"]) =>
  createHeraLogger({ service: "open-gbr-tis", events: LOG_EVENTS, sink });
export type TisLogger = ReturnType<typeof makeTisLogger>;

export const REVIEW_ALERTS_MIGRATION: HeraMigration = {
  version: 6,
  name: "006_tis_review_alerts",
  sql: [
    `CREATE TABLE tis_review_alerts (
      event_id TEXT PRIMARY KEY,
      status TEXT NOT NULL CHECK (status IN ('sending', 'failed', 'sent')),
      lease_token INTEGER NOT NULL CHECK (lease_token > 0),
      updated_at INTEGER NOT NULL
    )`,
  ],
};

interface AlertRow {
  readonly status: "sending" | "failed" | "sent";
  readonly lease_token: number;
  readonly updated_at: number;
}

/**
 * Claims delivery ownership for `eventId` with a monotonic fencing token. Only the holder
 * of the current `leaseToken` may transition its `sending` row to `sent` or `failed`.
 */
export const claimReviewAlert = (
  db: HeraSqlClient,
  eventId: string,
  nowMs: number,
): Effect.Effect<ReviewAlertClaim, unknown> =>
  db.transactSync((tx) =>
    SyncTx.gen(function* () {
      const rows = yield* tx.query<AlertRow>(
        "SELECT status, lease_token, updated_at FROM tis_review_alerts WHERE event_id = ?",
        [eventId],
      );
      const held = rows[0];
      if (held === undefined) {
        yield* REVIEW_ALERTS.insert(tx, {
          event_id: eventId,
          status: "sending",
          lease_token: 1,
          updated_at: nowMs,
        });
        return { kind: "claimed", leaseToken: 1 } as const;
      }
      if (held.status === "sent") return { kind: "already_sent" } as const;
      const nextToken = held.lease_token + 1;
      if (held.status === "failed") {
        yield* REVIEW_ALERTS.transition(tx, eventId, {
          from: ["failed"],
          to: "sending",
          set: { lease_token: nextToken, updated_at: nowMs },
        });
        return { kind: "claimed", leaseToken: nextToken } as const;
      }
      const elapsedMs = nowMs - held.updated_at;
      if (elapsedMs >= REVIEW_ALERT_LEASE_MS) {
        yield* tx.exec(
          "UPDATE tis_review_alerts SET lease_token = ?, updated_at = ? WHERE event_id = ? AND status = 'sending' AND lease_token = ?",
          [nextToken, nowMs, eventId, held.lease_token],
        );
        return { kind: "claimed", leaseToken: nextToken } as const;
      }
      const remainingMs = REVIEW_ALERT_LEASE_MS - elapsedMs;
      const retryAfterSeconds = Math.min(
        REVIEW_ALERT_LEASE_SECONDS + 1,
        Math.max(1, Math.ceil(remainingMs / 1000) + 1),
      );
      return { kind: "in_progress", retryAfterSeconds } as const;
    }),
  );

const finishReviewAlert = (
  db: HeraSqlClient,
  eventId: string,
  leaseToken: number,
  to: "sent" | "failed",
  nowMs: number,
): Effect.Effect<boolean, unknown> =>
  db.transactSync((tx) =>
    SyncTx.gen(function* () {
      const rows = yield* tx.query<Pick<AlertRow, "status" | "lease_token">>(
        "SELECT status, lease_token FROM tis_review_alerts WHERE event_id = ?",
        [eventId],
      );
      const held = rows[0];
      if (held?.status !== "sending" || held.lease_token !== leaseToken) return false;
      yield* REVIEW_ALERTS.transition(tx, eventId, {
        from: ["sending"],
        to,
        set: { updated_at: nowMs },
      });
      return true;
    }),
  );

export const markReviewAlertSent = (
  db: HeraSqlClient,
  eventId: string,
  leaseToken: number,
  nowMs: number,
) => finishReviewAlert(db, eventId, leaseToken, "sent", nowMs);

export const failReviewAlert = (
  db: HeraSqlClient,
  eventId: string,
  leaseToken: number,
  nowMs: number,
) => finishReviewAlert(db, eventId, leaseToken, "failed", nowMs);

/** Null when outbound review-alert email is not fully configured. */
export function alertEmailRoute(env: ReviewAlertEnv): ReviewAlertRoute | null {
  const from = setting(env.EMAIL_FROM);
  const to = setting(env.OPERATOR_ALERT_EMAIL);
  if (env.EMAIL === undefined || from === null || to === null || !to.includes("@")) return null;
  return { mailer: env.EMAIL, from, to };
}

/** Sends a plain-text operator alert containing no `reconcileKey`. Fails with the error's name. */
export const sendReviewAlertEmail = (
  route: ReviewAlertRoute,
  alert: ReviewAlert,
): Effect.Effect<unknown, string> =>
  Effect.tryPromise({
    try: () =>
      route.mailer.send({
        from: { email: route.from, name: "Open GBR" },
        to: route.to,
        subject: "Open GBR order needs operator review",
        text: [
          "An order exhausted recovery retries and is waiting for an operator decision.",
          "",
          `Event: ${alert.eventId}`,
          `Order kind: ${alert.kind}`,
          `Error code: ${alert.errorCode}`,
          "",
          "Inspect the queue at GET /v1/operator/recovery with OPERATOR_ADMIN_TOKEN.",
        ].join("\n"),
      }),
    catch: errorName,
  });

/**
 * Handles one `tis-events` record. Envelopes for another `orgId` log and ack without
 * touching the ledger. Non-review events ack immediately. Review events decode
 * without `reconcileKey`, claim once by `eventId`, email if configured, and log once.
 */
export const handleReviewAlert = ({
  env,
  envelope,
  ledger,
  log,
}: {
  readonly env: ReviewAlertEnv;
  readonly envelope: TisEventEnvelope;
  readonly ledger: ReviewAlertLedger;
  readonly log: TisLogger;
}): Effect.Effect<void, HeraError> =>
  Effect.gen(function* () {
    if (envelope.orgId !== OPEN_GBR_DEFAULT_ORG_ID) {
      yield* log.warn("tis.review_alert_invalid", {
        eventId: envelope.id,
        reason: "org_mismatch",
      });
      return;
    }
    if (envelope.type !== NEEDS_REVIEW_EVENT_TYPE) return;

    const decoded = yield* HeraSchema.decode(NeedsReviewAlertPayload, envelope.payload).pipe(
      Effect.match({
        onFailure: () => null,
        onSuccess: (value) => value,
      }),
    );
    if (decoded === null) {
      yield* log.warn("tis.review_alert_invalid", { eventId: envelope.id });
      return;
    }

    // Explicit projection guarantees `reconcileKey` can never enter logs or email.
    const alert: ReviewAlert = {
      eventId: envelope.id,
      kind: decoded.kind,
      errorCode: decoded.errorCode,
    };

    const claim = yield* ledger.claim(alert.eventId);
    if (claim.kind === "already_sent") return;
    if (claim.kind === "in_progress") {
      return yield* HeraError.serviceUnavailable("Review alert delivery already in progress", {
        fields: { retryable: true },
        retryAfter: claim.retryAfterSeconds,
      });
    }

    const route = alertEmailRoute(env);
    if (route !== null) {
      const sent = yield* sendReviewAlertEmail(route, alert).pipe(
        Effect.match({
          onFailure: (error_name) => ({ ok: false as const, error_name }),
          onSuccess: () => ({ ok: true as const }),
        }),
      );
      if (!sent.ok) {
        yield* ledger.markFailed(alert.eventId, claim.leaseToken).pipe(Effect.ignore);
        yield* log.error("tis.review_alert_email_failed", {
          eventId: alert.eventId,
          error_name: sent.error_name,
        });
        return yield* HeraError.serviceUnavailable("Review alert email failed", {
          fields: { retryable: true },
          retryAfter: REVIEW_ALERT_EMAIL_RETRY_SECONDS,
        });
      }
    }

    const marked = yield* ledger.markSent(alert.eventId, claim.leaseToken).pipe(
      Effect.catch((error) =>
        log
          .error("tis.review_alert_mark_failed", {
            eventId: alert.eventId,
            error_name: errorName(error),
          })
          .pipe(Effect.as(true)),
      ),
    );
    if (!marked) {
      yield* log.error("tis.review_alert_mark_failed", {
        eventId: alert.eventId,
        error_name: "stale_lease",
      });
    }
    yield* log.error("tis.order_needs_review", {
      eventId: alert.eventId,
      kind: alert.kind,
      errorCode: alert.errorCode,
      emailed: route !== null,
    });
  });
