import { Link } from "@tanstack/react-router";
import { Wallet } from "lucide-react";
import { t } from "../lib/i18n.ts";
import { currentNav, NAV_ROUTES } from "../lib/nav.ts";
import { useApp } from "./AppState.tsx";
import { BrandMark } from "./BrandMark.tsx";
import { Banner } from "@/components/ui/banner";
import { buttonVariants } from "@/components/ui/button";
import { NavHeader } from "@/components/ui/nav-header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SkinSwitcher } from "@/components/ui/skin-switcher";
import { Status } from "@/components/ui/status";

export function Header({ pathname }: { readonly pathname: string }) {
  const { locale, setLocale, tickets, isOffline } = useApp();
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
        onValueChange={setLocale}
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
        <Link to="/architecture" className="whitespace-nowrap">
          {t(locale, "demo.why")}
        </Link>
      </Banner>
      {/* Six links and these controls do not share one row, so on a desktop they take a row of their own. */}
      <div className="reg-masthead hidden border-b-0 lg:block">
        <div className="mx-auto flex max-w-site items-center justify-end gap-3 px-6 pt-2">{preferences}</div>
      </div>
      <NavHeader
        brand={
          <Link
            to="/"
            className="flex shrink-0 items-center gap-2.5 font-display text-lead font-medium whitespace-nowrap text-ink no-underline"
          >
            <BrandMark />
            {t(locale, "nav.brand")}
          </Link>
        }
        items={NAV_ROUTES.map(({ href, labelKey, quiet = false }) => ({ href, label: t(locale, labelKey), quiet }))}
        renderLink={({ href, ...props }) => <Link to={href} {...props} />}
        current={currentNav(pathname)}
        navLabel={t(locale, "a11y.primaryNav")}
        menuLabel={t(locale, "a11y.menu")}
        closeLabel={t(locale, "a11y.closeMenu")}
        preferences={<div className="grid gap-3 lg:hidden">{preferences}</div>}
        actions={
          <Link to="/tickets" className={buttonVariants({ variant: "secondary" })}>
            <Wallet aria-hidden="true" className="text-accent" />
            <span className="max-sm:sr-only">{t(locale, "nav.wallet")}</span>
            <span className="font-mono text-micro tabular-nums">{tickets?.length ?? 0}</span>
          </Link>
        }
      />
    </div>
  );
}
