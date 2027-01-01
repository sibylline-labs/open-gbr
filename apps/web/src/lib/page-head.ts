/** Page titles, descriptions, link-preview tags and social-card specs, shared by routes and the asset renderer. */

export const SITE_ORIGIN = "https://opengbr.sibylline.group";

export interface SocialCardStat {
  readonly value: string;
  readonly label: string;
}

export interface SocialCardSpec {
  readonly badge: string;
  readonly line1: string;
  readonly line2Prefix: string;
  readonly line2Emphasis: string;
  readonly subtitle: string;
  readonly stats: readonly [SocialCardStat, SocialCardStat, SocialCardStat];
  readonly footerNote: string;
}

export type PageRoutePath =
  | "/"
  | "/results"
  | "/checkout"
  | "/tickets"
  | "/account"
  | "/developers"
  | "/oauth/consent"
  | "/ceremony"
  | "/live"
  | "/support"
  | "/proofs"
  | "/architecture"
  | "/cost-of-ownership"
  | "/open-letter"
  | "/docs";

export interface PageHead {
  readonly path: PageRoutePath;
  readonly title: string;
  readonly description: string;
  readonly image: `/${string}.png`;
  readonly imageAlt: string;
  readonly card: SocialCardSpec;
}

export const PAGE_HEADS: Readonly<Record<PageRoutePath, PageHead>> = {
  "/": {
    path: "/",
    title: "Open GBR — UK train tickets, with no booking fee",
    description:
      "Search trains between any two Great Britain stations, split tickets for less with no booking fee, and get a test eTicket. An open-source demonstrator.",
    image: "/og-image.png",
    imageAlt:
      "Open GBR. UK train tickets, with no booking fee. All 2,632 GB stations, £0-fee split ticketing and RSPS3001 test eTickets.",
    card: {
      badge: "MIT licensed",
      line1: "UK train tickets,",
      line2Prefix: "with ",
      line2Emphasis: "no booking fee",
      subtitle: "An open-source UK national rail retail reference",
      stats: [
        { value: "All 2,632", label: "GB stations" },
        { value: "£0 fee", label: "split ticketing" },
        { value: "RSPS3001", label: "real-format test eTickets" },
      ],
      footerNote: "Demonstrator: not valid for travel",
    },
  },
  "/results": {
    path: "/results",
    title: "Trains and fares | Open GBR",
    description:
      "Compare trains and fares between any two Great Britain stations, with cheaper split tickets found for you and no booking fee.",
    image: "/og/results.png",
    imageAlt:
      "Open GBR Trains and fares. Compare UK rail fares, split for less. All 2,632 GB stations, £0-fee split finder and Railcard discounts shown.",
    card: {
      badge: "£0 Split Ticketing",
      line1: "Compare UK rail fares,",
      line2Prefix: "",
      line2Emphasis: "split for less",
      subtitle: "Published National Rail timetables, Railcard discounts & zero booking fee",
      stats: [
        { value: "All 2,632", label: "GB stations" },
        { value: "£0 fee", label: "automatic split finder" },
        { value: "Railcards", label: "discount receipts shown" },
      ],
      footerNote: "Demonstrator: not valid for travel",
    },
  },
  "/checkout": {
    path: "/checkout",
    title: "Checkout | Open GBR",
    description:
      "Review your journey and approve it with a passkey to get a watermarked test eTicket. No booking fee, and no real payment is taken.",
    image: "/og/checkout.png",
    imageAlt:
      "Open GBR Checkout. Passkey checkout, zero booking fee. WebAuthn mandate approval, no real payment taken and instant RSPS3001 test eTicket.",
    card: {
      badge: "Passkey Test Checkout",
      line1: "Passkey checkout,",
      line2Prefix: "",
      line2Emphasis: "zero booking fee",
      subtitle: "Approve a test journey with WebAuthn to mint a watermarked RSPS3001 eTicket",
      stats: [
        { value: "WebAuthn", label: "passkey mandate flow" },
        { value: "£0 fee", label: "no real payment taken" },
        { value: "RSPS3001", label: "instant test eTicket" },
      ],
      footerNote: "Demonstrator: not valid for travel",
    },
  },
  "/tickets": {
    path: "/tickets",
    title: "My tickets | Open GBR",
    description:
      "Your saved test eTickets, ready to open offline, with a PDF, an Apple Wallet pass and Delay Repay claims.",
    image: "/og/tickets.png",
    imageAlt:
      "Open GBR My tickets. Your rail eTickets, ready offline. RSPS3001 Type 06 test Aztec barcodes, offline wallet, PDF, Apple Wallet and Delay Repay.",
    card: {
      badge: "Offline Wallet",
      line1: "Your rail eTickets,",
      line2Prefix: "",
      line2Emphasis: "ready offline",
      subtitle: "RSPS3001 Aztec barcodes, printable PDFs, Apple Wallet & Delay Repay claims",
      stats: [
        { value: "RSPS3001", label: "Type 06 test Aztec" },
        { value: "Offline", label: "cached in browser" },
        { value: "PDF + Pass", label: "Apple Wallet & claims" },
      ],
      footerNote: "Demonstrator: not valid for travel",
    },
  },
  "/account": {
    path: "/account",
    title: "Your account | Open GBR",
    description:
      "Sign in or create an account with a passkey: no password, and no name or email address to give.",
    image: "/og/account.png",
    imageAlt:
      "Open GBR Account. Passkey sign-in, private vault. Zero passwords, cross-device ticket sync, saved Railcards and full account export or deletion.",
    card: {
      badge: "Private Vault · Passkeys",
      line1: "Passkey sign-in,",
      line2Prefix: "",
      line2Emphasis: "private rail vault",
      subtitle: "Zero passwords, cross-device eTicket sync, saved Railcards & one-click export",
      stats: [
        { value: "Passkeys", label: "no password required" },
        { value: "1 Vault", label: "private SQLite DO per user" },
        { value: "Export", label: "own & delete your data" },
      ],
      footerNote: "Zero tracking · Open source",
    },
  },
  "/developers": {
    path: "/developers",
    title: "Build on Open GBR | Open GBR",
    description:
      "Register an app to use UK train times and fares from your own site or server, with no shared key.",
    image: "/og/developers.png",
    imageAlt:
      "Open GBR Developers. Build your own rail frontend, with no shared key. Register an app with exact-origin CORS, OAuth grants and UK rail fares API.",
    card: {
      badge: "Bring Your Own Frontend",
      line1: "Build on UK rail,",
      line2Prefix: "with ",
      line2Emphasis: "no shared key",
      subtitle: "Register your own site or server with exact-origin CORS & live fares API",
      stats: [
        { value: "Exact CORS", label: "origin-bound app registry" },
        { value: "Zero keys", label: "no shared API secrets" },
        { value: "All 2,632", label: "stations, fares & live rail" },
      ],
      footerNote: "Developer app registry",
    },
  },
  "/oauth/consent": {
    path: "/oauth/consent",
    title: "Sign in to an app | Open GBR",
    description:
      "Another app is asking to use your Open GBR account. See what it asks for, then allow it or refuse.",
    image: "/og/oauth-consent.png",
    imageAlt:
      "Open GBR Sign in to an app. You choose what an app may see. Each thing it asks for is listed, and nothing is shared until you allow it.",
    card: {
      badge: "Sign in to an app",
      line1: "You choose",
      line2Prefix: "what an ",
      line2Emphasis: "app may see",
      subtitle: "Each thing an app asks for is listed, and nothing is shared until you allow it",
      stats: [
        { value: "Allow", label: "or refuse, on this site" },
        { value: "5 minutes", label: "life of an access token" },
        { value: "OAuth 2.1", label: "with PKCE, no password" },
      ],
      footerNote: "Consent on Open GBR",
    },
  },
  "/ceremony": {
    path: "/ceremony",
    title: "Approve a request | Open GBR",
    description:
      "Another app is asking you to buy a ticket or claim Delay Repay. See the route and the exact price, then approve it with your passkey.",
    image: "/og/ceremony.png",
    imageAlt:
      "Open GBR Approve a request. You approve every purchase. The route and the exact price are shown here, and only your passkey can say yes.",
    card: {
      badge: "Approve a request",
      line1: "You approve",
      line2Prefix: "every ",
      line2Emphasis: "purchase",
      subtitle: "The route and the exact price are shown here, and only your passkey can say yes",
      stats: [
        { value: "Passkey", label: "signed on this site" },
        { value: "10 minutes", label: "to approve or let it go" },
        { value: "Once", label: "is all it can be used" },
      ],
      footerNote: "Demonstrator: not valid for travel",
    },
  },
  "/live": {
    path: "/live",
    title: "Live trains | Open GBR",
    description:
      "A live map of trains in Great Britain, with departure boards, delays and what Delay Repay would pay back.",
    image: "/og/live.png",
    imageAlt:
      "Open GBR Live trains. Every GB train, tracked live. 2,632 live station boards, TD signal berth diagrams and live Delay Repay bands.",
    card: {
      badge: "Live National Rail",
      line1: "Every GB train,",
      line2Prefix: "",
      line2Emphasis: "tracked live",
      subtitle: "Real-time departure boards, signal berths & Delay Repay bands across Britain",
      stats: [
        { value: "2,632", label: "live station boards" },
        { value: "TD berths", label: "live signalling maps" },
        { value: "Delay Repay", label: "band calculated live" },
      ],
      footerNote: "Network Rail & RDM feeds",
    },
  },
  "/support": {
    path: "/support",
    title: "Help with your journey | Open GBR",
    description:
      "Ask about UK rail fares, split tickets, late trains and Delay Repay. Nothing is bought or claimed until you sign for it.",
    image: "/og/support.png",
    imageAlt:
      "Open GBR Help. Ask about your journey, sign for it yourself. Fares, late trains and Delay Repay looked up for you, in English and Welsh.",
    card: {
      badge: "Help \u00b7 EN + CY",
      line1: "Ask about your journey,",
      line2Prefix: "",
      line2Emphasis: "sign for it yourself",
      subtitle: "Fares, late trains & Delay Repay looked up for you, each with its source",
      stats: [
        { value: "You sign", label: "every purchase & claim" },
        { value: "EN + CY", label: "English and Welsh" },
        { value: "Offline", label: "ticket numbers & key rules" },
      ],
      footerNote: "Demonstrator: not valid for travel",
    },
  },
  "/proofs": {
    path: "/proofs",
    title: "Proofs: Try to Break It | Open GBR",
    description:
      "Tamper a real RSPS3001 ticket barcode bit-by-bit, break a live Pragma 2.0 architectural boundary, or nudge a Spend Mandate by +1p against the live Worker.",
    image: "/og/proofs.png",
    imageAlt:
      "Open GBR Proofs. Proper tickets, proper architecture — test both. Live RSPS3001 barcode tamper lab, Pragma 2.0 architecture verifier and +£0.01 Spend Mandate check.",
    card: {
      badge: "Try to Break It",
      line1: "Proper tickets, proper",
      line2Prefix: "",
      line2Emphasis: "architecture \u2014 test both",
      subtitle: "Tamper an RSPS3001 barcode, break a Pragma 2.0 boundary, or cheat a Spend Mandate",
      stats: [
        { value: "RSPS3001", label: "real-format Aztec lab" },
        { value: "Pragma 2.0", label: "live architecture verifier" },
        { value: "+£0.01", label: "live 403 Mandate check" },
      ],
      footerNote: "Hands-on interactive proofs",
    },
  },
  "/architecture": {
    path: "/architecture",
    title: "Architecture | Open GBR",
    description:
      "How Open GBR fits together: ten Cloudflare Workers, the checks on every boundary and the real-world walls it does not cross.",
    image: "/og/architecture.png",
    imageAlt:
      "Open GBR Architecture. Ten Workers, zero fluff, honest walls. Live Pragma 2.0 trust-boundary graph and the six walls to Euston\u2019s barriers.",
    card: {
      badge: "Pragma 2.0 · 10 Workers",
      line1: "Ten Workers, zero fluff,",
      line2Prefix: "",
      line2Emphasis: "honest walls",
      subtitle: "Live Pragma 2.0 trust-boundary graph & the 6 walls to Euston\u2019s barriers",
      stats: [
        { value: "10 Workers", label: "Cloudflare edge stack" },
        { value: "Pragma 2.0", label: "verified trust boundaries" },
        { value: "6 walls", label: "honest accreditation scope" },
      ],
      footerNote: "Open-source reference topology",
    },
  },
  "/cost-of-ownership": {
    path: "/cost-of-ownership",
    title: "Cost of Ownership: £804m Itemised | Open GBR",
    description:
      "Itemised 10-year hosting, multi-cloud failover, zero-RPO database, 24/7 SRE and card-acquiring receipts vs. DFTO 069/25\u2019s \u00a3804m ceiling.",
    image: "/og/cost-of-ownership.png",
    imageAlt:
      "Open GBR Cost of Ownership. The £804m rail myth, itemised line by line. £3.5m–£5.8m 10-year multi-cloud infra, £22m–£33m all-in tech and 24/7 SRE, £500m+ still unexplained.",
    card: {
      badge: "DFTO 069/25 · The Receipts",
      line1: "The \u00a3804m rail myth,",
      line2Prefix: "",
      line2Emphasis: "itemised line by line",
      subtitle: "Multi-cloud hosting, zero-RPO DB, 24/7 SRE & card acquiring \u2014 the real math",
      stats: [
        { value: "\u00a33.5m\u2013\u00a35.8m", label: "10-yr multi-cloud infra" },
        { value: "\u00a322m\u2013\u00a333m", label: "10-yr all-in tech + SRE" },
        { value: "\u00a3500m+", label: "still unexplained" },
      ],
      footerNote: "Primary-source TCO breakdown",
    },
  },
  "/open-letter": {
    path: "/open-letter",
    title: "Open Letter and Write to Your MP | Open GBR",
    description:
      "Look up your UK MP by postcode, send them the receipts on DFTO 069/25\u2019s \u00a3804m rail retail tender, and sign the public open letter for open-source Great British Railways software.",
    image: "/og/open-letter.png",
    imageAlt:
      "Open GBR Open Letter. Public money, public code for UK rail. Look up your local MP, email the DFTO 069/25 receipts, and add your verified name to the open letter.",
    card: {
      badge: "DFTO 069/25 · Open Letter",
      line1: "Public money,",
      line2Prefix: "",
      line2Emphasis: "public code for UK rail",
      subtitle: "Look up your MP, send the £804m tender receipts & sign the open letter",
      stats: [
        { value: "650 MPs", label: "live Parliament lookup" },
        { value: "£804m", label: "DFTO 069/25 ceiling" },
        { value: "MIT £0", label: "working open reference" },
      ],
      footerNote: "Constituent letter & open record",
    },
  },
  "/docs": {
    path: "/docs",
    title: "Developer guide | Open GBR",
    description:
      "Run Open GBR yourself, call its rail API and connect an AI agent over MCP. MIT-licensed and open source.",
    image: "/og/docs.png",
    imageAlt:
      "Open GBR Developer guide. Run UK rail retail, or wire an agent. 11 MCP tools over Streamable HTTP, zero-key local boot and MIT license.",
    card: {
      badge: "API · MCP · MIT",
      line1: "Run UK rail retail,",
      line2Prefix: "or ",
      line2Emphasis: "wire an agent",
      subtitle: "Open HTTP API, Streamable HTTP MCP server & self-hosting guide",
      stats: [
        { value: "11 MCP tools", label: "Streamable HTTP server" },
        { value: "Zero keys", label: "boots locally in seconds" },
        { value: "MIT", label: "fork & deploy anywhere" },
      ],
      footerNote: "Developer & agent integration",
    },
  },
};

