import { ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import { t, type Locale } from "../lib/i18n.ts";
import { Button } from "./ui/Button.tsx";
import { MetricStrip } from "./ui/MetricStrip.tsx";

export interface ReceiptBannerProps {
  readonly locale: Locale;
}

export function ReceiptBanner({ locale }: ReceiptBannerProps) {
  const [expanded, setExpanded] = useState(false);
  const Chevron = expanded ? ChevronUp : ChevronDown;

  return (
    <section aria-label={t(locale, "receipt.eyebrow")} className="reg-bone border-b border-hairline">
      <div className="mx-auto max-w-wide px-4 py-3.5 sm:px-6 lg:px-10">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="eyebrow eyebrow-dot">{t(locale, "receipt.eyebrow")}</span>
            <p className="text-ui font-medium tabular-nums text-ink">{t(locale, "receipt.headline")}</p>
          </div>
          <div className="flex items-center gap-4">
            <a
              href="/architecture#six-walls"
              className="text-ui font-medium text-gold underline decoration-gold/40 underline-offset-4 hover:text-gold-hover"
            >
              {t(locale, "receipt.cta")}
            </a>
            <Button size="sm" aria-expanded={expanded} onClick={() => setExpanded((prev) => !prev)}>
              {expanded ? t(locale, "receipt.hide") : t(locale, "receipt.show")}
              <Chevron aria-hidden="true" className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {expanded ? (
          <div className="mt-4 border-t border-hairline pt-4 pb-2">
            <p className="max-w-copy text-ui text-ink-2">{t(locale, "receipt.sub")}</p>
            <MetricStrip
              stack
              className="mt-5 gap-y-5 max-sm:gap-y-0"
              metrics={[
                { label: t(locale, "receipt.colHosting"), value: t(locale, "receipt.valHosting"), tone: "accent" },
                { label: t(locale, "receipt.colLicence"), value: t(locale, "receipt.valLicence"), tone: "accent" },
                { label: t(locale, "receipt.colCeiling"), value: t(locale, "receipt.valCeiling") },
                { label: t(locale, "receipt.colFee"), value: t(locale, "receipt.valFee"), tone: "accent" },
              ]}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}
