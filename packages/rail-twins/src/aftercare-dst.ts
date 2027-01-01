import { HeraDst, type DstContext, type DstReport, type DstSuite } from "@sibylline-labs/hera/dst";
import { allocateMultiTocRevenuePence, type TocRevenueAllocation } from "./twins.ts";

export type AftercareDstCommand =
  | { readonly op: "issue"; readonly ticketId: string; readonly farePence: number }
  | { readonly op: "delay-repay"; readonly claimId: string; readonly ticketId: string; readonly pence: number }
  | {
      readonly op: "refund";
      readonly refundKey: string;
      readonly ticketId: string;
      readonly usedLegPence: number;
      readonly feePence: number;
    }
  | {
      readonly op: "change";
      readonly changeKey: string;
      readonly ticketId: string;
      readonly newTicketId: string;
      readonly newFarePence: number;
      readonly feePence: number;
      /** Two changes sometimes name the same one. */
      readonly holdId: string;
      /** The new ticket is collected at a station. */
      readonly tod: boolean;
    };

export interface AftercareDstReply {
  readonly accepted: boolean;
  readonly reason: string;
}

export const AFTERCARE_NEGATIVE_MUTANTS = [
  "refund-ignores-delay-repay",
  "void-ticket-still-pays",
  "release-before-reserve",
  "change-skips-recheck",
  "refund-drops-fee-line",
  "forget-old-hold",
  "two-tickets-one-hold",
  "change-claims-nothing",
  "give-back-unasked",
  "reuse-cancelled-reference",
] as const;

export type AftercareNegativeMutant = (typeof AFTERCARE_NEGATIVE_MUTANTS)[number];
export type AftercareMutantMode = "none" | AftercareNegativeMutant;

interface Ticket {
  readonly farePence: number;
  readonly status: "issued" | "partially_refunded" | "refunded" | "exchanged";
  readonly allocations: readonly TocRevenueAllocation[];
  readonly delayRepaidPence: number;
  readonly refundedPence: number;
  /** What had been paid on the ticket when it stopped being valid. */
  readonly paidWhenVoided: number | null;
  readonly holdId: string;
  /** The key its station collection reference was issued under. */
  readonly todKey: string | null;
}

/** Lost in a crash, as a Durable Object's memory is. */
interface Memory {
  readonly inFlight: Set<string>;
}

interface Line {
  readonly account: string;
  readonly side: "debit" | "credit";
  readonly pence: number;
}

/** Few enough seats that changes are often refused. */
const SEATS = 4;
const SHARES = [
  { tocCode: "GW", weight: 3 },
  { tocCode: "XC", weight: 2 },
  { tocCode: "AW", weight: 2 },
] as const;

const paidOn = (ticket: Ticket): number => ticket.delayRepaidPence + ticket.refundedPence;
const allocate = (pence: number, shares: readonly TocRevenueAllocation[]): readonly TocRevenueAllocation[] =>
  allocateMultiTocRevenuePence(
    pence,
    shares.filter((s) => s.pence > 0).map((s) => ({ tocCode: s.tocCode, weight: s.pence })),
  ).filter((s) => s.pence > 0);
const revenue = (side: Line["side"], split: readonly TocRevenueAllocation[]): Line[] =>
  split.map(({ tocCode, pence }) => ({ account: `toc:${tocCode}:revenue`, side, pence }));
const ticketKey = (id: string): string => `ticket:${id}`;
const refuse = (reason: string): AftercareDstReply => ({ accepted: false, reason });
const nonZero = (lines: readonly Line[]): readonly Line[] => lines.filter(({ pence }) => pence > 0);

/**
 * Refunds, changes and Delay Repay racing on the same tickets, over two nodes: `main` is the ticketing
 * ledger and `rail` holds the RARS2 seats and the RSP hotlist. Under crashes, duplicates and reordering:
 * no ticket pays back more than its fare, every posting balances, a valid ticket always keeps its seat,
 * no two tickets share a seat hold, a valid ticket's collection reference works, and once all deliveries
 * finish nothing is held for a dead ticket.
 */
