import type { Account } from "../../../accounts/src/contract.ts";
import { t, type Locale } from "../lib/i18n.ts";

/** Text naming whose account a page acts for. Passkey-only accounts include the passkey label and a short account suffix. */
export function signedInText(locale: Locale, { email, passkeys, userId }: Account): string {
  if (email !== null) return t(locale, "consent.signedInAs", { email });
  const id = userId.slice(-6);
  const label = passkeys[0]?.label;
  return label === undefined
    ? t(locale, "ceremony.signedInPasskeyUnnamed", { id })
    : t(locale, "ceremony.signedInPasskey", { label, id });
}

/** Whose account a page acts for. An account made with a passkey has no email address to name it by. */
export const SignedInAs = ({ locale, account }: { readonly locale: Locale; readonly account: Account }) => (
  <p className="text-row wrap-anywhere text-ink-2">{signedInText(locale, account)}</p>
);
