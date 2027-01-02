import type { Account } from "../../../accounts/src/contract.ts";
import { t, type Locale } from "../lib/i18n.ts";

/** Whose account a page acts for. An account made with a passkey may have no email address to name it by. */
export const SignedInAs = ({ locale, account: { email } }: { readonly locale: Locale; readonly account: Account }) => (
  <p className="text-row wrap-anywhere text-ink-2">
    {email === null ? t(locale, "ceremony.signedInPasskey") : t(locale, "consent.signedInAs", { email })}
  </p>
);
