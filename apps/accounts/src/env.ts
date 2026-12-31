import type { CeremonyDO } from "./ceremony-do.ts";
import type { IdentityDO } from "./identity-do.ts";
import type { PassengerVaultDO } from "./vault-do.ts";

export const SERVICE = "open-gbr-accounts";

/** A blank or missing value turns off what needs it, with a 503. */
export interface AccountsEnv extends Record<string, unknown> {
  readonly CEREMONY: DurableObjectNamespace<CeremonyDO>;
  readonly IDENTITY: DurableObjectNamespace<IdentityDO>;
  readonly VAULT: DurableObjectNamespace<PassengerVaultDO>;
  readonly EMAIL?: SendEmail;
  /** Secret that keys the stored hash of an emailed code: 32 characters or more. */
  readonly OTP_PEPPER?: string;
  /** The address codes are sent from. */
  readonly EMAIL_FROM?: string;
  /** The domain passkeys belong to. */
  readonly PASSKEY_RP_ID?: string;
  /** The one origin a passkey ceremony may run on. */
  readonly PASSKEY_ORIGIN?: string;
  /** `true` answers an emailed code to its caller. It works only with no `EMAIL_FROM` and a loopback `PASSKEY_ORIGIN`. */
  readonly ACCOUNTS_ALLOW_DEV_OTP?: string;
}

/** The value of a setting, or null when it is unset or blank. */
export const setting = (value: string | undefined): string | null => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};
