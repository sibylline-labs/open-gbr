import { createHeraLogger } from "@sibylline-labs/hera/logger";
import { Effect } from "effect";
import { ClientsCodes } from "./contract.ts";
import { SERVICE } from "./env.ts";

/**
 * Every line this Worker writes. A field holds an app's id or the name of an error, a setting or a quota, never a value.
 * The `client.*@1` lines are the record of what became of an app.
 */
export const log = createHeraLogger({
  service: SERVICE,
  events: [
    "client.activated@1",
    "client.quota_exhausted@1",
    "client.quota_warned@1",
    "client.registered@1",
    "client.reinstated@1",
    "client.retired@1",
    "client.suspended@1",
    "clients.assertion_reused",
    "clients.code_limited",
    "clients.code_locked",
    "clients.defect",
    "clients.email_failed",
    "clients.github_failed",
    "clients.grant_reused",
    "clients.key_set_failed",
    "clients.misconfigured",
    "clients.notice_failed",
  ],
});

/** The 503 for a setting that is missing, with the setting's name in the log only. */
export const misconfigured = (name: string) =>
  Effect.andThen(
    log.error("clients.misconfigured", { setting: name }),
    Effect.fail(ClientsCodes.make("unavailable")),
  );
