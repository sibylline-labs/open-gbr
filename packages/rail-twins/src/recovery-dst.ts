import { HeraDst, type DstContext, type DstReport, type DstSuite } from "@sibylline-labs/hera/dst";
import { allocateMultiTocRevenuePence } from "./twins.ts";

export type RecoveryDstCommand =
  | { readonly op: "buy"; readonly key: string; readonly farePence: number }
  /** The ledger's alarm, which keeps waking while an order needs it. */
  | { readonly op: "alarm" }
  | { readonly op: "resolve"; readonly key: string; readonly action: "safe_retry" | "agreed_refund" };

export const RECOVERY_NEGATIVE_MUTANTS = [
  "repeat-buys-again",
  "settles-on-stale-status",
  "refund-reverses-only",
  "refund-keeps-the-seat",
  "counts-after-the-attempt",
  "cut-off-orders-unwatched",
] as const;

export type RecoveryNegativeMutant = (typeof RECOVERY_NEGATIVE_MUTANTS)[number];
export type RecoveryMutantMode = "none" | RecoveryNegativeMutant;

type Status = "pending" | "reconciling" | "issued" | "needs_review" | "resolved_retry" | "resolved_refund" | "refused";

interface Order {
  readonly status: Status;
  readonly farePence: number;
  readonly attempts: number;
  /** The rail still has something of an order that will never be a ticket. */
  readonly owesRail: boolean;
}

interface Line {
  readonly account: string;
  readonly side: "debit" | "credit";
  readonly pence: number;
}

/** Lost in a crash, as a Durable Object's memory is. */
interface Memory {
  readonly inFlight: Set<string>;
}

/** Few enough seats that some orders get a clear no. */
const SEATS = 3;
const ORDERS = 4;
const MAX_ATTEMPTS = 3;
const SHARES = [
  { tocCode: "GW", weight: 2 },
  { tocCode: "XC", weight: 1 },
] as const;
const WAKE_MS = 5_000;
/** The alarm rests once nothing has needed it for this many wakes. Every delivery has arrived by then. */
const QUIET_WAKES = 60;

const orderKey = (key: string): string => `order:${key}`;
const saleLines = (farePence: number): readonly Line[] => [
  { account: "passenger:cash", side: "debit", pence: farePence },
  ...allocateMultiTocRevenuePence(farePence, SHARES).map(({ tocCode, pence }) => ({
    account: `toc:${tocCode}:revenue`,
    side: "credit" as const,
    pence,
  })),
];
const reversed = (lines: readonly Line[]): readonly Line[] =>
  lines.map((line) => ({ ...line, side: line.side === "debit" ? "credit" : "debit" }));

/**
 * Sales whose rail call may give no clear answer, tried again by the ledger's alarm and then settled by operators who may
 * disagree, over two nodes: `main` is the ticketing ledger and `rail` holds the seats. Under crashes, duplicates, lost
 * replies and reordering: an order ends in one ticket or one refund, its postings come to the fare or to nothing, and once
 * all deliveries finish no order is left open and no closed one keeps a seat.
 */
