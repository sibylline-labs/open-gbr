/**
 * Single-source Information Architecture for Open GBR's site docs (`/docs/*`).
 *
 * Follows the 3-zone layout and 5-slot pillar block grammar:
 *   Zone 1: Start Here (Overview, Quickstart, Agent & MCP Setup)
 *   Zone 2: 4 Pillar Blocks (Overview -> Quickstart -> 3 Champion Guides -> Concepts [Origin Story ... Known limitations] -> Reference)
 *   Zone 3: Platform & Evaluation (All Guides, Architecture, Security & Custody, Six Real Walls, Self-Hosting & Ops, Agent Discovery)
 *
 * Kept pure (zero React/DOM imports) so build-free `scripts/audit-docs.ts` can import and verify it directly.
 */

export interface DocsSidebarItem {
  readonly label: string;
  readonly link?: string;
  readonly collapsed?: boolean;
  readonly items?: readonly DocsSidebarItem[];
}

export interface FlatDocLink {
  readonly label: string;
  readonly link: string;
  readonly section: string;
}

export const START_HERE_GROUP: DocsSidebarItem = {
  label: "Start Here",
  items: [
    { label: "Overview", link: "/docs" },
    { label: "Quickstart", link: "/docs/quickstart" },
    { label: "Agent & MCP Setup", link: "/docs/agent-setup" },
  ],
};

export const PILLAR_BLOCKS: readonly DocsSidebarItem[] = [
  {
    label: "Fares & Ticketing",
    items: [
      { label: "Overview", link: "/docs/ticketing" },
      { label: "Quickstart", link: "/docs/ticketing/quickstart" },
      { label: "Split-Ticket Pricing", link: "/docs/guides/split-ticket-pricing" },
      { label: "Issue & Verify eTickets", link: "/docs/guides/issue-verify-etickets" },
      { label: "Claim Delay Repay", link: "/docs/guides/claim-delay-repay" },
      { label: "Refund or Change", link: "/docs/guides/refund-change-ticket" },
      {
        label: "Concepts",
        collapsed: true,
        items: [
          { label: "Origin Story", link: "/docs/ticketing/concepts/origin-story" },
          { label: "Fares & Routeing", link: "/docs/ticketing/concepts/fares-and-routeing" },
          { label: "Known limitations", link: "/docs/ticketing/concepts/known-limitations" },
        ],
      },
      {
        label: "Reference",
        collapsed: true,
        items: [
          { label: "Journey & Fares API", link: "/docs/ticketing/reference/journey-fares-api" },
          { label: "RSPS3001 & RSPS3030", link: "/docs/ticketing/reference/rsps-barcodes" },
        ],
      },
    ],
  },
  {
    label: "Live Rail & Signals",
    items: [
      { label: "Overview", link: "/docs/live-rail" },
      { label: "Quickstart", link: "/docs/live-rail/quickstart" },
      { label: "Stream Live Trains", link: "/docs/guides/stream-live-trains" },
      { label: "Read Signal Schematics", link: "/docs/guides/read-signal-schematics" },
      { label: "Connect National Rail", link: "/docs/guides/connect-national-rail" },
      {
        label: "Concepts",
        collapsed: true,
        items: [
          { label: "Origin Story", link: "/docs/live-rail/concepts/origin-story" },
          { label: "Provenance & Feeds", link: "/docs/live-rail/concepts/provenance-and-feeds" },
          { label: "Known limitations", link: "/docs/live-rail/concepts/known-limitations" },
        ],
      },
      {
        label: "Reference",
        collapsed: true,
        items: [
          { label: "Live Rail API", link: "/docs/live-rail/reference/live-api" },
          { label: "Feed Secrets & Engine", link: "/docs/live-rail/reference/feed-secrets" },
        ],
      },
    ],
  },
  {
    label: "Build & OAuth Apps",
    items: [
      { label: "Overview", link: "/docs/developers" },
      { label: "Quickstart", link: "/docs/developers/quickstart" },
      { label: "Build a Browser App", link: "/docs/guides/build-browser-app" },
      { label: "Build a Server App", link: "/docs/guides/build-server-app" },
      { label: "Passenger Accounts", link: "/docs/guides/passenger-accounts" },
      {
        label: "Concepts",
        collapsed: true,
        items: [
          { label: "Origin Story", link: "/docs/developers/concepts/origin-story" },
          { label: "Public Door & CORS", link: "/docs/developers/concepts/public-door-cors" },
          { label: "Known limitations", link: "/docs/developers/concepts/known-limitations" },
        ],
      },
      {
        label: "Reference",
        collapsed: true,
        items: [
          { label: "OAuth 2.1 & Scopes", link: "/docs/developers/reference/oauth-scopes" },
          { label: "Accounts & Apps API", link: "/docs/developers/reference/accounts-apps-api" },
        ],
      },
    ],
  },
  {
    label: "Agents & Verification",
    items: [
      { label: "Overview", link: "/docs/agents" },
      { label: "Quickstart", link: "/docs/agents/quickstart" },
      { label: "Cap Agent Rail Spend", link: "/docs/guides/cap-agent-rail-spend" },
      { label: "Run Threat Simulation", link: "/docs/guides/run-threat-sim" },
      { label: "Self-Host with cf CLI", link: "/docs/guides/self-host-cf-deploy" },
      {
        label: "Concepts",
        collapsed: true,
        items: [
          { label: "Origin Story", link: "/docs/agents/concepts/origin-story" },
          { label: "Boundary Enforcement", link: "/docs/agents/concepts/boundary-enforcement" },
          { label: "Known limitations", link: "/docs/agents/concepts/known-limitations" },
        ],
      },
      {
        label: "Reference",
        collapsed: true,
        items: [
          { label: "MCP Tools & Resources", link: "/docs/agents/reference/mcp-reference" },
          { label: "Error Catalog & Codes", link: "/docs/agents/reference/error-catalog" },
        ],
      },
    ],
  },
];

