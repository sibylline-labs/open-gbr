import { Wallet, Wifi, WifiOff } from "lucide-react";
import { t, type Locale } from "../lib/i18n.ts";
import { NAV_ROUTES, type ViewId } from "../lib/views.ts";
import { BrandMark } from "./BrandMark.tsx";
import { Badge } from "./ui/Badge.tsx";
import { Button } from "./ui/Button.tsx";
import { DemonstratorBanner } from "./ui/DemonstratorBanner.tsx";
import { NavHeader } from "./ui/NavHeader.tsx";
import { SegmentedControl } from "./ui/SegmentedControl.tsx";
import { SkinSwitcher } from "./ui/SkinSwitcher.tsx";

export interface HeaderProps {
  readonly locale: Locale;
  readonly view: ViewId;
  readonly onLocaleChange: (next: Locale) => void;
  readonly cachedCount: number;
  readonly isOffline: boolean;
  readonly onOpenWallet: () => void;
}

export function Header({
  locale,
  view,
  onLocaleChange,
  cachedCount,
  isOffline,
  onOpenWallet,
}: HeaderProps) {
  const StatusIcon = isOffline ? WifiOff : Wifi;

  return (
    <div className="site-masthead sticky top-0 z-40">
      <DemonstratorBanner
        label={t(locale, "demo.label")}
        phase={t(locale, "demo.phase")}
        lead={t(locale, "demo.lead")}
        message={t(locale, "demo.message")}
        linkLabel={t(locale, "demo.why")}
        href="/architecture"
      />
      <NavHeader
        brand={
          <a
            href="/"
            className="flex shrink-0 items-center gap-2.5 font-display text-lead font-medium whitespace-nowrap text-ink"
          >
            <BrandMark />
            {t(locale, "nav.brand")}
          </a>
        }
        items={NAV_ROUTES.map((route) => ({ href: route.href, label: t(locale, route.labelKey) }))}
        currentHref={NAV_ROUTES.find((route) => route.view === view)?.href ?? ""}
        navLabel={t(locale, "a11y.primaryNav")}
        menuLabel={t(locale, "a11y.menu")}
        closeLabel={t(locale, "a11y.closeMenu")}
        preferences={
          <>
            <Badge
              tone={isOffline ? "warn" : "ok"}
              icon={<StatusIcon aria-hidden="true" className="h-3.5 w-3.5" />}
              className="justify-self-start"
            >
              {isOffline ? t(locale, "nav.offlineBadge") : t(locale, "nav.onlineBadge")}
            </Badge>
            <SkinSwitcher label={t(locale, "a11y.skinToggle")} />
            <SegmentedControl
              label={t(locale, "a11y.languageToggle")}
              value={locale}
              onChange={onLocaleChange}
              size="sm"
              segments={[
                { value: "en-GB", label: "EN", lang: "en" },
                { value: "cy-GB", label: "CY", lang: "cy" },
              ]}
            />
          </>
        }
        actions={
          <Button onClick={onOpenWallet}>
            <Wallet aria-hidden="true" className="h-4 w-4 text-gold" />
            <span className="max-sm:sr-only">{t(locale, "nav.wallet")}</span>
            <span className="font-mono text-micro tabular-nums">{cachedCount}</span>
          </Button>
        }
      />
    </div>
  );
}
