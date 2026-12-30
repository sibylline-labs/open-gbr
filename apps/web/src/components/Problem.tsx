import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { ApiError } from "../lib/api.ts";
import { t, type Locale } from "../lib/i18n.ts";

export interface ProblemProps {
  readonly locale: Locale;
  readonly error: unknown;
  readonly children?: ReactNode;
}

/** Says what went wrong in the service's own words where it gave any. */
export const Problem = ({ locale, error, children }: ProblemProps) => (
  <div role="alert" className="flex items-start gap-3 rounded-sm border border-danger bg-panel p-4 text-row text-ink">
    <CircleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-danger" />
    <div className="grid gap-2">
      <p>
        <strong className="font-semibold">{t(locale, "problem.heading")}</strong>{" "}
        {error instanceof ApiError ? error.message : t(locale, "problem.generic")}
      </p>
      {children}
    </div>
  </div>
);