export function makeAftercareDstSuite(options?: {
  readonly mutant?: AftercareMutantMode;
  readonly operationCount?: number;
}): DstSuite<AftercareDstCommand, Memory, AftercareDstReply> {
  const mutant: AftercareMutantMode = options?.mutant ?? "none";
  const operationCount = options?.operationCount ?? 18;
  const name = "open-gbr.aftercare-payout-and-seat-conservation";

  return {
    name: mutant === "none" ? name : `${name}:${mutant}`,
    boot: () => ({ inFlight: new Set() }),
    generate: (random) => {
      const fares = [499, 1001, 2455, 4101, 7777];
      const commands: Array<{ readonly actor: string; readonly message: AftercareDstCommand }> = [];
      const ticketIds: string[] = [];
      for (let i = 0; i < 3; i++) {
        ticketIds.push(`T${i}`);
        commands.push({ actor: "sales", message: { op: "issue", ticketId: `T${i}`, farePence: random.pick(fares) } });
      }
      for (let i = 0; i < operationCount; i++) {
        const ticketId = random.pick(ticketIds);
        const feePence = random.pick([0, 500, 1000]);
        const roll = random.int(0, 9);
        if (roll < 3) {
          const pence = random.pick([125, 613, 2051, 7777]);
          commands.push({ actor: "darwin", message: { op: "delay-repay", claimId: `dr${i}`, ticketId, pence } });
        } else if (roll < 5) {
          const usedLegPence = random.chance(0.3) ? 250 : 0;
          commands.push({
            actor: `passenger-${i % 3}`,
            message: { op: "refund", refundKey: `rf${i}`, ticketId, usedLegPence, feePence },
          });
        } else {
          const newTicketId = `C${i}`;
          ticketIds.push(newTicketId);
          commands.push({
            actor: `passenger-${i % 3}`,
            message: {
              op: "change",
              changeKey: `ch${i}`,
              ticketId,
              newTicketId,
              newFarePence: random.pick(fares),
              feePence,
              holdId: random.chance(0.5) ? "shared" : newTicketId,
              tod: random.chance(0.5),
            },
          });
        }
      }
      return commands;
    },
    handle: function* (ctx: DstContext<Memory>, msg: AftercareDstCommand) {
      const db = ctx.storage;
      const rail = ctx.peer("rail").storage;
      const heldSeats = () => rail.list<boolean>("hold:").filter(([, active]) => active).length;

      /** The rail calls a dead ticket still owes. Each may run twice. */
      const settleVoid = (id: string) => {
        rail.put(`hotlist:${id}`, true);
        const dead = db.get<Ticket>(ticketKey(id));
        if (!dead) return;
        if (mutant !== "forget-old-hold") rail.put(`hold:${dead.holdId}`, false);
        if (dead.todKey !== null) rail.put(`collection:${dead.todKey}`, "cancelled");
      };

      if (msg.op === "issue") {
        if (db.get<Ticket>(ticketKey(msg.ticketId))) return { accepted: true, reason: "replayed" };
        const allocations = allocateMultiTocRevenuePence(msg.farePence, SHARES);
        rail.put(`hold:${msg.ticketId}`, true);
        db.put(ticketKey(msg.ticketId), {
          farePence: msg.farePence,
          status: "issued",
          allocations,
          delayRepaidPence: 0,
          refundedPence: 0,
          paidWhenVoided: null,
          holdId: msg.ticketId,
          todKey: null,
        } satisfies Ticket);
        db.put(`posting:sale:${msg.ticketId}`, [
          { account: "passenger:cash", side: "debit", pence: msg.farePence },
          ...revenue("credit", allocations),
        ] satisfies Line[]);
        yield;
        return { accepted: true, reason: "issued" };
      }

      const ticket = db.get<Ticket>(ticketKey(msg.ticketId));

      if (msg.op === "delay-repay") {
        if (db.get<readonly Line[]>(`posting:${msg.claimId}`)) return { accepted: true, reason: "replayed" };
        if (!ticket) return refuse("ticket-not-found");
        if (ticket.status !== "issued" && mutant !== "void-ticket-still-pays") return refuse("ticket-not-issued");
        const pence = Math.min(msg.pence, ticket.farePence - paidOn(ticket));
        if (pence <= 0) return refuse("already-paid-in-full");
        db.put(ticketKey(msg.ticketId), { ...ticket, delayRepaidPence: ticket.delayRepaidPence + pence } satisfies Ticket);
        db.put(`posting:${msg.claimId}`, [
          { account: "toc:GW:delay-repay", side: "debit", pence },
          { account: "passenger:cash", side: "credit", pence },
        ] satisfies Line[]);
        yield;
        return { accepted: true, reason: "paid" };
      }

      if (msg.op === "refund") {
        if (!db.get<readonly Line[]>(`posting:${msg.refundKey}`)) {
          if (!ticket) return refuse("ticket-not-found");
          if (ticket.status !== "issued") return refuse("ticket-not-issued");
          const unused = Math.max(0, ticket.farePence - msg.usedLegPence);
          const gross =
            // Deliberate bug: forgets the Delay Repay already paid.
            mutant === "refund-ignores-delay-repay" ? unused : Math.min(unused, ticket.farePence - paidOn(ticket));
          const net = gross - msg.feePence;
          if (net <= 0) return refuse("nothing-to-refund");
          db.put(ticketKey(msg.ticketId), {
            ...ticket,
            status: msg.usedLegPence > 0 ? "partially_refunded" : "refunded",
            refundedPence: gross,
            paidWhenVoided: paidOn(ticket) + gross,
          } satisfies Ticket);
          db.put(
            `posting:${msg.refundKey}`,
            nonZero([
              ...revenue("debit", allocate(gross, ticket.allocations)),
              { account: "passenger:cash", side: "credit", pence: net },
              // Deliberate bug: the fee leaves the books.
              { account: "retailer:admin-fee", side: "credit", pence: mutant === "refund-drops-fee-line" ? 0 : msg.feePence },
            ]),
          );
          yield;
        }
        settleVoid(msg.ticketId);
        yield;
        return { accepted: true, reason: "refunded" };
      }

      // op === "change"
      const posted = () => db.get<readonly Line[]>(`posting:${msg.changeKey}`) !== undefined;
      const newHold = `hold:${msg.holdId}`;
      const collection = `collection:${msg.changeKey}`;
      const holdIsSold = () => db.list<Ticket>("ticket:").some(([, { holdId }]) => holdId === msg.holdId);
      const giveBack = (reason: string) => {
        // Deliberate bug in the mutant: does not ask whether a ticket has the seat.
        if (rail.get<boolean>(newHold) && (mutant === "give-back-unasked" || !holdIsSold())) rail.put(newHold, false);
        if (rail.get<string>(collection) === "issued" && !posted()) rail.put(collection, "cancelled");
        return refuse(reason);
      };

      // Another request has this key or this hold. The caller is told so, and asks again.
      const { inFlight } = ctx.memory;
      const claims = mutant === "two-tickets-one-hold" || mutant === "change-claims-nothing" ? [] : [msg.changeKey, newHold];
      while (claims.some((claim) => inFlight.has(claim))) yield 5;
      for (const claim of claims) inFlight.add(claim);
      try {
        if (!posted()) {
          const before = db.get<Ticket>(ticketKey(msg.ticketId));
          if (!before) return refuse("ticket-not-found");
          if (before.status !== "issued") return giveBack("ticket-not-issued");
          if (paidOn(before) > 0) return giveBack("ticket-has-payouts");
          if (holdIsSold() && mutant !== "two-tickets-one-hold") return giveBack("hold-already-used");
          if (mutant === "release-before-reserve") {
            // Deliberate bug: gives up the old seat before it has a new one.
            rail.put(`hold:${before.holdId}`, false);
          }
          if (!rail.get<boolean>(newHold)) {
            if (heldSeats() >= SEATS) return refuse("quota-exhausted");
            rail.put(newHold, true);
          }

          yield;

          if (msg.tod) {
            // Deliberate bug in the mutant: takes "issued before" for an answer, though it was cancelled since.
            const cancelled = rail.get<string>(collection) === "cancelled";
            if (!cancelled || mutant !== "reuse-cancelled-reference") rail.put(collection, "issued");
            yield;
          }
          // The signer is down, or the commit fails. The passenger may send the same change again.
          if (!posted() && ctx.random.chance(0.3)) return giveBack("commit-failed");

          const old = db.get<Ticket>(ticketKey(msg.ticketId)) ?? before;
          if (!posted()) {
            // Deliberate bug in the mutant: trusts what it read before the rail answered.
            if (mutant !== "change-skips-recheck" && (old.status !== "issued" || paidOn(old) > 0)) {
              return giveBack("ticket-moved");
            }
            if (holdIsSold() && mutant !== "two-tickets-one-hold") return giveBack("hold-already-used");
            const moved = Math.min(old.farePence, msg.newFarePence);
            const allocations = allocateMultiTocRevenuePence(msg.newFarePence, SHARES);
            db.put(ticketKey(msg.ticketId), { ...old, status: "exchanged", paidWhenVoided: paidOn(old) } satisfies Ticket);
            db.put(ticketKey(msg.newTicketId), {
              farePence: msg.newFarePence,
              status: "issued",
              allocations,
              delayRepaidPence: 0,
              refundedPence: 0,
              paidWhenVoided: null,
              holdId: msg.holdId,
              todKey: msg.tod ? msg.changeKey : null,
            } satisfies Ticket);
            db.put(
              `posting:${msg.changeKey}`,
              nonZero([
                ...revenue("debit", allocate(moved, old.allocations)),
                { account: "passenger:cash", side: "debit", pence: msg.newFarePence - moved + msg.feePence },
                ...revenue("credit", allocations),
                { account: "retailer:admin-fee", side: "credit", pence: msg.feePence },
              ]),
            );
          }
          yield;
        }
      } finally {
        for (const claim of claims) inFlight.delete(claim);
      }
      settleVoid(msg.ticketId);
      yield;
      return { accepted: true, reason: "changed" };
    },
    invariants: {
      "payouts-never-exceed-the-fare": (world) => {
        for (const [key, ticket] of world.node().storage.list<Ticket>("ticket:")) {
          if (paidOn(ticket) > ticket.farePence) return `${key} paid ${paidOn(ticket)}p on a ${ticket.farePence}p fare`;
        }
        return true;
      },
      "void-tickets-pay-nothing-more": (world) => {
        for (const [key, ticket] of world.node().storage.list<Ticket>("ticket:")) {
          if (ticket.paidWhenVoided !== null && paidOn(ticket) !== ticket.paidWhenVoided) {
            return `${key} was paid after it became ${ticket.status}`;
          }
          if (ticket.status === "exchanged" && paidOn(ticket) > 0) return `${key} was both paid out and exchanged`;
        }
        return true;
      },
      "every-posting-balances": (world) => {
        for (const [key, lines] of world.node().storage.list<readonly Line[]>("posting:")) {
          let net = 0;
          for (const { side, pence } of lines) {
            if (!Number.isSafeInteger(pence) || pence <= 0) return `${key} has a line of ${pence}p`;
            net += side === "debit" ? pence : -pence;
          }
          if (net !== 0) return `${key} is out of balance by ${net}p`;
        }
        return true;
      },
      "valid-tickets-keep-their-seat": (world) => {
        const rail = world.node("rail").storage;
        for (const [key, ticket] of world.node().storage.list<Ticket>("ticket:")) {
          const id = key.slice("ticket:".length);
          if (ticket.status !== "issued") continue;
          if (!rail.get<boolean>(`hold:${ticket.holdId}`)) return `${key} is valid but holds no seat`;
          if (rail.get<boolean>(`hotlist:${id}`)) return `${key} is valid but hotlisted`;
        }
        return true;
      },
      "one-hold-one-ticket": (world) => {
        const owners = new Map<string, string>();
        for (const [key, { holdId }] of world.node().storage.list<Ticket>("ticket:")) {
          const other = owners.get(holdId);
          if (other !== undefined) return `${key} and ${other} share hold ${holdId}`;
          owners.set(holdId, key);
        }
        return true;
      },
      "valid-tickets-can-be-collected": (world) => {
        const rail = world.node("rail").storage;
        for (const [key, { status, todKey }] of world.node().storage.list<Ticket>("ticket:")) {
          if (status !== "issued" || todKey === null) continue;
          const reference = rail.get<string>(`collection:${todKey}`);
          if (reference !== "issued") return `${key} is valid but its collection reference is ${reference}`;
        }
        return true;
      },
    },
    settled: {
      "void-tickets-hold-nothing": (world) => {
        const db = world.node().storage;
        const rail = world.node("rail").storage;
        const valid = db.list<Ticket>("ticket:").flatMap(([, ticket]) => (ticket.status === "issued" ? [ticket] : []));
        for (const [key, active] of rail.list<boolean>("hold:")) {
          if (active && !valid.some(({ holdId }) => key === `hold:${holdId}`)) return `${key} leaked`;
        }
        for (const [key, reference] of rail.list<string>("collection:")) {
          if (reference === "issued" && !valid.some(({ todKey }) => key === `collection:${todKey}`)) return `${key} leaked`;
        }
        for (const [key, ticket] of db.list<Ticket>("ticket:")) {
          const id = key.slice("ticket:".length);
          if (ticket.status !== "issued" && !rail.get<boolean>(`hotlist:${id}`)) return `${id} was never hotlisted`;
        }
        return true;
      },
    },
  };
}

export function runAftercareDst(options?: {
  readonly startSeed?: number;
  readonly count?: number;
  readonly mutant?: AftercareMutantMode;
}): DstReport<AftercareDstCommand> {
  return HeraDst.run(makeAftercareDstSuite(options?.mutant === undefined ? undefined : { mutant: options.mutant }), {
    seeds: { start: options?.startSeed ?? 1, count: options?.count ?? 1_000 },
  });
}
