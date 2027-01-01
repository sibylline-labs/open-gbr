/** The only writer of status columns in this Worker. */
import { HeraStateMachine } from "@sibylline-labs/hera/durable-object";

/** One emailed verification code. It leaves `pending` once: used, expired, or locked after too many guesses. */
export const VERIFICATION_CODES = HeraStateMachine.define({
  table: "email_codes",
  pk: "id",
  column: "status",
  states: ["pending", "used", "expired", "locked"],
  initial: ["pending"],
  terminal: ["used", "expired", "locked"],
  transitions: { pending: ["used", "expired", "locked"] },
});
