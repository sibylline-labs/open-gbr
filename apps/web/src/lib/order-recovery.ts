/**
 * Canonical Slide 11 order settlement shared by `/tickets` (`PendingOrders`) and chat (`OrderStatusCard`).
 *
 * Invariants:
 *  - A pending order is never forgotten until its issued ticket is confirmed on the device (`hasOfflineTicket`),
 *    any replaced wallet ticket has been marked `changed` (waiting for `ticketsComplete`), and any third-party
 *    checkout intent (`intentId`) has been reported to a terminal state (or passed CheckoutIntentDO retention).
 */
import type { StatusTone } from "../components/ui/status.tsx";
import type { CheckoutView } from "../../../clients/src/contract.ts";
import type { Passenger } from "./account.ts";
import { recoverCheckout } from "./checkout.ts";
import { forgetOrder, type OrderNews, type PendingOrder, toWalletTicket } from "./orders.ts";
import { hasOfflineTicket, type WalletTicket } from "./pwa-wallet.ts";

/** UI standing shared by `/tickets` (`PendingOrders`) and chat (`OrderStatusCard`). */
export type OrderStanding = "checking" | "review" | "issued" | "refunded" | "refused" | "unknown";

export const ORDER_TONES = { checking: "busy", review: "ask", issued: "good", refunded: "quiet", refused: "quiet", unknown: "quiet" } as const satisfies Record<OrderStanding, StatusTone>;

const STANDING_BY_STATUS = {
  pending: "checking", reconciling: "checking", needs_review: "review", issued: "issued",
  resolved_retry: "issued", resolved_refund: "refunded", refused: "refused", unknown: "unknown",
} as const satisfies Record<OrderNews["status"], OrderStanding>;

/** Maps a Slide 11 order status to its UI standing, leaving `"unknown"` handling to each surface. */
export const orderStanding = (status: OrderNews["status"] | undefined): OrderStanding =>
  status === undefined ? "checking" : STANDING_BY_STATUS[status];

/** Matches CheckoutIntentDO's 10m TTL plus 24h post-expiry retention before self-purge. */
const INTENT_RETENTION_MS = (24 * 60 + 10) * 60 * 1000;

export const isTerminalCheckout = (view: CheckoutView): boolean =>
  view.kind === "closed" && (view.reason === "settled" || view.reason === "refunded");

export const isIntentPastRetention = ({ savedAtIso }: PendingOrder): boolean => {
  const savedAt = Date.parse(savedAtIso);
  return Number.isFinite(savedAt) && Date.now() - savedAt > INTENT_RETENTION_MS;
};

export interface IntentRecoveryTracker {
  reported: string | null;
  settled: string | null;
}

export interface SettleOrderDeps {
  readonly saveTicket: (ticket: WalletTicket, options?: { readonly deviceOnly?: boolean }) => Promise<void>;
  readonly tickets: readonly WalletTicket[] | null;
  readonly ticketsComplete: boolean;
  readonly passengerFor: (userId: Passenger["userId"]) => Passenger;
  readonly account: { readonly userId: Passenger["userId"] } | null | undefined;
  readonly accountFailed: boolean;
  /** Optional dedup tracker for effect-driven polling (`PendingOrders`) so failed attempts do not spin-loop. */
  readonly tracker?: IntentRecoveryTracker;
  /** Invoked once the ticket has been handed to `saveTicket` (before storage/intent checks). */
  readonly onSaved?: (utn: string) => void;
  /** Overrides `recoverCheckout` in tests. */
  readonly recover?: typeof recoverCheckout;
}

export type SettleOrderOutcome =
  | { readonly outcome: "settled"; readonly utn: string | null }
  | { readonly outcome: "storage_full"; readonly utn: string }
  | { readonly outcome: "awaiting_tickets"; readonly utn: string }
  | { readonly outcome: "awaiting_account"; readonly utn: string | null }
  | { readonly outcome: "needs_sign_in"; readonly utn: string | null }
  | { readonly outcome: "intent_pending"; readonly utn: string | null }
  | { readonly outcome: "intent_unsettled"; readonly utn: string | null };

/** Reports a refunded order to a waiting third-party checkout intent, deduplicated per account+intent when a tracker is given. */
export async function reportRefundedIntent(
  order: PendingOrder,
  deps: Pick<SettleOrderDeps, "account" | "passengerFor" | "tracker" | "recover">,
): Promise<void> {
  const { intentId, pickupSecret } = order;
  if (intentId === undefined) return;
  if (deps.account == null) {
    if (deps.tracker !== undefined) deps.tracker.reported = null;
    return;
  }
  const attempt = `${deps.account.userId}:${intentId}`;
  if (deps.tracker !== undefined) {
    if (deps.tracker.reported === attempt) return;
    deps.tracker.reported = attempt;
  }
  const recover = deps.recover ?? recoverCheckout;
  await recover(deps.passengerFor(deps.account.userId), intentId, pickupSecret).catch(() => undefined);
}

/**
 * Settles an issued/resolved_retry Slide 11 order without stranding storage-full devices,
 * replaced tickets awaiting vault sync, or third-party checkout intents.
 */
export async function settleIssuedOrder(
  order: PendingOrder,
  ticket: OrderNews["ticket"],
  deps: SettleOrderDeps,
): Promise<SettleOrderOutcome> {
  const { reconcileKey, replaces, intentId, pickupSecret } = order;
  const utn = ticket?.utn ?? null;
  if (ticket !== null) {
    await deps.saveTicket(toWalletTicket(order, ticket), { deviceOnly: true });
    deps.onSaved?.(ticket.utn);
    // A device with no room keeps the order, which is all that can fetch the ticket again.
    if (!hasOfflineTicket(ticket.utn)) return { outcome: "storage_full", utn: ticket.utn };
    const old = replaces === undefined ? undefined : deps.tickets?.find((held) => held.utn === replaces);
    // On the device alone, like the new one: whoever is signed in may not be the one who changed it.
    if (old !== undefined) {
      await deps.saveTicket({ ...old, ended: { how: "changed", replacedBy: ticket.utn } }, { deviceOnly: true });
    } else if (replaces !== undefined && !deps.ticketsComplete) {
      // The old one may be among the account's tickets, which have yet to answer.
      return { outcome: "awaiting_tickets", utn: ticket.utn };
    }
  }
  if (intentId !== undefined && deps.tracker?.settled !== intentId) {
    if (isIntentPastRetention(order)) {
      if (deps.tracker !== undefined) deps.tracker.settled = intentId;
    } else {
      if (deps.account === undefined && !deps.accountFailed) return { outcome: "awaiting_account", utn };
      if (deps.account == null) {
        if (deps.tracker !== undefined) deps.tracker.reported = null;
        return { outcome: "needs_sign_in", utn };
      }
      const attempt = `${deps.account.userId}:${intentId}`;
      if (deps.tracker !== undefined) {
        if (deps.tracker.reported === attempt) return { outcome: "intent_pending", utn };
        deps.tracker.reported = attempt;
      }
      const recover = deps.recover ?? recoverCheckout;
      let terminal = false;
      try {
        terminal = isTerminalCheckout(await recover(deps.passengerFor(deps.account.userId), intentId, pickupSecret));
      } catch {
        terminal = false;
      }
      if (!terminal) return { outcome: "intent_unsettled", utn };
      if (deps.tracker !== undefined) deps.tracker.settled = intentId;
    }
  }
  forgetOrder(reconcileKey);
  return { outcome: "settled", utn };
}
