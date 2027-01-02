/** What a ticket is worth when a passenger hands it back or swaps it. Integer pence throughout. */
import { ZERO_PENCE, addPence, pence, subtractPence, type Pence } from "./money.ts";
import type { TicketBand } from "./ticket-options.ts";

/** Why the passenger is asking. The railway's fault waives the fee and the Advance rule. */
export const AFTERCARE_CIRCUMSTANCES = ["passenger_choice", "disruption", "abandoned_journey"] as const;
export type AftercareCircumstance = (typeof AFTERCARE_CIRCUMSTANCES)[number];

export const DEFAULT_ADMIN_FEE_PENCE: Pence = pence(500);
/** National Rail Conditions of Travel (30 July 2026) condition 29.2 caps voluntary refund fees at £5 (£10 Season Tickets only). */
export const MAX_REFUND_ADMIN_FEE_PENCE: Pence = pence(500);
/** Booking changes sit outside condition 29.2, so their ceiling remains £10 (with the £5 default). */
export const MAX_CHANGE_ADMIN_FEE_PENCE: Pence = pence(1000);

/** Only the two named circumstances waive anything; an unknown one is treated as the passenger's choice. */
function railwayAtFault(circumstance: AftercareCircumstance): boolean {
  return circumstance === "disruption" || circumstance === "abandoned_journey";
}

function adminFee(circumstance: AftercareCircumstance, ceiling: Pence, asked: Pence = DEFAULT_ADMIN_FEE_PENCE): Pence {
  if (railwayAtFault(circumstance)) return ZERO_PENCE;
  return asked > ceiling ? ceiling : asked;
}

export interface RefundabilityInput {
  /** `null` when the sale did not record one. It then follows the Advance rules, the strictest. */
  readonly band: TicketBand | null;
  readonly totalPence: Pence;
  /** The single fare for a leg already travelled. Omit it when no part of the ticket was used. */
  readonly usedLegPence?: Pence;
  /** Delay Repay and refunds already paid on this ticket. */
  readonly alreadyPaidPence: Pence;
  /** True from the first day the ticket is valid for travel. */
  readonly valid: boolean;
  readonly circumstance: AftercareCircumstance;
  readonly adminFeePence?: Pence;
}

export type Refundability =
  | { readonly refundable: false; readonly reason: "advance_not_refundable" | "ticket_already_valid" | "nothing_to_refund" }
  | {
      readonly refundable: true;
      /** Fare value reversed. Counts towards the ticket's 100% payout cap. */
      readonly grossPence: Pence;
      readonly adminFeePence: Pence;
      /** What the passenger gets: `grossPence - adminFeePence`. */
      readonly netPence: Pence;
    };

export function evaluateRefundability(input: RefundabilityInput): Refundability {
  const { band, totalPence, usedLegPence = ZERO_PENCE, alreadyPaidPence, circumstance } = input;
  // Only these two bands refund by choice. Anything else follows the Advance rule.
  if (band !== "offPeak" && band !== "anytime" && !railwayAtFault(circumstance)) {
    return { refundable: false, reason: "advance_not_refundable" };
  }
  // Condition 29.1: from that day a whole ticket may have been travelled on. A part-used one pays for the leg that was.
  if (input.valid && usedLegPence === ZERO_PENCE && !railwayAtFault(circumstance)) {
    return { refundable: false, reason: "ticket_already_valid" };
  }
  const unusedPence = subtractPence(totalPence, usedLegPence);
  const unpaidPence = subtractPence(totalPence, alreadyPaidPence);
  const grossPence = unusedPence < unpaidPence ? unusedPence : unpaidPence;
  const adminFeePence = adminFee(circumstance, MAX_REFUND_ADMIN_FEE_PENCE, input.adminFeePence);
  const netPence = subtractPence(grossPence, adminFeePence);
  if (netPence === ZERO_PENCE) return { refundable: false, reason: "nothing_to_refund" };
  return { refundable: true, grossPence, adminFeePence, netPence };
}

/**
 * What the outward half of a part-used return cost, for everyone it was bought for.
 *
 * The ledger knows what was paid but not for how many, so one adult's single is scaled by what was paid over one
 * adult's return. It rounds up and never goes below the single, since a low figure would refund too much.
 */
export function usedOutwardPence(fares: {
  readonly paidPence: Pence;
  readonly singlePence: Pence;
  readonly returnPence: Pence;
}): Pence {
  const { paidPence, singlePence, returnPence } = fares;
  if (returnPence === ZERO_PENCE) return paidPence;
  const per = BigInt(returnPence);
  const scaled = pence(Number((BigInt(paidPence) * BigInt(singlePence) + per - 1n) / per));
  return scaled > singlePence ? scaled : singlePence;
}

export interface TicketChangeInput {
  readonly oldFarePence: Pence;
  readonly newFarePence: Pence;
  /** True once the original train has left. */
  readonly departed: boolean;
  readonly circumstance: AftercareCircumstance;
  readonly adminFeePence?: Pence;
}

export type TicketChangeQuote =
  | { readonly changeable: false; readonly reason: "already_departed" }
  | {
      readonly changeable: true;
      /** `max(0, new - old)`. A cheaper ticket gives nothing back. */
      readonly fareDifferencePence: Pence;
      readonly adminFeePence: Pence;
      readonly totalDuePence: Pence;
    };

export function quoteTicketChange(input: TicketChangeInput): TicketChangeQuote {
  if (input.departed) return { changeable: false, reason: "already_departed" };
  const fareDifferencePence = subtractPence(input.newFarePence, input.oldFarePence);
  const adminFeePence = adminFee(input.circumstance, MAX_CHANGE_ADMIN_FEE_PENCE, input.adminFeePence);
  return {
    changeable: true,
    fareDifferencePence,
    adminFeePence,
    totalDuePence: addPence(fareDifferencePence, adminFeePence),
  };
}
