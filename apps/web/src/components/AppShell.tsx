import { useRouterState } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { routeContext } from "../lib/chat-context.ts";
import { isFilmOffered, markFilmOffered } from "../lib/film.ts";
import { t } from "../lib/i18n.ts";
import { usePendingOrders } from "../lib/orders.ts";
import { useApp } from "./AppState.tsx";
import { type FilmOpening, FilmDialog } from "./FilmDialog.tsx";
import { Footer } from "./Footer.tsx";
import { Header } from "./Header.tsx";
import { HelpDrawer } from "./chat/HelpDrawer.tsx";

/** The banner, navigation and footer around every page. They stay put while the page between them changes. */
export function AppShell({ children }: { readonly children: ReactNode }) {
  const { locale, tickets, forgetReplaced } = useApp();
  const pendingOrders = usePendingOrders();
  const main = useRef<HTMLElement>(null);
  const pathname = useRouterState({ select: (state) => state.resolvedLocation?.pathname ?? state.location.pathname });
  const shown = useRef(pathname);
  const location = useRouterState({ select: (state) => state.resolvedLocation ?? state.location });
  const route = useMemo(() => routeContext(location.pathname, location.search, tickets, pendingOrders), [location, tickets, pendingOrders]);
  // The address the drawer was opened on. A link followed from inside it changes the address, and so closes it.
  const [helpOn, setHelpOn] = useState<string | null>(null);

  const [film, setFilm] = useState<FilmOpening | null>(null);

  // Offered once to each new visitor. Only the browser knows who is new, so the server never draws it.
  useEffect(() => {
    if (!isFilmOffered()) setFilm("offered");
  }, []);
  const closeFilm = () => {
    markFilmOffered();
    setFilm(null);
  };

  // A full page load moves focus to the new page by itself. A client navigation has to be told to.
  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    if (!window.location.hash) main.current?.focus({ preventScroll: true });
  }, [pathname]);

  // A refusal raised on one page is not the next page's to show, whether or not the first page had a place for it.
  // The address asked for, not the one shown: a page that loads slowly is drawn with the refusal before the address settles.
  const asked = useRouterState({ select: (state) => state.location.pathname });
  useEffect(() => forgetReplaced, [asked, forgetReplaced]);

  return (
    <div className="reg-paper relative flex min-h-screen flex-col">
      <a href="#main-content" className="skip-link">
        {t(locale, "a11y.skipToMain")}
      </a>
      <Header pathname={pathname} onHelp={() => setHelpOn(location.href)} onFilm={() => setFilm("asked")} />
      <main ref={main} id="main-content" tabIndex={-1} className="flex-1 outline-none">
        {children}
      </main>
      <Footer locale={locale} />
      {/* A new one for each address, so the old one is not still fading over the page a link in it led to. */}
      <HelpDrawer key={location.href} open={helpOn === location.href} onOpenChange={(open) => setHelpOn(open ? location.href : null)} route={route} />
      <FilmDialog opening={film} onClose={closeFilm} />
    </div>
  );
}
