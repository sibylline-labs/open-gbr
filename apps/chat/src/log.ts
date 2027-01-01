import { createHeraLogger } from "@sibylline-labs/hera/logger";
import { Effect } from "effect";
import { unconfigured } from "./contract.ts";
import { SERVICE } from "./env.ts";

/** Every line this Worker writes. Fields hold counts, tool names and codes, never a message, a ticket or an argument. */
export const log = createHeraLogger({
  service: SERVICE,
  events: [
    "chat.budget_refused",
    "chat.defect",
    "chat.misconfigured",
    "chat.model_failed",
    "chat.tool_refused",
    "chat.turn",
    "chat.unsettled",
  ],
});

/** The 503 for a setting that is missing or wrong, with the setting's name in the log only. */
export const misconfigured = (name: string) =>
  Effect.andThen(
    log.error("chat.misconfigured", { setting: name }),
    Effect.fail(unconfigured()),
  );
