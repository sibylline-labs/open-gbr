import { createHeraLogger } from "@sibylline-labs/hera/logger";
import { Effect } from "effect";
import { CampaignCodes } from "./contract.ts";
import { SERVICE } from "./env.ts";

/** Every line this Worker writes. Fields hold error/setting names only, never PII or email bodies. */
export const log = createHeraLogger({
  service: SERVICE,
  events: [
    "campaign.code_limited",
    "campaign.code_locked",
    "campaign.defect",
    "campaign.email_failed",
    "campaign.misconfigured",
    "campaign.mp_daily_limited",
    "campaign.parliament_failed",
  ],
});

export const errorName = (error: unknown): string => (error instanceof Error ? error.name : typeof error);

/** The 503 for a setting that is missing, with the setting's name in the log only. */
export const misconfigured = (name: string) =>
  Effect.andThen(
    log.error("campaign.misconfigured", { setting: name }),
    Effect.fail(CampaignCodes.make("unavailable")),
  );
