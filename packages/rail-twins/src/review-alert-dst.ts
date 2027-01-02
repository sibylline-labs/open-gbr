/**
 * Deterministic simulation of the `tis_review_alerts` deduplication state machine:
 * duplicate queue deliveries, transient send failures, and stale `sending` lease expiry.
 */
import { HeraDst, type DstContext, type DstReport, type DstSuite } from "@sibylline-labs/hera/dst";

export interface ReviewAlertDstCommand {
  readonly op: "deliver";
  readonly eventId: string;
  readonly emailFails: boolean;
}

interface AlertRow {
  readonly status: "sending" | "failed" | "sent";
  readonly updatedAt: number;
}

const LEASE_MS = 60_000;
const EVENTS = ["evt-1", "evt-2", "evt-3"] as const;

export function makeReviewAlertDstSuite(): DstSuite<ReviewAlertDstCommand, Record<never, never>, string> {
  return {
    name: "open-gbr.review-alert-once-per-event",
    boot: () => ({}),
    generate: (random) => {
      const commands: Array<{ readonly actor: string; readonly message: ReviewAlertDstCommand }> = [];
      for (let i = 0; i < 12; i++) {
        const eventId = random.pick([...EVENTS]);
        commands.push({ actor: `queue-${i % 2}`, message: { op: "deliver", eventId, emailFails: random.chance(0.35) } });
        if (random.chance(0.4)) commands.push({ actor: "queue-dup", message: { op: "deliver", eventId, emailFails: false } });
      }
      return commands;
    },
    handle: function* (ctx: DstContext<Record<never, never>>, msg: ReviewAlertDstCommand) {
      const db = ctx.storage;
      const now = ctx.now();
      const key = `alert:${msg.eventId}`;
      const held = db.get<AlertRow>(key);
      if (held?.status === "sent") return "already_sent";
      if (held?.status === "sending" && now - held.updatedAt < LEASE_MS) return "in_progress";

      db.put(key, { status: "sending", updatedAt: now } satisfies AlertRow);
      yield;

      if (msg.emailFails) {
        const current = db.get<AlertRow>(key);
        if (current?.status === "sending") db.put(key, { status: "failed", updatedAt: now } satisfies AlertRow);
        return "failed";
      }

      const current = db.get<AlertRow>(key);
      if (current?.status !== "sending") return "already_handled";
      db.put(key, { status: "sent", updatedAt: now } satisfies AlertRow);
      const sentKey = `sent:${msg.eventId}`;
      db.put(sentKey, (db.get<number>(sentKey) ?? 0) + 1);
      return "sent";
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
          const count = db.get<number>(`sent:${eventId}`) ?? 0;
          if (row.status === "sent" && count !== 1) return `${eventId} is sent with count ${count}`;
          if (row.status !== "sent" && count !== 0) return `${eventId} is ${row.status} with count ${count}`;
        }
        return true;
      },
    },
  };
}

export function runReviewAlertDst(options?: {
  readonly startSeed?: number;
  readonly count?: number;
}): DstReport<ReviewAlertDstCommand> {
  return HeraDst.run(makeReviewAlertDstSuite(), {
    seeds: { start: options?.startSeed ?? 1, count: options?.count ?? 1_000 },
  });
}
