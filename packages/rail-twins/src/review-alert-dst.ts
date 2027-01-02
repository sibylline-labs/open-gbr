/**
 * Deterministic simulation of the `tis_review_alerts` deduplication state machine:
 * duplicate queue deliveries, transient send failures, slow failing senders exceeding
 * the lease window, fenced `fail`/`markSent` transitions, and delayed queue retries.
 */
import { HeraDst, type DstContext, type DstReport, type DstSuite } from "@sibylline-labs/hera/dst";

export const REVIEW_ALERT_NEGATIVE_MUTANTS = [
  "skip-sent-dedupe",
  "unfenced-fail-clobbers-lease",
  "immediate-retry-hot-loop",
  "ignore-stale-lease",
] as const;

export type ReviewAlertNegativeMutant = (typeof REVIEW_ALERT_NEGATIVE_MUTANTS)[number];
export type ReviewAlertMutantMode = "none" | ReviewAlertNegativeMutant;

export type ReviewAlertDstCommand =
  | {
      readonly op: "deliver";
      readonly eventId: string;
      readonly emailFails: boolean;
      readonly slowFail: boolean;
    }
  | {
      /** Queue redelivery loop that keeps retrying an unsettled event within `MAX_RETRIES`. */
      readonly op: "settle";
      readonly eventId: string;
    };

interface AlertRow {
  readonly status: "sending" | "failed" | "sent";
  readonly leaseToken: number;
  readonly updatedAt: number;
}

const LEASE_MS = 60_000;
const EMAIL_RETRY_MS = 30_000;
const MAX_RETRIES = 3;
const EVENTS = ["evt-1", "evt-2", "evt-3"] as const;

const alertKey = (eventId: string): string => `alert:${eventId}`;
const sentKey = (eventId: string): string => `sent:${eventId}`;
const expectedKey = (eventId: string): string => `expected:${eventId}`;

export interface ReviewAlertDstOptions {
  readonly mutant?: ReviewAlertMutantMode;
  readonly onStaleLeaseReclaim?: () => void;
}

