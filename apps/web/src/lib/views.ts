import type { TranslationKey } from "./i18n.ts";

/** What the app shell renders between the header and the footer. */
export type ViewId =
  | "home"
  | "live"
  | "tickets"
  | "proofs"
  | "architecture"
  | "docs"
  | "missing";

export interface NavRoute {
  readonly view: ViewId;
  readonly href: string;
  readonly labelKey: TranslationKey;
}

export const NAV_ROUTES: readonly NavRoute[] = [
  { view: "home", href: "/", labelKey: "nav.plan" },
  { view: "live", href: "/live", labelKey: "nav.live" },
  { view: "tickets", href: "/tickets", labelKey: "nav.tickets" },
  { view: "proofs", href: "/proofs", labelKey: "nav.proofs" },
  { view: "architecture", href: "/architecture", labelKey: "nav.architecture" },
  { view: "docs", href: "/docs", labelKey: "nav.docs" },
];
