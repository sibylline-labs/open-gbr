import { ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import { t, type Locale } from "../lib/i18n.ts";

export interface ReceiptBannerProps {
  readonly locale: Locale;
}

export function ReceiptBanner({ locale }: ReceiptBannerProps) {
  const [expanded, setExpanded] = useState(false);

  return (
    <section
      aria-label={t(locale, "receipt.eyebrow")}
      className="reg-bone border-b border-hairline"
    >
      <div className="mx-auto max-w-wide px-6 py-3.5 lg:px-10">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="eyebrow eyebrow-dot text-ink-2">
              {t(locale, "receipt.eyebrow")}
            </span>
            <p className="font-mono text-ui font-medium tabular-nums text-ink">
              {t(locale, "receipt.headline")}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <a
              href="#six-walls"
              className="text-ui font-medium text-gold underline decoration-gold/40 underline-offset-4 hover:text-gold-hover"
            >
              {t(locale, "receipt.cta")}
            </a>
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((prev) => !prev)}
              className="inline-flex min-h-9 items-center gap-1 rounded-full border border-hairline-strong bg-panel px-3 py-1 text-micro font-medium text-ink hover:bg-sunken"
            >
              <span>
                {expanded ? t(locale, "receipt.hide") : t(locale, "receipt.eyebrow")}
              </span>
              {expanded ? (
                <ChevronUp aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        {expanded ? (
          <div className="mt-4 border-t border-hairline pt-4">
            <p className="max-w-copy text-ui text-ink-2">{t(locale, "receipt.sub")}</p>
            <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-hairline bg-panel p-4">
                <dt className="text-micro text-ink-3">{t(locale, "receipt.colHosting")}</dt>
                <dd className="mt-1 font-display text-h3 tabular-nums text-gold">
                  {t(locale, "receipt.valHosting")}
                </dd>
              </div>
              <div className="rounded-xl border border-hairline bg-panel p-4">
                <dt className="text-micro text-ink-3">{t(locale, "receipt.colLicence")}</dt>
                <dd className="mt-1 font-display text-h3 tabular-nums text-gold">
                  {t(locale, "receipt.valLicence")}
                </dd>
              </div>
              <div className="rounded-xl border border-hairline bg-panel p-4">
                <dt className="text-micro text-ink-3">{t(locale, "receipt.colCeiling")}</dt>
                <dd className="mt-1 font-display text-h3 tabular-nums text-ink">
                  {t(locale, "receipt.valCeiling")}
                </dd>
              </div>
              <div className="rounded-xl border border-hairline bg-panel p-4">
                <dt className="text-micro text-ink-3">{t(locale, "receipt.colFee")}</dt>
                <dd className="mt-1 font-display text-h3 tabular-nums text-gold">
                  {t(locale, "receipt.valFee")}
                </dd>
              </div>
            </dl>
          </div>
        ) : null}
      </div>
    </section>
  );
}