export function makeReviewAlertDstSuite(
  options?: ReviewAlertDstOptions,
): DstSuite<ReviewAlertDstCommand, Record<never, never>, string> {
  const mutant: ReviewAlertMutantMode = options?.mutant ?? "none";
  const name = "open-gbr.review-alert-once-per-event";

  return {
    name: mutant === "none" ? name : `${name}:${mutant}`,
    // Excludes `clock-skew`: a +60s NTP jump during a healthy send violates lease exclusivity
    // for any sink without idempotency keys. Slow failures explicitly sleep past `LEASE_MS`.
    faults: { kinds: ["delay", "reorder", "duplicate", "timeout-after-mutation", "crash"] },
    boot: () => ({}),
    generate: (random) => {
      const commands: Array<{ readonly actor: string; readonly message: ReviewAlertDstCommand }> = [];
      for (const eventId of EVENTS) {
        const emailFails = random.chance(0.45);
        const slowFail = emailFails && random.chance(0.6);
        commands.push({
          actor: "queue-primary",
          message: { op: "deliver", eventId, emailFails, slowFail },
        });
        if (random.chance(0.55)) {
          commands.push({
            actor: "queue-dup",
            message: { op: "deliver", eventId, emailFails: random.chance(0.25), slowFail: false },
          });
        }
        commands.push({
          actor: "queue-retry",
          message: { op: "settle", eventId },
        });
      }
      return commands;
    },
    handle: function* (ctx: DstContext<Record<never, never>>, msg: ReviewAlertDstCommand) {
      const db = ctx.storage;

      const attemptOnce = function* (
        eventId: string,
        emailFails: boolean,
        slowFail: boolean,
      ): Generator<number | undefined, { readonly kind: "already_sent" | "sent" } | { readonly kind: "in_progress" | "failed"; readonly retryAfterMs: number }, unknown> {
        db.put(expectedKey(eventId), true);
        const now = ctx.now();
        const key = alertKey(eventId);
        const held = db.get<AlertRow>(key);

        if (held?.status === "sent" && mutant !== "skip-sent-dedupe") {
          return { kind: "already_sent" };
        }
        if (held?.status === "sending") {
          const elapsedMs = now - held.updatedAt;
          if (elapsedMs < LEASE_MS) {
            const remainingMs = LEASE_MS - elapsedMs;
            const retryAfterMs =
              mutant === "immediate-retry-hot-loop"
                ? 0
                : Math.min(LEASE_MS + 1_000, Math.max(1_000, remainingMs + 1_000));
            return { kind: "in_progress", retryAfterMs };
          }
          if (mutant === "ignore-stale-lease") {
            return { kind: "in_progress", retryAfterMs: LEASE_MS + 1_000 };
          }
          options?.onStaleLeaseReclaim?.();
          db.put("meta:stale_reclaims", (db.get<number>("meta:stale_reclaims") ?? 0) + 1);
        }

        const leaseToken = (held?.leaseToken ?? 0) + 1;
        db.put(key, { status: "sending", leaseToken, updatedAt: now } satisfies AlertRow);

        if (emailFails) {
          if (slowFail) {
            // Simulate a slow SMTP timeout exceeding the lease window so a retry reclaims it.
            yield LEASE_MS + 1_500;
          } else {
            yield;
          }
          const current = db.get<AlertRow>(key);
          const ownsLease =
            mutant === "unfenced-fail-clobbers-lease"
              ? current?.status === "sending"
              : current?.status === "sending" && current.leaseToken === leaseToken;
          if (ownsLease && current !== undefined) {
            db.put(key, { status: "failed", leaseToken: current.leaseToken, updatedAt: ctx.now() } satisfies AlertRow);
          }
          return {
            kind: "failed",
            retryAfterMs: mutant === "immediate-retry-hot-loop" ? 0 : EMAIL_RETRY_MS,
          };
        }

        // Send email BEFORE markSent, matching real `handleReviewAlert` ordering.
        // The small pause lets a slow-failing older lease wake up inside this active send.
        yield 500;
        const nextSent = (db.get<number>(sentKey(eventId)) ?? 0) + 1;
        db.put(sentKey(eventId), nextSent);
        const current = db.get<AlertRow>(key);
        const ownsLease = current?.status === "sending" && current.leaseToken === leaseToken;
        if (ownsLease && current !== undefined) {
          db.put(key, { status: "sent", leaseToken: current.leaseToken, updatedAt: ctx.now() } satisfies AlertRow);
        }
        return { kind: "sent" };
      };

      if (msg.op === "deliver") {
        const res = yield* attemptOnce(msg.eventId, msg.emailFails, msg.slowFail);
        return res.kind;
      }

      // op === "settle": models Cloudflare Queue redelivery up to `MAX_RETRIES`.
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        const res = yield* attemptOnce(msg.eventId, false, false);
        if (res.kind === "sent" || res.kind === "already_sent") return res.kind;
        if (attempt < MAX_RETRIES && (res.kind === "in_progress" || res.kind === "failed")) {
          yield res.retryAfterMs;
        }
      }
      return "dlq";
    },
    invariants: {
      "each-event-alerts-at-most-once": (world) => {
        for (const [key, count] of world.node().storage.list<number>("sent:")) {
          if (count > 1) return `${key} alerted ${count} times`;
        }
        return true;
      },
      "sent-events-match-sent-rows": (world) => {
        const db = world.node().storage;
        for (const [key, row] of db.list<AlertRow>("alert:")) {
          const eventId = key.slice("alert:".length);
          const count = db.get<number>(sentKey(eventId)) ?? 0;
          if (row.status === "sent" && count !== 1) return `${eventId} is sent with count ${count}`;
          if (row.status !== "sent" && count !== 0) return `${eventId} is ${row.status} with count ${count}`;
        }
        return true;
      },
    },
    settled: {
      "no-event-stranded": (world) => {
        const db = world.node().storage;
        for (const [key] of db.list<boolean>("expected:")) {
          const eventId = key.slice("expected:".length);
          const row = db.get<AlertRow>(alertKey(eventId));
          const count = db.get<number>(sentKey(eventId)) ?? 0;
          if (row?.status !== "sent" || count !== 1) {
            return `${eventId} stranded in ${row?.status ?? "missing"} with sent=${count}`;
          }
        }
        return true;
      },
    },
  };
}

export function runReviewAlertDst(options?: {
  readonly startSeed?: number;
  readonly count?: number;
  readonly mutant?: ReviewAlertMutantMode;
  readonly onStaleLeaseReclaim?: () => void;
}): DstReport<ReviewAlertDstCommand> {
  return HeraDst.run(
    makeReviewAlertDstSuite({
      ...(options?.mutant === undefined ? {} : { mutant: options.mutant }),
      ...(options?.onStaleLeaseReclaim === undefined ? {} : { onStaleLeaseReclaim: options.onStaleLeaseReclaim }),
    }),
    {
      seeds: { start: options?.startSeed ?? 1, count: options?.count ?? 1_000 },
    },
  );
}
