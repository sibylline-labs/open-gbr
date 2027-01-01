import type { LinkProps } from "@tanstack/react-router";
import type { TranslationKey } from "./i18n.ts";

export interface NavRoute {
  readonly href: NonNullable<LinkProps["to"]>;
  readonly labelKey: TranslationKey;
  /** For engineers rather than passengers, so it is drawn quieter. */
  readonly quiet?: boolean;
  /** Pages reached from this one, which keep it marked as current. */
  readonly within?: readonly string[];
}

export const NAV_ROUTES: readonly NavRoute[] = [
  { href: "/", labelKey: "nav.buy", within: ["/results", "/checkout"] },
  { href: "/live", labelKey: "nav.live" },
  { href: "/tickets", labelKey: "nav.tickets" },
  { href: "/account", labelKey: "nav.account" },
  { href: "/proofs", labelKey: "nav.proofs", quiet: true },
  { href: "/architecture", labelKey: "nav.architecture", quiet: true },
  { href: "/cost-of-ownership", labelKey: "nav.costOfOwnership", quiet: true },
  { href: "/open-letter", labelKey: "nav.openLetter", quiet: true },
  { href: "/docs", labelKey: "nav.docs", quiet: true, within: ["/developers"] },
];

export const currentNav = (pathname: string): string =>
  NAV_ROUTES.find(
    ({ href, within }) =>
      href === pathname || within?.includes(pathname) || (href === "/docs" && pathname.startsWith("/docs/")),
  )?.href ?? "";
