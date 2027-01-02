/** The only writers of a status column in this Worker. Each write is an insert or a compare-and-set in a transaction. */
import { HeraStateMachine } from "@sibylline-labs/hera/durable-object";

export const CEREMONIES = HeraStateMachine.define({
  table: "ceremony",
  pk: "id",
  column: "status",
  states: ["open", "used"],
  initial: ["open"],
  terminal: ["used"],
  transitions: { open: ["used"] },
});

/** One emailed code. It leaves `pending` once: used, timed out, or guessed at too often. */
export const CODES = HeraStateMachine.define({
  table: "email_codes",
  pk: "id",
  column: "status",
  states: ["pending", "used", "expired", "locked"],
  initial: ["pending"],
  terminal: ["used", "expired", "locked"],
  transitions: { pending: ["used", "expired", "locked"] },
});

/** One account. `erasing` has no way back: it ends when the vault's storage is deleted. */
export const VAULTS = HeraStateMachine.define({
  table: "vault",
  pk: "id",
  column: "status",
  states: ["active", "erasing"],
  initial: ["active"],
  terminal: ["erasing"],
  transitions: { active: ["erasing"] },
});

/** One saved ticket. `ended` has no way back: a ticket refunded or changed never becomes live again. */
export const SAVED_TICKETS = HeraStateMachine.define({
  table: "saved_tickets",
  pk: "utn",
  column: "status",
  states: ["live", "ended"],
  initial: ["live", "ended"],
  terminal: ["ended"],
  transitions: { live: ["ended"] },
});
