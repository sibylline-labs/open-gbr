import { createHeraLogger } from "@sibylline-labs/hera/logger";
import { Effect } from "effect";
import { AccountsCodes } from "./contract.ts";
import { SERVICE } from "./env.ts";

/** Every line this Worker writes. A field holds the name of an error or a setting, never a value. */
export const log = createHeraLogger({
  service: SERVICE,
  events: [
    "accounts.code_limited",
    "accounts.code_locked",
    "accounts.defect",
    "accounts.email_failed",
    "accounts.erasure_deferred",
    "accounts.misconfigured",
    "accounts.proof_refused",
    "accounts.release_deferred",
  ],
});

export const errorName = (error: unknown): string => (error instanceof Error ? error.name : typeof error);

/** The 503 for a setting that is missing, with the setting's name in the log only. */
export const misconfigured = (name: string) =>
  Effect.andThen(
    log.error("accounts.misconfigured", { setting: name }),
    Effect.fail(AccountsCodes.make("unavailable")),
  );
