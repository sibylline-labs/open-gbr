import {
  CollapsiblePanel,
  CollapsibleTrigger,
  Collapsible as UiCollapsible,
} from "@ui-sdk/react/collapsible";
import { MetricStrip } from "@/components/ui/metric-strip";
import { Link } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { t, type Locale } from "../lib/i18n.ts";

export interface ReceiptBannerProps {
  readonly locale: Locale;
}

export function ReceiptBanner({ locale }: ReceiptBannerProps) {
  const [open, setOpen] = useState(true);

  return (
    <section aria-label={t(locale, "receipt.eyebrow")} className="reg-bone border-b border-hairline">
      <div className="mx-auto max-w-site px-4 pt-3.5 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 pb-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="type-eyebrow eyebrow-dot text-ink-3">{t(locale, "receipt.eyebrow")}</span>
            <p className="type-ui tabular-nums text-ink">{t(locale, "receipt.headline")}</p>
          </div>
          <Link to="/architecture" hash="six-walls" className="type-ui text-accent">
            {t(locale, "receipt.cta")}
          </Link>
        </div>
        <UiCollapsible
          open={open}
          onOpenChange={setOpen}
          className="min-w-0 border-t border-hairline-strong"
        >
          <CollapsibleTrigger className="group/disclosure flex min-h-12 w-full cursor-pointer items-center justify-between gap-4 rounded-xs py-2 text-left type-ui font-semibold text-ink hover:text-accent">
            {t(locale, open ? "receipt.hide" : "receipt.show")}
            <ChevronDown
              aria-hidden="true"
              className="size-4 shrink-0 text-ink-2 transition-transform duration-(--time-press) ease-out group-aria-expanded/disclosure:rotate-180"
            />
          </CollapsibleTrigger>
          <CollapsiblePanel hiddenUntilFound className="type-row text-ink-2">
            {/* Inside, because a panel hidden until it is found keeps its own padding. */}
            <div className="pb-4">
              <p className="max-w-copy">{t(locale, "receipt.sub")}</p>
              <MetricStrip
                stack
                className="mt-5"
                metrics={[
                  { label: t(locale, "receipt.colHosting"), value: t(locale, "receipt.valHosting"), tone: "accent" },
                  { label: t(locale, "receipt.colLicence"), value: t(locale, "receipt.valLicence"), tone: "accent" },
                  { label: t(locale, "receipt.colCeiling"), value: t(locale, "receipt.valCeiling") },
                  { label: t(locale, "receipt.colFee"), value: t(locale, "receipt.valFee"), tone: "accent" },
                ]}
              />
            </div>
          </CollapsiblePanel>
        </UiCollapsible>
      </div>
    </section>
  );
}
