import { HeraDst, type DstContext, type DstReport, type DstSuite } from "@sibylline-labs/hera/dst";

export type Rars2Command =
  | { readonly op: "reserve"; readonly holdId: string; readonly seats: number }
  | { readonly op: "release"; readonly holdId: string };

export interface Rars2Reply {
  readonly accepted: boolean;
  readonly remaining: number;
}

export const RARS2_NEGATIVE_MUTANTS = [
  "check-then-yield-race",
  "missing-idempotency-key",
  "double-release-underflow",
] as const;

export type Rars2NegativeMutant = (typeof RARS2_NEGATIVE_MUTANTS)[number];
export type Rars2MutantMode = "none" | Rars2NegativeMutant;

export interface Rars2DstOptions {
  readonly mutant?: Rars2MutantMode;
  readonly commandCount?: number;
}

interface HoldRecord {
  readonly seats: number;
  readonly active: boolean;
}

/**
 * Deterministic RARS2 seat-quota twin suite for `@sibylline-labs/hera/dst`:
 * proves that under crashes, duplicate deliveries, reordered retries, and timeouts after
 * mutation, allocated seats NEVER exceed `capacity` and idempotent retries never double-count.
 *
 * Pass `{ mutant }` to run deliberate broken variants proving every invariant catches real bugs.
 */
export function makeRars2QuotaDstSuite(
  capacity: number,
  options?: Rars2DstOptions,
): DstSuite<Rars2Command, undefined, Rars2Reply> {
  const mutant: Rars2MutantMode = options?.mutant ?? "none";
  const count = options?.commandCount ?? 24;

  return {
    name: mutant === "none" ? "open-gbr.rars2-seat-quota-no-oversell" : `open-gbr.rars2-seat-quota-no-oversell:${mutant}`,
    boot: () => undefined,
    generate: (random) => {
      const holdIds: string[] = [];
      const commands = [];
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
        if (mutant !== "missing-idempotency-key" && existing) {
          return { accepted: existing.active, remaining: capacity - used };
        }
        if (used + msg.seats > capacity) {
          return { accepted: false, remaining: capacity - used };
        }

        if (mutant === "check-then-yield-race") {
          // Deliberate bug: yields after quota check, allowing concurrent reserves to oversell.
          yield;
          const currentUsed = ctx.storage.get<number>("used") ?? 0;
          const nextUsed = currentUsed + msg.seats;
          ctx.storage.put("used", nextUsed);
          ctx.storage.put(key, { seats: msg.seats, active: true } satisfies HoldRecord);
          return { accepted: true, remaining: capacity - nextUsed };
        }

        // Atomic commit before yielding so a crash after yield never corrupts quota state.
        used += msg.seats;
        ctx.storage.put("used", used);
        ctx.storage.put(key, { seats: msg.seats, active: true } satisfies HoldRecord);
        yield;
        return { accepted: true, remaining: capacity - used };
      }

      if (!existing) {
        return { accepted: false, remaining: capacity - used };
      }
      if (mutant !== "double-release-underflow" && !existing.active) {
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

export function runRars2QuotaDst(options?: {
  readonly capacity?: number;
  readonly startSeed?: number;
  readonly count?: number;
  readonly mutant?: Rars2MutantMode;
}): DstReport<Rars2Command> {
  const capacity = options?.capacity ?? 8;
  const start = options?.startSeed ?? 1;
  const count = options?.count ?? 1_000;
  return HeraDst.run(
    makeRars2QuotaDstSuite(capacity, options?.mutant !== undefined ? { mutant: options.mutant } : undefined),
    { seeds: { start, count } },
  );
}
