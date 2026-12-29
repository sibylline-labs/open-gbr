import { ShieldCheck, Wallet, Wifi, WifiOff } from "lucide-react";
import { t, type Locale } from "../lib/i18n.ts";

export interface HeaderProps {
  readonly locale: Locale;
  readonly onLocaleChange: (next: Locale) => void;
  readonly cachedCount: number;
  readonly isOffline: boolean;
  readonly onOpenWallet: () => void;
}

export function Header({
  locale,
  onLocaleChange,
  cachedCount,
  isOffline,
  onOpenWallet,
}: HeaderProps) {
  return (
    <header className="sticky top-0 z-40 h-16 border-b border-hairline bg-ground/95 backdrop-blur-sm">
      <div className="mx-auto flex h-full max-w-wide items-center justify-between gap-3 px-6 lg:px-10">
        <div className="flex min-w-0 items-center gap-3.5">
          <a
            href="#top"
            className="flex shrink-0 items-center gap-2.5 whitespace-nowrap text-ink no-underline"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 36 36"
              className="h-8 w-8 shrink-0"
              fill="none"
            >
              <rect width="36" height="36" rx="8" fill="#0d2e2b" />
              <path
                d="M7 14H29M7 22H29"
                stroke="#f5f2ee"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <path
                d="M13 9L22 14L13 19M23 17L14 22L23 27"
                stroke="#8bc540"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="font-display text-lead font-medium tracking-tight text-ink">
              {t(locale, "nav.brand")}
            </span>
          </a>
          <span
            aria-hidden="true"
            className="hidden h-5 w-px shrink-0 bg-hairline-strong lg:inline-block"
          />
          <nav
            aria-label={t(locale, "a11y.primaryNav")}
            className="hidden items-center gap-0.5 lg:flex"
          >
            <a
              href="#split-fares"
              className="whitespace-nowrap rounded-lg px-2.5 py-2 text-ui text-ink-2 transition-colors hover:bg-ink/5 hover:text-ink"
            >
              {t(locale, "nav.fares")}
            </a>
            <a
              href="#aztec-inspector"
              className="whitespace-nowrap rounded-lg px-2.5 py-2 text-ui text-ink-2 transition-colors hover:bg-ink/5 hover:text-ink"
            >
              {t(locale, "nav.aztec")}
            </a>
            <a
              href="#threat-sim"
              className="whitespace-nowrap rounded-lg px-2.5 py-2 text-ui text-ink-2 transition-colors hover:bg-ink/5 hover:text-ink"
            >
              {t(locale, "nav.threatSim")}
            </a>
            <a
              href="#pragma-graph"
              className="whitespace-nowrap rounded-lg px-2.5 py-2 text-ui text-ink-2 transition-colors hover:bg-ink/5 hover:text-ink"
            >
              {t(locale, "nav.pragma")}
            </a>
            <a
              href="#six-walls"
              className="whitespace-nowrap rounded-lg px-2.5 py-2 text-ui text-ink-2 transition-colors hover:bg-ink/5 hover:text-ink"
            >
              {t(locale, "nav.walls")}
            </a>
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div
            role="group"
            aria-label={t(locale, "a11y.languageToggle")}
            className="inline-flex shrink-0 items-center rounded-full border border-hairline-strong bg-sunken p-0.5"
          >
            <button
              type="button"
              aria-pressed={locale === "en-GB"}
              onClick={() => onLocaleChange("en-GB")}
              className={`min-h-9 rounded-full px-3 text-micro font-medium transition-colors ${
                locale === "en-GB"
                  ? "bg-teal text-paper"
                  : "text-ink-2 hover:text-ink"
              }`}
            >
              EN
            </button>
            <button
              type="button"
              aria-pressed={locale === "cy-GB"}
              onClick={() => onLocaleChange("cy-GB")}
              className={`min-h-9 rounded-full px-3 text-micro font-medium transition-colors ${
                locale === "cy-GB"
                  ? "bg-teal text-paper"
                  : "text-ink-2 hover:text-ink"
              }`}
            >
              CY
            </button>
          </div>

          <button
            type="button"
            onClick={onOpenWallet}
            className="btn-secondary min-h-10 shrink-0 whitespace-nowrap px-3.5 text-ui"
          >
            <Wallet aria-hidden="true" className="h-4 w-4 text-gold" />
            <span className="hidden sm:inline">{t(locale, "nav.wallet")}</span>
            <span className="rounded-full bg-sunken px-2 py-0.5 font-mono text-micro tabular-nums text-ink">
              {cachedCount}
            </span>
          </button>

          <span
            className="hidden shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-hairline bg-panel px-2.5 py-1.5 font-mono text-micro text-ink-2 xl:inline-flex"
            title="PWA status"
          >
            {isOffline ? (
              <WifiOff aria-hidden="true" className="h-3.5 w-3.5 text-warn" />
            ) : (
              <Wifi aria-hidden="true" className="h-3.5 w-3.5 text-ok" />
            )}
            <span>
              {isOffline ? t(locale, "nav.offlineBadge") : t(locale, "nav.onlineBadge")}
            </span>
          </span>

          <a
            href="#threat-sim"
            className="hidden min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-btn px-4 py-2 text-ui font-semibold text-btn-ink transition-colors hover:bg-btn-hover hover:text-btn-ink-hover md:inline-flex"
          >
            <ShieldCheck aria-hidden="true" className="h-4 w-4" />
            <span>{t(locale, "nav.runProofs")}</span>
          </a>
        </div>
      </div>
    </header>
  );
}
