import { createHeraLogger } from "@sibylline-labs/hera/logger";
import { Effect } from "effect";
import { ClientsCodes } from "./contract.ts";
import { SERVICE } from "./env.ts";

/** Every line this Worker writes. A field holds an app's id or the name of an error or a setting, never a value. */
export const log = createHeraLogger({
  service: SERVICE,
  events: [
    "clients.assertion_reused",
    "clients.code_limited",
    "clients.code_locked",
    "clients.defect",
    "clients.email_failed",
    "clients.github_failed",
    "clients.grant_reused",
    "clients.key_set_failed",
    "clients.misconfigured",
  ],
});

/** The 503 for a setting that is missing, with the setting's name in the log only. */
export const misconfigured = (name: string) =>
  Effect.andThen(
    log.error("clients.misconfigured", { setting: name }),
    Effect.fail(ClientsCodes.make("unavailable")),
  );
