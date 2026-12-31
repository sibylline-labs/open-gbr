/** The only writer of an app's status. Each write is an insert or a compare-and-set in a transaction. */
import { HeraStateMachine } from "@sibylline-labs/hera/durable-object";

/** An app is inserted as retired when its builder's account closed while it was being registered. */
export const APPS = HeraStateMachine.define({
  table: "app",
  pk: "id",
  column: "status",
  states: ["pending_contact", "active", "suspended", "deleted_retired"],
  initial: ["pending_contact", "deleted_retired"],
  terminal: ["deleted_retired"],
  transitions: {
    pending_contact: ["active", "deleted_retired"],
    active: ["pending_contact", "suspended", "deleted_retired"],
    suspended: ["active", "deleted_retired"],
  },
});
