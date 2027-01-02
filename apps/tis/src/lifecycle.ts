/** The only writers of a status in the ledger. */
import { HeraStateMachine } from "@sibylline-labs/hera/durable-object";

/** Only an `issued` ticket is good for travel, a refund, a change, Delay Repay or Passenger Assist. */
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

/** The only writer of a Passenger Assist request's status. `amended` is `submitted` again, after a change. */
export const ASSISTS = HeraStateMachine.define({
  table: "tis_assist_requests",
  pk: "request_id",
  column: "status",
  states: ["submitted", "confirmed", "amended", "pending_timeout", "cancelled"],
  initial: ["submitted"],
  terminal: ["cancelled"],
  transitions: {
    submitted: ["confirmed", "amended", "pending_timeout", "cancelled"],
    confirmed: ["amended", "cancelled"],
    amended: ["confirmed", "amended", "pending_timeout", "cancelled"],
    pending_timeout: ["confirmed", "cancelled"],
  },
});

/** The only writer of a review alert's delivery status. Each event alerts an operator once. */
export const REVIEW_ALERTS = HeraStateMachine.define({
  table: "tis_review_alerts",
  pk: "event_id",
  column: "status",
  states: ["sending", "failed", "sent"],
  initial: ["sending"],
  terminal: ["sent"],
  transitions: {
    sending: ["sent", "failed"],
    failed: ["sending"],
  },
});
