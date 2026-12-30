import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, type ReactNode } from "react";
import { t } from "../lib/i18n.ts";
import { useApp } from "./AppState.tsx";
import { BackfillNoticeModal } from "./BackfillNoticeModal.tsx";
import { Footer } from "./Footer.tsx";
import { Header } from "./Header.tsx";

/** The banner, navigation and footer around every page. They stay put while the page between them changes. */
export function AppShell({ children }: { readonly children: ReactNode }) {
  const { locale } = useApp();
  const main = useRef<HTMLElement>(null);
  const pathname = useRouterState({ select: (state) => state.resolvedLocation?.pathname ?? state.location.pathname });
  const shown = useRef(pathname);

  // A full page load moves focus to the new page by itself. A client navigation has to be told to.
  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    if (!window.location.hash) main.current?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <div className="reg-paper relative flex min-h-screen flex-col">
      <a href="#main-content" className="skip-link">
        {t(locale, "a11y.skipToMain")}
      </a>
      <Header pathname={pathname} />
      <main ref={main} id="main-content" tabIndex={-1} className="flex-1 outline-none">
        {children}
      </main>
      <Footer locale={locale} />
      <BackfillNoticeModal />
    </div>
  );
}
