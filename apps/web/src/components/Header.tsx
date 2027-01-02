import { Link } from "@tanstack/react-router";
import { MessageCircleQuestionMark, Play, Wallet } from "lucide-react";
import { t } from "../lib/i18n.ts";
import { currentNav, NAV_ROUTES } from "../lib/nav.ts";
import { useApp } from "./AppState.tsx";
import { BrandMark } from "./BrandMark.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { NavHeader } from "@/components/ui/nav-header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SkinSwitcher } from "@/components/ui/skin-switcher";
import { Status } from "@/components/ui/status";

export interface HeaderProps {
  readonly pathname: string;
  readonly onHelp: () => void;
  readonly onFilm: () => void;
}

export function Header({ pathname, onHelp, onFilm }: HeaderProps) {
  const { locale, setLocale, tickets, isOffline } = useApp();
  const preferences = (
    <>
      <Status live tone={isOffline ? "quiet" : "good"} className="whitespace-nowrap">
        {isOffline ? t(locale, "nav.offlineBadge") : t(locale, "nav.onlineBadge")}
      </Status>
      <SkinSwitcher
        inUrl
        label={t(locale, "a11y.skinToggle")}
        className="lg:w-auto lg:shrink-0 xl:w-76 [&_button]:whitespace-nowrap lg:[&_button]:px-2 xl:[&_button]:px-3"
      />
      <SegmentedControl
        size="sm"
        aria-label={t(locale, "a11y.languageToggle")}
        value={locale}
        onValueChange={setLocale}
        options={[
          { value: "en-GB", label: "EN" },
          { value: "cy-GB", label: "CY" },
        ]}
        className="lg:w-auto lg:shrink-0 xl:w-28 [&_button]:whitespace-nowrap lg:[&_button]:px-2 xl:[&_button]:px-3"
      />
    </>
  );

  const isHelpPage = pathname === "/support";
  const help = (size: "sm" | "md", className: string) =>
    !isHelpPage && (
      <Button size={size} aria-haspopup="dialog" onClick={onHelp} className={`group ${className}`.trim()}>
        <MessageCircleQuestionMark aria-hidden="true" className="text-accent group-hover:text-inherit" />
        <span className="max-sm:sr-only">{t(locale, "chat.help")}</span>
      </Button>
    );

  const film = (className: string) => (
    <Button variant="primary" aria-haspopup="dialog" onClick={onFilm} className={className}>
      <Play aria-hidden="true" />
      {t(locale, "film.watch")}
    </Button>
  );

  const brandLink = (
    <Link
      to="/"
      className="flex shrink-0 items-center gap-2.5 font-display text-lead font-medium whitespace-nowrap text-ink no-underline"
    >
      <BrandMark />
      {t(locale, "nav.brand")}
    </Link>
  );

  return (
    <>
      <div className="site-masthead sticky top-0 z-40">
        {/* Brand and preference controls sit on the upper row on desktop so all nav links stay on one line. */}
        <div className="reg-masthead hidden border-b-0 xl:block">
          <div className="mx-auto flex max-w-site items-center gap-3 px-6 pt-2">
            <div className="mr-auto shrink-0">{brandLink}</div>
            {preferences}
            {help("sm", "")}
          </div>
        </div>
        <NavHeader
          brand={
            <div data-masthead-desktop-moved className="xl:hidden">
              {brandLink}
            </div>
          }
          items={NAV_ROUTES.map(({ href, labelKey, quiet = false }) => ({ href, label: t(locale, labelKey), quiet }))}
          renderLink={({ href, ...props }) => <Link to={href} {...props} />}
          current={currentNav(pathname)}
          navLabel={t(locale, "a11y.primaryNav")}
          menuLabel={t(locale, "a11y.menu")}
          closeLabel={t(locale, "a11y.closeMenu")}
          preferences={
            <div data-masthead-desktop-moved className="grid gap-3 lg:flex lg:items-center lg:gap-2 xl:hidden">
              {preferences}
            </div>
          }
          actions={
            <>
              {help("md", "max-sm:px-3 lg:px-2.5 xl:hidden")}
              {film("max-md:hidden lg:px-2.5 xl:px-3.5")}
              <Link to="/tickets" className={buttonVariants({ variant: "secondary", className: "group max-sm:px-3 lg:px-2.5 xl:px-3.5" })}>
                <Wallet aria-hidden="true" className="text-accent group-hover:text-inherit" />
                <span className="max-sm:sr-only">{t(locale, "nav.wallet")}</span>
                <span className="font-mono text-micro tabular-nums">{tickets?.filter(({ ended }) => ended === undefined).length ?? 0}</span>
              </Link>
            </>
          }
        />
      </div>
      {/* A phone's bar has no room for a fifth control, so there the film has a strip of its own that scrolls away with the page.
          The help page goes without: with the keyboard open it needs the height for its conversation. */}
      {!isHelpPage && film("w-full rounded-none md:hidden")}
    </>
  );
}
