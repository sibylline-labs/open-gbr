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