export function makeRecoveryDstSuite(options?: { readonly mutant?: RecoveryMutantMode }): DstSuite<RecoveryDstCommand, Memory, string> {
  const mutant: RecoveryMutantMode = options?.mutant ?? "none";
  const name = "open-gbr.order-recovery-value-conservation";

  return {
    name: mutant === "none" ? name : `${name}:${mutant}`,
    boot: () => ({ inFlight: new Set() }),
    generate: (random) => {
      const commands: Array<{ readonly actor: string; readonly message: RecoveryDstCommand }> = [
        { actor: "alarm", message: { op: "alarm" } },
      ];
      for (let i = 0; i < ORDERS; i++) {
        const buy = { op: "buy", key: `K${i}`, farePence: random.pick([499, 1001, 2455, 7777]) } as const;
        commands.push({ actor: `passenger-${i}`, message: buy });
        if (random.chance(0.6)) commands.push({ actor: `passenger-${i}`, message: buy });
      }
      for (let i = 0; i < ORDERS * 2; i++) {
        const action = random.chance(0.5) ? "safe_retry" : "agreed_refund";
        commands.push({ actor: `operator-${i % 2}`, message: { op: "resolve", key: `K${i % ORDERS}`, action } });
      }
      return commands;
    },
    handle: function* (ctx: DstContext<Memory>, msg: RecoveryDstCommand) {
      const db = ctx.storage;
      const rail = ctx.peer("rail").storage;
      const { inFlight } = ctx.memory;
      const read = (key: string) => db.get<Order>(orderKey(key));
      const write = (key: string, change: Partial<Order>) => {
        const order = read(key);
        if (order) db.put(orderKey(key), { ...order, ...change } satisfies Order);
      };
      const tickets = (key: string) => db.list<number>(`ticket:${key}:`).length;

      /** One attempt at the rail and the commit. Writes nothing of its own unless it ends in a ticket. */
      function* attempt(key: string, from: Status, to: Status) {
        const hold = `hold:${key}`;
        if (!rail.get<boolean>(hold)) {
          if (rail.list<boolean>("hold:").filter(([, held]) => held).length >= SEATS) return "no";
          rail.put(hold, true);
        }
        yield;
        if (ctx.random.chance(0.4)) return "unclear";
        yield;
        const order = read(key);
        if (!order) return "moved";
        // Deliberate bugs in the mutants: a ticket is written whatever has become of the order.
        const guarded = mutant !== "settles-on-stale-status" && mutant !== "repeat-buys-again";
        if (guarded && order.status !== from) return "moved";
        const ticket = `${key}:${ctx.step}-${ctx.attempt}-${ctx.now()}`;
        db.put(`ticket:${ticket}`, order.farePence);
        db.put(`posting:${key}:sale:${ticket}`, saleLines(order.farePence));
        write(key, { status: to, owesRail: false });
        return "issued";
      }

      function* giveBack(key: string) {
        yield;
        // The rail sometimes will not take it back yet, and the alarm asks again.
        if (ctx.random.chance(0.2)) return false;
        if (tickets(key) === 0) rail.put(`hold:${key}`, false);
        return true;
      }

      if (msg.op === "buy") {
        const { key, farePence } = msg;
        if (mutant !== "repeat-buys-again") {
          if (inFlight.has(key)) return "reconciling";
          const held = read(key);
          if (held && held.status !== "refused") return held.status;
          if (held?.owesRail) return "previous-attempt-closing";
        }
        inFlight.add(key);
        try {
          db.put(orderKey(key), { status: "pending", farePence, attempts: 0, owesRail: false } satisfies Order);
          db.put(`started:${key}`, 0);
          yield;
          const end = yield* attempt(key, "pending", "issued");
          if (end === "unclear" && read(key)?.status === "pending") write(key, { status: "reconciling" });
          if (end === "no") {
            const done = yield* giveBack(key);
            if (read(key)?.status === "pending") write(key, { status: "refused", owesRail: !done });
          }
          return end;
        } finally {
          inFlight.delete(key);
        }
      }

      if (msg.op === "alarm") {
        for (let quiet = 0; quiet < QUIET_WAKES; quiet++) {
          for (const [stored] of db.list<Order>("order:")) {
            const key = stored.slice("order:".length);
            const order = read(key);
            if (!order || inFlight.has(key)) continue;
            const open = order.status === "reconciling" || (order.status === "pending" && mutant !== "cut-off-orders-unwatched");
            if (!open && !order.owesRail) continue;
            quiet = 0;
            inFlight.add(key);
            try {
              if (!open) {
                if (yield* giveBack(key)) write(key, { owesRail: false });
                continue;
              }
              if (order.attempts >= MAX_ATTEMPTS) {
                write(key, { status: "needs_review" });
                continue;
              }
              // Deliberate bug in the mutant: an attempt that kills the ledger is never counted.
              const counted = mutant === "counts-after-the-attempt" ? order.attempts : order.attempts + 1;
              write(key, { status: "reconciling", attempts: counted });
              db.put(`started:${key}`, (db.get<number>(`started:${key}`) ?? 0) + 1);
              const end = yield* attempt(key, "reconciling", "issued");
              if (end !== "issued") write(key, { attempts: order.attempts + 1 });
            } finally {
              inFlight.delete(key);
            }
          }
          yield WAKE_MS;
        }
        return "rested";
      }

      // op === "resolve": an operator who watches the queue for this order.
      const { key, action } = msg;
      const to = action === "safe_retry" ? "resolved_retry" : "resolved_refund";
      for (let looks = 0; read(key)?.status !== "needs_review" || inFlight.has(key); looks++) {
        if (looks >= QUIET_WAKES / 2) return "not-in-review";
        yield WAKE_MS;
      }
      // Deliberate bug in the mutant: two operators may work on one order at once.
      const claims = mutant !== "settles-on-stale-status";
      if (claims) inFlight.add(key);
      try {
        if (action === "safe_retry") return yield* attempt(key, "needs_review", to);
        yield;
        const order = read(key);
        if (!order || (claims && order.status !== "needs_review")) return "moved";
        const sale = saleLines(order.farePence);
        // Deliberate bug in the mutant: nothing was posted for this order, so a reversal alone takes money never given.
        db.put(`posting:${key}:refund`, mutant === "refund-reverses-only" ? reversed(sale) : [...sale, ...reversed(sale)]);
        db.put(`refund:${key}`, true);
        write(key, { status: to, owesRail: mutant !== "refund-keeps-the-seat" });
        return to;
      } finally {
        if (claims) inFlight.delete(key);
      }
    },
    invariants: {
      "one-order-one-ending": (world) => {
        const db = world.node().storage;
        for (const [stored] of db.list<Order>("order:")) {
          const key = stored.slice("order:".length);
          const tickets = db.list<number>(`ticket:${key}:`).length;
          if (tickets > 1) return `${key} has ${tickets} tickets`;
          if (tickets === 1 && db.get<boolean>(`refund:${key}`)) return `${key} has a ticket and a refund`;
        }
        return true;
      },
      "postings-come-to-the-fare-or-nothing": (world) => {
        const db = world.node().storage;
        for (const [stored, { farePence }] of db.list<Order>("order:")) {
          const key = stored.slice("order:".length);
          let [all, cash] = [0, 0];
          for (const { account, side, pence } of db.list<readonly Line[]>(`posting:${key}:`).flatMap(([, lines]) => lines)) {
            if (!Number.isSafeInteger(pence) || pence <= 0) return `${key} has a line of ${pence}p`;
            const signed = side === "debit" ? pence : -pence;
            all += signed;
            if (account === "passenger:cash") cash += signed;
          }
          const owed = db.list<number>(`ticket:${key}:`).length * farePence;
          if (all !== 0) return `${key} is out of balance by ${all}p`;
          if (cash !== owed) return `${key} took ${cash}p for ${owed}p of tickets`;
        }
        return true;
      },
      "tickets-keep-their-seat": (world) => {
        for (const [stored] of world.node().storage.list<number>("ticket:")) {
          const key = stored.split(":")[1];
          if (!world.node("rail").storage.get<boolean>(`hold:${key}`)) return `${stored} holds no seat`;
        }
        return true;
      },
      "three-tries-at-most": (world) => {
        for (const [stored, tries] of world.node().storage.list<number>("started:")) {
          if (tries > MAX_ATTEMPTS) return `${stored} was tried ${tries} times`;
        }
        return true;
      },
    },
    settled: {
      "no-order-is-left-open": (world) => {
        for (const [stored, { status }] of world.node().storage.list<Order>("order:")) {
          if (status === "pending" || status === "reconciling") return `${stored} is still ${status}`;
        }
        return true;
      },
      "closed-orders-hold-nothing": (world) => {
        for (const [stored, { status }] of world.node().storage.list<Order>("order:")) {
          const held = world.node("rail").storage.get<boolean>(`hold:${stored.slice("order:".length)}`);
          if (held && (status === "refused" || status === "resolved_refund")) return `${stored} is ${status} and has a seat`;
        }
        return true;
      },
    },
  };
}

export function runRecoveryDst(options?: {
  readonly startSeed?: number;
  readonly count?: number;
  readonly mutant?: RecoveryMutantMode;
}): DstReport<RecoveryDstCommand> {
  return HeraDst.run(makeRecoveryDstSuite(options?.mutant === undefined ? undefined : { mutant: options.mutant }), {
    seeds: { start: options?.startSeed ?? 1, count: options?.count ?? 1_000 },
  });
}