export const PLATFORM_GROUP: DocsSidebarItem = {
  label: "Platform & Evaluation",
  items: [
    { label: "All Guides", link: "/docs/guides" },
    { label: "Architecture", link: "/docs/platform/architecture" },
    { label: "Security & Custody", link: "/docs/platform/security-and-custody" },
    { label: "Six Real Walls", link: "/docs/platform/six-real-walls" },
    { label: "Self-Hosting & Ops", link: "/docs/platform/self-hosting" },
    { label: "Agent Discovery", link: "/docs/platform/agent-discovery" },
  ],
};

export const DOCS_SIDEBAR: readonly DocsSidebarItem[] = [
  START_HERE_GROUP,
  ...PILLAR_BLOCKS,
  PLATFORM_GROUP,
];

/** Ordered flat list of unique doc links for Previous / Next navigation. */
export function flattenSidebar(items: readonly DocsSidebarItem[] = DOCS_SIDEBAR): readonly FlatDocLink[] {
  const out: FlatDocLink[] = [];
  const seen = new Set<string>();
  const walk = (nodes: readonly DocsSidebarItem[], section: string): void => {
    for (const node of nodes) {
      if (node.link && !seen.has(node.link)) {
        seen.add(node.link);
        out.push({ label: node.label, link: node.link, section });
      }
      if (node.items) {
        walk(node.items, section === "" ? node.label : section);
      }
    }
  };
  walk(items, "");
  return out;
}

export function findDocNeighbors(
  pathname: string,
): { readonly prev: FlatDocLink | null; readonly next: FlatDocLink | null } {
  const normalized = pathname === "/docs/" ? "/docs" : pathname.replace(/\/+$/, "");
  const flat = flattenSidebar();
  const idx = flat.findIndex((item) => item.link === normalized);
  if (idx === -1) return { prev: null, next: null };
  return {
    prev: idx > 0 ? flat[idx - 1]! : null,
    next: idx + 1 < flat.length ? flat[idx + 1]! : null,
  };
}

export function sidebarGroupContains(item: DocsSidebarItem, pathname: string): boolean {
  const normalized = pathname === "/docs/" ? "/docs" : pathname.replace(/\/+$/, "");
  if (item.link === normalized) return true;
  return item.items?.some((child) => sidebarGroupContains(child, normalized)) ?? false;
}
