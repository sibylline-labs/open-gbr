import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { AppShell } from "../components/AppShell.tsx";
import { AppStateProvider } from "../components/AppState.tsx";
import { ConciergeProvider } from "../components/chat/ConciergeState.tsx";
import { NotFound } from "../components/NotFound.tsx";
import { SKIN_BOOT_SCRIPT } from "@/lib/sibylline-skin";
import { HOME_PAGE, pageHead, SITE_META } from "@/lib/page-head";
import appCss from "../styles/app.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, interactive-widget=resizes-content" },
      { name: "theme-color", content: "#0d2e2b" },
      ...SITE_META,
      // A page with no head of its own, such as "not found", previews as the site.
      ...pageHead(HOME_PAGE).meta,
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "icon", type: "image/png", sizes: "32x32", href: "/favicon-32x32.png" },
      { rel: "icon", type: "image/svg+xml", href: "/icon.svg" },
      { rel: "apple-touch-icon", sizes: "180x180", href: "/apple-touch-icon.png" },
    ],
  }),
  shellComponent: RootDocument,
  component: Root,
  notFoundComponent: NotFound,
});

function Root() {
  return (
    <AppStateProvider>
      <ConciergeProvider>
        <AppShell>
          <Outlet />
        </AppShell>
      </ConciergeProvider>
    </AppStateProvider>
  );
}

function RootDocument({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="en-GB" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: SKIN_BOOT_SCRIPT }} />
        <HeadContent />
      </head>
      <body className="reg-paper">
        {children}
        <Scripts />
      </body>
    </html>
  );
}
