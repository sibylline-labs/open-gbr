/** The only writer of a purchase's status. Each write is an insert or a compare-and-set in a transaction. */
import { HeraStateMachine } from "@sibylline-labs/hera/durable-object";

/** A purchase is spent before anything is issued for it. One that stays `spent` may have issued nothing. */
export const CHECKOUTS = HeraStateMachine.define({
  table: "checkout",
  pk: "id",
  column: "status",
  states: ["open", "spent", "settled", "refunded"],
  initial: ["open"],
  terminal: ["settled", "refunded"],
  transitions: { open: ["spent"], spent: ["settled", "refunded"] },
});