export const HOME_PAGE: PageHead = PAGE_HEADS["/"];

/** Tags that are the same on every page. */
export const SITE_META = [
  { property: "og:type", content: "website" },
  { property: "og:site_name", content: "Open GBR" },
  { property: "og:locale", content: "en_GB" },
  { property: "og:image:width", content: "1200" },
  { property: "og:image:height", content: "630" },
  { property: "og:image:type", content: "image/png" },
  { name: "twitter:card", content: "summary_large_image" },
];

/**
 * The tags one page owns. The router lets a page's `meta` replace the root's but adds `links` up,
 * so the canonical link belongs here and never on the root.
 */
export function pageHead({ path, title, description, image, imageAlt }: PageHead) {
  const url = `${SITE_ORIGIN}${path}`;
  const imageUrl = `${SITE_ORIGIN}${image}`;
  return {
    meta: [
      { title },
      { name: "description", content: description },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { property: "og:url", content: url },
      { property: "og:image", content: imageUrl },
      { property: "og:image:alt", content: imageAlt },
      { name: "twitter:title", content: title },
      { name: "twitter:description", content: description },
      { name: "twitter:image", content: imageUrl },
      { name: "twitter:image:alt", content: imageAlt },
    ],
    links: [{ rel: "canonical", href: url }],
  };
}

export const routeHead = (path: PageRoutePath) => pageHead(PAGE_HEADS[path]);
