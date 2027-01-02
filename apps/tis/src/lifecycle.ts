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
