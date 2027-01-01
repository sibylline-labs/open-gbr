import type { OpenLetterDO } from "./open-letter-do.ts";

export const SERVICE = "open-gbr-campaign";

/** A blank or missing value turns off what needs it, with a 503. */
export interface CampaignEnv extends Record<string, unknown> {
  readonly OPEN_LETTER: DurableObjectNamespace<OpenLetterDO>;
  readonly EMAIL?: SendEmail;
  /** Secret that keys stored hashes of email addresses, codes, and verification tokens: 32 characters or more. */
  readonly OTP_PEPPER?: string;
  /** Sender address for verification codes and verified direct MP emails. */
  readonly EMAIL_FROM?: string;
  /** The site origin, used to gate local dev OTP return strictly to loopback. */
  readonly PASSKEY_ORIGIN?: string;
  /** `true` returns the verification code to the caller on loopback when `EMAIL_FROM` is blank. */
  readonly CAMPAIGN_ALLOW_DEV_OTP?: string;
  /** Base URL for the UK Parliament Members API. */
  readonly PARLIAMENT_API_BASE?: string;
}

/** The value of a setting, or null when it is unset or blank. */
export const setting = (value: string | undefined): string | null => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};
