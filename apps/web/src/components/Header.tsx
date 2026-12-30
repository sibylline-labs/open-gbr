import { Wallet } from "lucide-react";
import { t, type Locale } from "../lib/i18n.ts";
import { NAV_ROUTES, type ViewId } from "../lib/views.ts";
import { BrandMark } from "./BrandMark.tsx";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/banner";
import { NavHeader } from "@/components/ui/nav-header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SkinSwitcher } from "@/components/ui/skin-switcher";
import { Status } from "@/components/ui/status";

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
  const preferences = (
    <>
      <Status live tone={isOffline ? "quiet" : "good"} className="whitespace-nowrap">
        {isOffline ? t(locale, "nav.offlineBadge") : t(locale, "nav.onlineBadge")}
      </Status>
      <SkinSwitcher inUrl label={t(locale, "a11y.skinToggle")} className="lg:w-76" />
      <SegmentedControl
        size="sm"
        aria-label={t(locale, "a11y.languageToggle")}
        value={locale}
        onValueChange={onLocaleChange}
        options={[
          { value: "en-GB", label: "EN" },
          { value: "cy-GB", label: "CY" },
        ]}
        className="lg:w-28"
      />
    </>
  );

  return (
    <div className="site-masthead sticky top-0 z-40">
      <Banner label={t(locale, "demo.label")}>
        <strong className="font-semibold">{t(locale, "demo.lead")}</strong> {t(locale, "demo.message")}{" "}
        <a href="/architecture" className="whitespace-nowrap">
          {t(locale, "demo.why")}
        </a>
      </Banner>
      {/* Six links and these controls do not share one row, so on a desktop they take a row of their own. */}
      <div className="reg-masthead hidden border-b-0 lg:block">
        <div className="mx-auto flex max-w-site items-center justify-end gap-3 px-6 pt-2">{preferences}</div>
      </div>
      <NavHeader
        brand={
          <a
            href="/"
            className="flex shrink-0 items-center gap-2.5 font-display text-lead font-medium whitespace-nowrap text-ink no-underline"
          >
            <BrandMark />
            {t(locale, "nav.brand")}
          </a>
        }
        items={NAV_ROUTES.map((route) => ({ href: route.href, label: t(locale, route.labelKey) }))}
        current={NAV_ROUTES.find((route) => route.view === view)?.href ?? ""}
        navLabel={t(locale, "a11y.primaryNav")}
        menuLabel={t(locale, "a11y.menu")}
        closeLabel={t(locale, "a11y.closeMenu")}
        preferences={<div className="grid gap-3 lg:hidden">{preferences}</div>}
        actions={
          <Button onClick={onOpenWallet}>
            <Wallet aria-hidden="true" className="text-accent" />
            <span className="max-sm:sr-only">{t(locale, "nav.wallet")}</span>
            <span className="font-mono text-micro tabular-nums">{cachedCount}</span>
          </Button>
        }
      />
    </div>
  );
}
