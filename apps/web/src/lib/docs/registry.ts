/**
 * Runtime docs registry backed by `corpus.gen.ts` (zero filesystem I/O).
 * Powers `/docs`, `/docs/*`, `/docs/*.md`, `/llms-overview.txt`, `/llms.txt`, and `/llms-full.txt`.
 */

import { SITE_ORIGIN } from "../page-head.ts";
import { RAW_DOC_CORPUS } from "./corpus.gen.ts";
import { buildLlmsTxt, LLMS_OVERVIEW } from "./llms-content.ts";
import { parseDocMarkdown, type DocBlock, type DocHeading } from "./markdown.ts";
import { flattenSidebar, findDocNeighbors, type FlatDocLink } from "./sidebar.ts";

export interface DocPage {
  readonly route: string;
  readonly mdRoute: string;
  readonly file: string;
  readonly title: string;
  readonly description: string;
  readonly pillar: string;
  readonly tier: string;
  readonly raw: string;
  readonly body: string;
  readonly blocks: readonly DocBlock[];
  readonly headings: readonly DocHeading[];
  readonly wordCount: number;
  readonly prev: FlatDocLink | null;
  readonly next: FlatDocLink | null;
}

function normalizeDocPath(pathname: string): string {
  const clean = pathname.split("#")[0]!.split("?")[0]!.replace(/\/+$/, "");
  return clean === "" ? "/docs" : clean;
}

const ORDERED_ROUTES = flattenSidebar().map((entry) => entry.link);

const PAGE_MAP = new Map<string, DocPage>();

for (const [route, entry] of Object.entries(RAW_DOC_CORPUS)) {
  const parsed = parseDocMarkdown(entry.raw);
  const { prev, next } = findDocNeighbors(route);
  const mdRoute = route === "/docs" ? "/docs/index.md" : `${route}.md`;
  PAGE_MAP.set(route, {
    route,
    mdRoute,
    file: entry.file,
    title: parsed.frontmatter.title || route,
    description: parsed.frontmatter.description,
    pillar: parsed.frontmatter.pillar ?? "Documentation",
    tier: parsed.frontmatter.tier ?? "other",
    raw: entry.raw,
    body: parsed.body,
    blocks: parsed.blocks,
    headings: parsed.headings,
    wordCount: parsed.wordCount,
    prev,
    next,
  });
}

export const ALL_DOC_PAGES: readonly DocPage[] = [
  ...ORDERED_ROUTES.map((route) => PAGE_MAP.get(route)).filter((p): p is DocPage => p !== undefined),
  ...[...PAGE_MAP.values()].filter((page) => !ORDERED_ROUTES.includes(page.route)),
];

export function getDocPage(pathname: string): DocPage | null {
  return PAGE_MAP.get(normalizeDocPath(pathname)) ?? null;
}

export function getDocPageBySplat(splat: string | undefined): DocPage | null {
  const clean = (splat ?? "").replace(/^\/+|\/+$/g, "");
  if (clean === "") return getDocPage("/docs");
  return getDocPage(`/docs/${clean}`);
}

/** Resolves `/docs.md`, `/docs/index.md`, or `/docs/<slug>.md` to raw Markdown. */
export function getDocMarkdownByPath(pathname: string): string | null {
  if (pathname === "/docs.md" || pathname === "/docs/index.md") {
    return PAGE_MAP.get("/docs")?.raw ?? null;
  }
  if (!pathname.startsWith("/docs/") || !pathname.endsWith(".md")) return null;
  const route = pathname.slice(0, -".md".length).replace(/\/+$/, "");
  return PAGE_MAP.get(route)?.raw ?? null;
}

export function getLlmsOverviewText(): string {
  return LLMS_OVERVIEW;
}

export function getLlmsTxt(): string {
  return buildLlmsTxt(ALL_DOC_PAGES);
}

export function getLlmsFullTxt(): string {
  const parts = [
    `# Open GBR — Complete Documentation Corpus`,
    "",
    `> Generated from ${ALL_DOC_PAGES.length} verified documentation pages at ${SITE_ORIGIN}/docs.`,
    "",
  ];
  for (const page of ALL_DOC_PAGES) {
    parts.push("---", "", `# ${page.title}`, "", `Source: ${SITE_ORIGIN}${page.route} (${SITE_ORIGIN}${page.mdRoute})`, "", `> ${page.description}`, "", page.body.trim(), "");
  }
  return `${parts.join("\n").trimEnd()}\n`;
}

/** Builds per-page `<head>` metadata for `/docs/*` routes (shares `/og/docs.png`). */
export function docRouteHead(page: DocPage | null) {
  if (!page) {
    return {
      meta: [{ title: "Page not found | Open GBR" }],
      links: [],
    };
  }
  const title = page.route === "/docs" ? "Developer guide | Open GBR" : `${page.title} | Open GBR Docs`;
  const url = `${SITE_ORIGIN}${page.route}`;
  const imageUrl = `${SITE_ORIGIN}/og/docs.png`;
  const imageAlt = `Open GBR Docs — ${page.title}. ${page.description}`;
  return {
    meta: [
      { title },
      { name: "description", content: page.description },
      { property: "og:title", content: title },
      { property: "og:description", content: page.description },
      { property: "og:url", content: url },
      { property: "og:image", content: imageUrl },
      { property: "og:image:alt", content: imageAlt },
      { name: "twitter:title", content: title },
      { name: "twitter:description", content: page.description },
      { name: "twitter:image", content: imageUrl },
      { name: "twitter:image:alt", content: imageAlt },
    ],
    links: [
      { rel: "canonical", href: url },
      { rel: "alternate", type: "text/markdown", href: `${SITE_ORIGIN}${page.mdRoute}` },
    ],
  };
}
