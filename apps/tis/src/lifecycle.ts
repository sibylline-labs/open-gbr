/** The only writer of a ticket's status. Only an `issued` ticket is good for travel, a refund, a change or Delay Repay. */
import { HeraStateMachine } from "@sibylline-labs/hera/durable-object";

export const TICKETS = HeraStateMachine.define({
  table: "tis_tickets",
  pk: "utn",
  column: "status",
  states: ["issued", "partially_refunded", "refunded", "exchanged"],
  initial: ["issued"],
  terminal: ["partially_refunded", "refunded", "exchanged"],
  transitions: { issued: ["partially_refunded", "refunded", "exchanged"] },
});

/**
 * The only writer of an order's recovery status. The ledger moves an order as far as `needs_review`, and an operator
 * moves it from there. `refused` is a clear no with everything given back, so the same key may try again.
 */
export const RECOVERY = HeraStateMachine.define({
  table: "tis_recovery_cases",
  pk: "reconcile_key",
  column: "status",
  states: ["pending", "reconciling", "issued", "needs_review", "resolved_retry", "resolved_refund", "refused"],
  initial: ["pending"],
  terminal: ["issued", "resolved_retry", "resolved_refund"],
  transitions: {
    pending: ["issued", "refused", "reconciling"],
    reconciling: ["issued", "needs_review"],
    needs_review: ["resolved_retry", "resolved_refund"],
    refused: ["pending"],
  },
});
