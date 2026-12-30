import { createRootRoute, HeadContent, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { OpenGbrApp } from "../components/OpenGbrApp.tsx";
import { SKIN_BOOT_SCRIPT } from "../lib/skin.ts";
import appCss from "../styles/app.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "theme-color", content: "#0d2e2b" },
      { title: "Open GBR — Taxpayer Rail Retail Reference (DFTO 069/25)" },
      {
        name: "description",
        content:
          "MIT-licensed UK national rail retail reference: £0-fee Condition 19 split-ticketing, live Darwin departures, RSPS3001 Aztec inspector, browser DST Seed Lab, and live Pragma 2.0 architecture graph.",
      },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "icon", type: "image/svg+xml", href: "/icon.svg" },
    ],
  }),
  shellComponent: RootDocument,
  notFoundComponent: () => <OpenGbrApp view="missing" />,
});

function RootDocument({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="en-GB" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: SKIN_BOOT_SCRIPT }} />
        <HeadContent />
      </head>
      <body className="bg-ground text-ink antialiased">
        {children}
        <Scripts />
      </body>
    </html>
  );
}
