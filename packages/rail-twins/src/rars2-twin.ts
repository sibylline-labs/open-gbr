import type { DstContext, DstSuite } from "@sibylline-labs/hera/testing/dst";

export type Rars2Command =
  | { readonly op: "reserve"; readonly holdId: string; readonly seats: number }
  | { readonly op: "release"; readonly holdId: string };

export interface Rars2Reply {
  readonly accepted: boolean;
  readonly remaining: number;
}

interface HoldRecord {
  readonly seats: number;
  readonly active: boolean;
}

/**
 * Deterministic RARS2 seat-quota twin suite for `@sibylline-labs/hera/testing/dst`:
 * proves that under crashes, duplicate deliveries, reordered retries, and timeouts after
 * mutation, allocated seats NEVER exceed `capacity` and idempotent retries never double-count.
 */
export function makeRars2QuotaDstSuite(capacity: number): DstSuite<Rars2Command, undefined, Rars2Reply> {
  return {
    name: "open-gbr.rars2-seat-quota-no-oversell",
    boot: () => undefined,
    generate: (random) => {
      const holdIds: string[] = [];
      const commands = [];
      const count = 24;
      for (let i = 0; i < count; i++) {
        const doRelease = holdIds.length > 0 && random.chance(0.3);
        if (doRelease) {
          const holdId = random.pick(holdIds);
          commands.push({ actor: `passenger-${i % 5}`, message: { op: "release", holdId } as const });
        } else {
          const holdId = `hold-${i}`;
          holdIds.push(holdId);
          commands.push({
            actor: `passenger-${i % 5}`,
            message: { op: "reserve", holdId, seats: random.int(1, 3) } as const,
          });
        }
      }
      return commands;
    },
    handle: function* (ctx: DstContext<undefined>, msg: Rars2Command) {
      const key = `hold:${msg.holdId}`;
      const existing = ctx.storage.get<HoldRecord>(key);
      let used = ctx.storage.get<number>("used") ?? 0;

      if (msg.op === "reserve") {
        if (existing) {
          return { accepted: existing.active, remaining: capacity - used };
        }
        if (used + msg.seats > capacity) {
          return { accepted: false, remaining: capacity - used };
        }
        // Atomic commit before yielding so a crash after yield never corrupts quota state.
        used += msg.seats;
        ctx.storage.put("used", used);
        ctx.storage.put(key, { seats: msg.seats, active: true } satisfies HoldRecord);
        yield;
        return { accepted: true, remaining: capacity - used };
      }

      if (!existing || !existing.active) {
        return { accepted: false, remaining: capacity - used };
      }
      used -= existing.seats;
      ctx.storage.put("used", used);
      ctx.storage.put(key, { seats: existing.seats, active: false } satisfies HoldRecord);
      yield;
      return { accepted: true, remaining: capacity - used };
    },
    invariants: {
      "allocated-seats-never-exceed-capacity": (world) => {
        const storage = world.node().storage;
        const used = storage.get<number>("used") ?? 0;
        const activeSum = storage
          .list<HoldRecord>("hold:")
          .map(([, r]) => r)
          .filter((r) => r.active)
          .reduce((acc, r) => acc + r.seats, 0);
        if (used < 0 || used > capacity) {
          return `used=${used} outside [0, ${capacity}]`;
        }
        if (used !== activeSum) {
          return `used=${used} diverged from sum(active holds)=${activeSum}`;
        }
        return true;
      },
    },
  };
}
