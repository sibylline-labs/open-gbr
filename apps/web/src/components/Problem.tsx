import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { ApiError } from "../lib/api.ts";
import { DICTIONARIES, t, type Locale, type TranslationKey } from "../lib/i18n.ts";

export interface ProblemProps {
  readonly locale: Locale;
  readonly error: unknown;
  readonly children?: ReactNode;
}

/** What to tell the reader about a refusal the dictionary has words for, or null. */
function known(locale: Locale, error: unknown): string | null {
  const key = error instanceof ApiError ? `refusal.${error.code}` : "";
  return Object.hasOwn(DICTIONARIES[locale], key) ? t(locale, key as TranslationKey) : null;
}

/** Says what went wrong: in the reader's language where there are words for it, else in the service's own. */
export const Problem = ({ locale, error, children }: ProblemProps) => (
  <div role="alert" className="flex items-start gap-3 rounded-sm border border-danger bg-panel p-4 text-row text-ink">
    <CircleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-danger" />
    <div className="grid gap-2">
      <p>
        {known(locale, error) ?? (
          <>
            <strong className="font-semibold">{t(locale, "problem.heading")}</strong>{" "}
            {error instanceof ApiError ? error.message : t(locale, "problem.generic")}
          </>
        )}
      </p>
      {children}
    </div>
  </div>
);
