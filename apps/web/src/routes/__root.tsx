import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { AppShell } from "../components/AppShell.tsx";
import { AppStateProvider } from "../components/AppState.tsx";
import { NotFound } from "../components/NotFound.tsx";
import { SKIN_BOOT_SCRIPT } from "@/lib/sibylline-skin";
import appCss from "../styles/app.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, interactive-widget=resizes-content" },
      { name: "theme-color", content: "#0d2e2b" },
      { title: "Open GBR: UK train tickets with no booking fee" },
      {
        name: "description",
        content:
          "Search trains between any two Great Britain stations, split tickets for less with no booking fee, and get a test eTicket. An open-source demonstrator.",
      },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "icon", type: "image/svg+xml", href: "/icon.svg" },
    ],
  }),
  shellComponent: RootDocument,
  component: Root,
  notFoundComponent: NotFound,
});

function Root() {
  return (
    <AppStateProvider>
      <AppShell>
        <Outlet />
      </AppShell>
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
