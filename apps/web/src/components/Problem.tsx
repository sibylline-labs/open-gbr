import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { ApiError } from "../lib/api.ts";
import { DICTIONARIES, t, type Locale, type TranslationKey } from "../lib/i18n.ts";

export interface ProblemProps {
  readonly locale: Locale;
  readonly error: unknown;
  readonly children?: ReactNode;
}

/** A refusal in the reader's language where the dictionary has its code, else in the service's own words. */
function reason(locale: Locale, error: unknown): string {
  if (!(error instanceof ApiError)) return t(locale, "problem.generic");
  const key = `refusal.${error.code}`;
  return Object.hasOwn(DICTIONARIES[locale], key) ? t(locale, key as TranslationKey) : error.message;
}

/** Says what went wrong. */
export const Problem = ({ locale, error, children }: ProblemProps) => (
  <div role="alert" className="flex items-start gap-3 rounded-sm border border-danger bg-panel p-4 text-row text-ink">
    <CircleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-danger" />
    <div className="grid gap-2">
      <p>
        <strong className="font-semibold">{t(locale, "problem.heading")}</strong>{" "}
        {reason(locale, error)}
      </p>
      {children}
    </div>
  </div>
);
