/**
 * Structural, IA, editorial, UI-kit, ground-truth API/MCP drift, and agent-discovery audit
 * for Open GBR's site docs (`/docs/*`).
 *
 * Usage:
 *   bun scripts/audit-docs.ts           # human-readable metrics + findings
 *   bun scripts/audit-docs.ts --json    # machine-readable JSON snapshot
 *   bun scripts/audit-docs.ts --check   # CI gate: exit 1 if any finding exists
 *
 * Pure Node/Bun zero-`node_modules` script so it runs cleanly inside `scripts/ci.ts`
 * and in clean-room build-free environments.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fileToDocRoute, renderDocsBundle } from "./sync-docs-bundle.ts";
import { layoutMermaid } from "../apps/web/src/lib/docs/mermaid.ts";

export interface AuditFinding {
  readonly rule: string;
  readonly location: string;
  readonly message: string;
}

export interface DocsAuditReport {
  readonly ok: boolean;
  readonly metrics: {
    readonly totalPages: number;
    readonly totalWords: number;
    readonly pillars: Record<string, { readonly pages: number; readonly words: number }>;
    readonly tiers: Record<string, number>;
    readonly pillarBlocks: number;
    readonly agentSteps: number;
    readonly exampleOutputs: number;
    readonly llmsOverviewBytes: number;
    readonly llmsOverviewApproxTokens: number;
    readonly buyerStories: number;
    readonly documentedMcpTools: number;
    readonly documentedMcpResources: number;
    readonly documentedPublicReads: number;
  };
  readonly findings: readonly AuditFinding[];
}

interface SidebarNode {
  readonly label?: string;
  readonly link?: string;
  readonly badge?: unknown;
  readonly collapsed?: boolean;
  readonly items?: readonly SidebarNode[];
}

interface BuyerStoryEntry {
  readonly id: string;
  readonly pillar: string;
  readonly passCriteria: readonly string[];
  readonly primaryRoutes: readonly string[];
}

interface BuyerStoriesFile {
  readonly schema: string;
  readonly stories: readonly BuyerStoryEntry[];
}

const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAX_SIDEBAR_LABEL_LEN = 24;
const MIN_LLMS_OVERVIEW_BYTES = 8_000;
const MAX_LLMS_OVERVIEW_BYTES = 32_768;

const FORBIDDEN_SIDEBAR_LABEL = /\b(Preview|Beta|WIP|Coming soon)\b|^Why\s+/i;
const BARE_TIP_HEADING = /^#{2,4}\s+Tip:/m;
const ROADMAP_STATE_PROSE = /\b(coming soon|TBD)\b|\[WIP\]|\(WIP\)/i;
/** Written in parts so this file passes public-scrub. */
const PRIVATE_TRACKER_RE = new RegExp(`\\b(${["SKW", "FLUID", "ENG", "HYP", "SDK"].join("|")})-\\d+\\b`);

function normalizeRoute(route: string): string {
  const clean = route.split("#")[0]!.split("?")[0]!.trim();
  if (clean === "" || clean === "/") return "/";
  const withLead = clean.startsWith("/") ? clean : `/${clean}`;
  if (/\.[a-z0-9]+$/i.test(withLead)) return withLead;
  return withLead.replace(/\/+$/, "");
}

function walkFiles(dir: string, suffix: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkFiles(full, suffix));
    else if (entry.endsWith(suffix)) out.push(full);
  }
  return out.toSorted();
}

function stripCodeFences(body: string): string {
  return body.replace(/```[\s\S]*?```/g, "");
}

function stripInlineCode(text: string): string {
  return text.replace(/`[^`\n]+`/g, "");
}

function countWords(text: string): number {
  const stripped = text.replace(/```[\s\S]*?```/g, " ").replace(/:::[a-z[\]\s-]*/gi, " ");
  const matches = stripped.match(/\b[\w'-]+\b/g);
  return matches ? matches.length : 0;
}

function extractFrontmatter(raw: string): {
  readonly fm: string | null;
  readonly body: string;
  readonly title: string;
  readonly description: string;
  readonly pillar: string;
  readonly tier: string;
} {
  const normalized = raw.replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return { fm: null, body: normalized, title: "", description: "", pillar: "", tier: "" };
  const fm = match[1]!;
  const body = match[2]!;
  const readField = (name: string): string => {
    const field = fm.match(new RegExp(`^${name}:\\s*(.*)$`, "m"));
    if (!field) return "";
    const val = field[1]!.trim();
    if (val === ">" || val === "|") {
      const idx = fm.indexOf(field[0]) + field[0].length;
      const tail = fm.slice(idx).match(/^\n([ \t]+.+(?:\n[ \t]+.+)*)/);
      return tail ? tail[1]!.replace(/\n[ \t]+/g, " ").trim() : "";
    }
    return val.replace(/^["']|["']$/g, "").trim();
  };
  return {
    fm,
    body,
    title: readField("title"),
    description: readField("description"),
    pillar: readField("pillar"),
    tier: readField("tier"),
  };
}

function collectLiveRoutes(rootDir: string): Set<string> {
  const routes = new Set<string>([
    "/",
    "/results",
    "/checkout",
    "/tickets",
    "/account",
    "/developers",
    "/oauth/consent",
    "/ceremony",
    "/live",
    "/proofs",
    "/architecture",
    "/cost-of-ownership",
    "/healthz",
    "/mcp",
    "/llms-overview.txt",
    "/llms.txt",
    "/llms-full.txt",
    "/openapi.json",
    "/developers/setup.md",
    "/docs.md",
    "/docs/index.md",
  ]);
  const contentDir = join(rootDir, "apps/web/src/content/docs");
  for (const file of walkFiles(contentDir, ".md")) {
    const rel = relative(contentDir, file).replaceAll("\\", "/");
    const route = fileToDocRoute(rel);
    routes.add(route);
    routes.add(route === "/docs" ? "/docs/index.md" : `${route}.md`);
  }
  return routes;
}

async function importLocalModule<T>(filePath: string, bustCache: boolean): Promise<T> {
  const url = pathToFileURL(filePath).href + (bustCache ? `?t=${Date.now()}-${Math.random()}` : "");
  return (await import(url)) as T;
}

function checkPillarBlockGrammar(block: SidebarNode, findings: AuditFinding[]): void {
  const name = block.label ?? "<unnamed>";
  const items = block.items ?? [];
  if (items.length < 7) {
    findings.push({
      rule: "ia-pillar-block-slots",
      location: `apps/web/src/lib/docs/sidebar.ts (${name})`,
      message: `Pillar block must have Overview, Quickstart, >=3 guides, Concepts, and Reference (found ${items.length} entries).`,
    });
    return;
  }
  if (items[0]?.label !== "Overview" || !items[0]?.link) {
    findings.push({
      rule: "ia-pillar-block-slots",
      location: `apps/web/src/lib/docs/sidebar.ts (${name})`,
      message: `Slot 1 must be an "Overview" link (got "${items[0]?.label ?? ""}").`,
    });
  }
  if (items[1]?.label !== "Quickstart" || !items[1]?.link) {
    findings.push({
      rule: "ia-pillar-block-slots",
      location: `apps/web/src/lib/docs/sidebar.ts (${name})`,
      message: `Slot 2 must be a "Quickstart" link (got "${items[1]?.label ?? ""}").`,
    });
  }
  const guides = items.filter((item) => typeof item.link === "string" && item.link.startsWith("/docs/guides/"));
  if (guides.length < 3) {
    findings.push({
      rule: "ia-pillar-block-guides",
      location: `apps/web/src/lib/docs/sidebar.ts (${name})`,
      message: `Pillar block must list at least 3 champion guides under "/docs/guides/" (found ${guides.length}).`,
    });
  }
  const concepts = items.find((item) => item.label === "Concepts" && Array.isArray(item.items));
  if (!concepts || !concepts.items || concepts.items.length < 2) {
    findings.push({
      rule: "ia-pillar-block-concepts",
      location: `apps/web/src/lib/docs/sidebar.ts (${name})`,
      message: `Pillar block must include a "Concepts" group starting with "Origin Story" and ending with "Known limitations".`,
    });
  } else {
    const first = concepts.items[0];
    const last = concepts.items[concepts.items.length - 1];
    if (first?.label !== "Origin Story" || !first.link?.endsWith("/concepts/origin-story")) {
      findings.push({
        rule: "ia-origin-story-first",
        location: `apps/web/src/lib/docs/sidebar.ts (${name} › Concepts)`,
        message: `First concept entry must be "Origin Story" linking to ".../concepts/origin-story" (got "${first?.label ?? ""}" -> "${first?.link ?? ""}").`,
      });
    }
    if (last?.label !== "Known limitations" || !last.link?.endsWith("/concepts/known-limitations")) {
      findings.push({
        rule: "ia-known-limitations-last",
        location: `apps/web/src/lib/docs/sidebar.ts (${name} › Concepts)`,
        message: `Last concept entry must be "Known limitations" linking to ".../concepts/known-limitations" (got "${last?.label ?? ""}" -> "${last?.link ?? ""}").`,
      });
    }
  }
  const reference = items.find((item) => item.label === "Reference" && Array.isArray(item.items));
  if (!reference || !reference.items || reference.items.length < 1) {
    findings.push({
      rule: "ia-pillar-block-reference",
      location: `apps/web/src/lib/docs/sidebar.ts (${name})`,
      message: `Pillar block must include a non-empty "Reference" group.`,
    });
  }
}

async function checkSidebar(
  rootDir: string,
  liveRoutes: Set<string>,
  bustCache: boolean,
  findings: AuditFinding[],
): Promise<number> {
  const sidebarPath = join(rootDir, "apps/web/src/lib/docs/sidebar.ts");
  if (!existsSync(sidebarPath)) {
    findings.push({ rule: "sidebar-missing", location: "apps/web/src/lib/docs/sidebar.ts", message: "Missing docs sidebar module." });
    return 0;
  }
  const mod = await importLocalModule<{ DOCS_SIDEBAR?: SidebarNode[]; PILLAR_BLOCKS?: SidebarNode[] }>(sidebarPath, bustCache);
  const allItems = mod.DOCS_SIDEBAR ?? [];
  const pillarBlocks = mod.PILLAR_BLOCKS ?? [];

  const walk = (nodes: readonly SidebarNode[], trail: readonly string[]): void => {
    for (const node of nodes) {
      const label = node.label ?? "";
      const loc = `apps/web/src/lib/docs/sidebar.ts (${[...trail, label || "<unnamed>"].join(" › ")})`;
      if (node.badge !== undefined) {
        findings.push({ rule: "sidebar-badge", location: loc, message: "Sidebar items must be badge-free." });
      }
      if (label.length > MAX_SIDEBAR_LABEL_LEN) {
        findings.push({
          rule: "sidebar-label-length",
          location: loc,
          message: `Sidebar label "${label}" is ${label.length} chars (max ${MAX_SIDEBAR_LABEL_LEN} to keep rows single-line).`,
        });
      }
      if (FORBIDDEN_SIDEBAR_LABEL.test(label)) {
        findings.push({
          rule: "sidebar-forbidden-label",
          location: loc,
          message: `Sidebar label "${label}" must not carry Preview/Beta/WIP markers or "Why ..." pitch framing.`,
        });
      }
      if (typeof node.link === "string" && !/^https?:\/\//.test(node.link)) {
        const target = normalizeRoute(node.link);
        if (!liveRoutes.has(target)) {
          findings.push({
            rule: "sidebar-dead-link",
            location: loc,
            message: `Sidebar link "${node.link}" does not resolve to any live route.`,
          });
        }
      }
      if (node.items) walk(node.items, [...trail, label]);
    }
  };
  walk(allItems, []);

  for (const block of pillarBlocks) {
    checkPillarBlockGrammar(block, findings);
  }
  return pillarBlocks.length;
}

function checkContent(rootDir: string, findings: AuditFinding[]) {
  const contentDir = join(rootDir, "apps/web/src/content/docs");
  const files = walkFiles(contentDir, ".md");
  const pillars: Record<string, { pages: number; words: number }> = {};
  const tiers: Record<string, number> = {};
  let totalWords = 0;
  let agentSteps = 0;
  let exampleOutputs = 0;
  const fullTextParts: string[] = [];

  for (const fullPath of files) {
    const raw = readFileSync(fullPath, "utf8");
    fullTextParts.push(raw);
    const rel = relative(rootDir, fullPath).replaceAll("\\", "/");
    const relToContent = relative(contentDir, fullPath).replaceAll("\\", "/");
    const { fm, body, title, description, pillar, tier } = extractFrontmatter(raw);
    const words = countWords(body);
    totalWords += words;

    const pillarKey = pillar || "Unassigned";
    const bucket = pillars[pillarKey] ?? { pages: 0, words: 0 };
    bucket.pages += 1;
    bucket.words += words;
    pillars[pillarKey] = bucket;

    const tierKey = tier || "other";
    tiers[tierKey] = (tiers[tierKey] ?? 0) + 1;

    agentSteps += (body.match(/^#{3,4}\s+.*\[agent\]\s*$/gim) ?? []).length;
    exampleOutputs += (body.match(/title="Example output"/g) ?? []).length;

    if (fm === null) {
      findings.push({ rule: "missing-frontmatter", location: rel, message: "Markdown doc page is missing YAML frontmatter." });
    }
    if (!title) {
      findings.push({ rule: "missing-title", location: rel, message: "Frontmatter must declare a non-empty `title`." });
    } else if (/^Why\s+/i.test(title)) {
      findings.push({ rule: "why-page", location: rel, message: `Title "${title}" uses pitch framing; use "Origin Story" instead.` });
    }
    if (/(^|\/)why-[^/]+\.md$/i.test(relToContent)) {
      findings.push({ rule: "why-page", location: rel, message: `Filename "${relToContent}" uses "why-*" naming; use "origin-story.md" instead.` });
    }
    if (!description) {
      findings.push({ rule: "missing-description", location: rel, message: "Frontmatter must declare a non-empty outcome-driven `description`." });
    } else if (/^Covers\b/i.test(description)) {
      findings.push({ rule: "covers-description", location: rel, message: `Description "${description}" starts with "Covers"; state the outcome and why instead.` });
    }

    const prose = stripCodeFences(body);
    if (/^#\s+/m.test(prose)) {
      findings.push({ rule: "duplicate-h1", location: rel, message: "Body contains a top-level `# ` heading; H1 is already rendered from frontmatter `title`." });
    }
    if (BARE_TIP_HEADING.test(prose)) {
      findings.push({ rule: "bare-tip-heading", location: rel, message: "Use `:::tip[Title]` instead of a bare `## Tip:` heading." });
    }
    const proseNoInline = stripInlineCode(prose);
    const stateHit = proseNoInline.match(ROADMAP_STATE_PROSE);
    if (stateHit) {
      findings.push({ rule: "roadmap-state-prose", location: rel, message: `Found placeholder state text "${stateHit[0]}"; document how Open GBR works today.` });
    }
    const trackerHit = raw.match(PRIVATE_TRACKER_RE);
    if (trackerHit) {
      findings.push({ rule: "private-tracker-key", location: rel, message: `Private tracker key "${trackerHit[0]}" found in public docs.` });
    }
    for (const fence of body.matchAll(/```mermaid[^\n]*\n([\s\S]*?)```/gi)) {
      if (layoutMermaid(fence[1] ?? "") === null) {
        findings.push({
          rule: "mermaid-unrenderable",
          location: rel,
          message: "Mermaid diagram block could not be parsed by the docs SVG renderer and would render as raw code.",
        });
      }
    }
  }

  return {
    totalPages: files.length,
    totalWords,
    pillars,
    tiers,
    agentSteps,
    exampleOutputs,
    corpusText: fullTextParts.join("\n"),
  };
}

function checkBundleFreshness(rootDir: string, findings: AuditFinding[]): void {
  const target = join(rootDir, "apps/web/src/lib/docs/corpus.gen.ts");
  if (!existsSync(target)) {
    findings.push({
      rule: "docs-bundle-stale",
      location: "apps/web/src/lib/docs/corpus.gen.ts",
      message: "Missing generated docs bundle. Run `bun scripts/sync-docs-bundle.ts`.",
    });
    return;
  }
  const actual = readFileSync(target, "utf8").replace(/\r\n/g, "\n");
  const expected = renderDocsBundle(rootDir);
  if (actual !== expected) {
    findings.push({
      rule: "docs-bundle-stale",
      location: "apps/web/src/lib/docs/corpus.gen.ts",
      message: "Generated docs bundle is out of date with apps/web/src/content/docs/**/*.md. Run `bun scripts/sync-docs-bundle.ts`.",
    });
  }
}

function checkGroundTruthDrift(rootDir: string, corpusText: string, findings: AuditFinding[]) {
  let documentedMcpTools = 0;
  let documentedMcpResources = 0;
  let documentedPublicReads = 0;

  const mcpCatalogPaths = ["packages/rail-tools/src/catalog.ts", "apps/gateway/src/mcp-catalog.ts"].map((rel) => join(rootDir, rel));
  if (mcpCatalogPaths.every((path) => existsSync(path))) {
    const raw = mcpCatalogPaths.map((path) => readFileSync(path, "utf8")).join("\n");
    const tools = [...raw.matchAll(/name:\s*"(rail_[a-z0-9_]+)"/g)].map((m) => m[1]!);
    const resources = [...raw.matchAll(/uri:\s*"(open-gbr:\/\/[^"]+)"/g)].map((m) => m[1]!);
    for (const tool of tools) {
      if (corpusText.includes(tool)) documentedMcpTools += 1;
      else {
        findings.push({
          rule: "mcp-tool-undocumented",
          location: "apps/gateway/src/mcp-catalog.ts",
          message: `MCP tool "${tool}" is in the MCP catalogue but missing from apps/web/src/content/docs/.`,
        });
      }
    }
    for (const uri of resources) {
      if (corpusText.includes(uri)) documentedMcpResources += 1;
      else {
        findings.push({
          rule: "mcp-resource-undocumented",
          location: "apps/gateway/src/mcp-catalog.ts",
          message: `MCP resource "${uri}" is in the MCP catalogue but missing from apps/web/src/content/docs/.`,
        });
      }
    }

    const llmsContentPath = join(rootDir, "apps/web/src/lib/docs/llms-content.ts");
    if (existsSync(llmsContentPath)) {
      const llmsText = readFileSync(llmsContentPath, "utf8");
      for (const tool of tools) {
        if (!new RegExp(`\\b${tool}\\b`).test(llmsText)) {
          findings.push({
            rule: "llms-mcp-tool-undocumented",
            location: "apps/web/src/lib/docs/llms-content.ts",
            message: `MCP tool "${tool}" is in the MCP catalogue but missing from apps/web/src/lib/docs/llms-content.ts.`,
          });
        }
      }
      const toolCountRe = /\b(\d+)\s+(?:live\s+)?MCP\s+tools?\b|\((\d+)\s+tools?,\s*\d+\s+resources?\)|\*\*(\d+)\s+tools?\*\*/gi;
      for (const match of llmsText.matchAll(toolCountRe)) {
        const claimed = Number(match[1] ?? match[2] ?? match[3]);
        if (claimed !== tools.length) {
          findings.push({
            rule: "llms-mcp-tool-count-drift",
            location: "apps/web/src/lib/docs/llms-content.ts",
            message: `MCP tool count "${match[0]}" does not match live MCP catalogue count (${tools.length}).`,
          });
        }
      }
    }
  }

  const readsPath = join(rootDir, "apps/gateway/src/reads.ts");
  if (existsSync(readsPath)) {
    const raw = readFileSync(readsPath, "utf8");
    const paths = [...raw.matchAll(/path:\s*"(\/v1\/[^"]+)"/g)].map((m) => m[1]!);
    for (const route of paths) {
      if (corpusText.includes(route)) documentedPublicReads += 1;
      else {
        findings.push({
          rule: "public-read-undocumented",
          location: "apps/gateway/src/reads.ts",
          message: `Public API read route "${route}" is in reads.ts but missing from apps/web/src/content/docs/.`,
        });
      }
    }
  }

  return { documentedMcpTools, documentedMcpResources, documentedPublicReads };
}

async function checkLlmsDiscovery(
  rootDir: string,
  liveRoutes: Set<string>,
  bustCache: boolean,
  findings: AuditFinding[],
): Promise<number> {
  const llmsContentPath = join(rootDir, "apps/web/src/lib/docs/llms-content.ts");
  if (!existsSync(llmsContentPath)) {
    findings.push({ rule: "llms-content-missing", location: "apps/web/src/lib/docs/llms-content.ts", message: "Missing llms-content.ts module." });
    return 0;
  }
  const mod = await importLocalModule<{ LLMS_OVERVIEW?: string; LLMS_CURATED_HEADER?: string }>(llmsContentPath, bustCache);
  const overview = mod.LLMS_OVERVIEW ?? "";
  const header = mod.LLMS_CURATED_HEADER ?? "";
  const overviewBytes = Buffer.byteLength(overview, "utf8");

  if (overviewBytes < MIN_LLMS_OVERVIEW_BYTES || overviewBytes > MAX_LLMS_OVERVIEW_BYTES) {
    findings.push({
      rule: "llms-overview-budget",
      location: "apps/web/src/lib/docs/llms-content.ts",
      message: `LLMS_OVERVIEW is ${overviewBytes} bytes (must be within ${MIN_LLMS_OVERVIEW_BYTES}–${MAX_LLMS_OVERVIEW_BYTES} bytes for single-fetch agent consumption).`,
    });
  }

  const checkOrder = (text: string, loc: string) => {
    const overviewIdx = text.indexOf("llms-overview.txt");
    const fullIdx = text.indexOf("llms-full.txt");
    if (overviewIdx === -1) {
      findings.push({ rule: "llms-missing-overview", location: loc, message: "Must route evaluators to /llms-overview.txt." });
    } else if (fullIdx !== -1 && overviewIdx > fullIdx) {
      findings.push({ rule: "llms-order", location: loc, message: "Must link llms-overview.txt before llms-full.txt." });
    }
  };
  checkOrder(header, "apps/web/src/lib/docs/llms-content.ts");

  const gatewayDocsPath = join(rootDir, "apps/gateway/src/documents.ts");
  if (existsSync(gatewayDocsPath)) {
    checkOrder(readFileSync(gatewayDocsPath, "utf8"), "apps/gateway/src/documents.ts");
  }

  const urlRe = /https:\/\/opengbr\.sibylline\.group(\/[^\s)"'`]*)/g;
  for (const [label, text] of [
    ["LLMS_CURATED_HEADER", header],
    ["LLMS_OVERVIEW", overview],
  ] as const) {
    for (const match of text.matchAll(urlRe)) {
      const cleaned = match[1]!.replace(/[.,;:!?]+$/, "");
      const target = normalizeRoute(cleaned);
      if (!liveRoutes.has(target)) {
        findings.push({
          rule: "llms-dead-link",
          location: `apps/web/src/lib/docs/llms-content.ts (${label})`,
          message: `URL "https://opengbr.sibylline.group${cleaned}" does not resolve to any live route.`,
        });
      }
    }
  }

  return overviewBytes;
}

function checkBuyerStories(rootDir: string, liveRoutes: Set<string>, findings: AuditFinding[]): number {
  const manifestPath = join(rootDir, "eval/buyer-stories.json");
  if (!existsSync(manifestPath)) {
    findings.push({ rule: "eval-manifest-missing", location: "eval/buyer-stories.json", message: "Missing eval/buyer-stories.json." });
    return 0;
  }
  const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as BuyerStoriesFile;
  for (const story of parsed.stories) {
    for (const route of story.primaryRoutes) {
      const target = normalizeRoute(route);
      if (!liveRoutes.has(target)) {
        findings.push({
          rule: "eval-dead-route",
          location: `eval/buyer-stories.json (${story.id})`,
          message: `Primary route "${route}" does not resolve to any live route.`,
        });
      }
    }
  }
  return parsed.stories.length;
}

function checkUiKitHygiene(rootDir: string, findings: AuditFinding[]): void {
  const webPkgPath = join(rootDir, "apps/web/package.json");
  if (existsSync(webPkgPath)) {
    const rawPkg = readFileSync(webPkgPath, "utf8");
    if (/"agentation"\s*:/.test(rawPkg)) {
      findings.push({
        rule: "dev-review-toolbar-committed",
        location: "apps/web/package.json",
        message: "Dev-only review toolbar `agentation` must not be committed.",
      });
    }
  }
  const docsComponentsDir = join(rootDir, "apps/web/src/components/docs");
  for (const file of walkFiles(docsComponentsDir, ".tsx")) {
    const raw = readFileSync(file, "utf8");
    if (/\brounded-full\b/.test(raw)) {
      findings.push({
        rule: "ui-pill-forbidden",
        location: relative(rootDir, file).replaceAll("\\", "/"),
        message: "Docs UI components must follow @sibylline-labs/ui sharp/xs radius tokens; zero `rounded-full` pill styling.",
      });
    }
  }
}

export async function auditDocs(rootDir = DEFAULT_ROOT, options?: { readonly bustCache?: boolean }): Promise<DocsAuditReport> {
  const bustCache = options?.bustCache ?? false;
  const findings: AuditFinding[] = [];
  const liveRoutes = collectLiveRoutes(rootDir);

  checkBundleFreshness(rootDir, findings);
  const pillarBlocks = await checkSidebar(rootDir, liveRoutes, bustCache, findings);
  const content = checkContent(rootDir, findings);
  const drift = checkGroundTruthDrift(rootDir, content.corpusText, findings);
  const llmsOverviewBytes = await checkLlmsDiscovery(rootDir, liveRoutes, bustCache, findings);
  const buyerStories = checkBuyerStories(rootDir, liveRoutes, findings);
  checkUiKitHygiene(rootDir, findings);

  return {
    ok: findings.length === 0,
    metrics: {
      totalPages: content.totalPages,
      totalWords: content.totalWords,
      pillars: content.pillars,
      tiers: content.tiers,
      pillarBlocks,
      agentSteps: content.agentSteps,
      exampleOutputs: content.exampleOutputs,
      llmsOverviewBytes,
      llmsOverviewApproxTokens: Math.round(llmsOverviewBytes / 4),
      buyerStories,
      documentedMcpTools: drift.documentedMcpTools,
      documentedMcpResources: drift.documentedMcpResources,
      documentedPublicReads: drift.documentedPublicReads,
    },
    findings,
  };
}

function formatHumanReport(report: DocsAuditReport): string {
  const { metrics, findings } = report;
  const lines = [
    `Open GBR Docs Audit (${report.ok ? "PASS" : `FAIL — ${findings.length} finding(s)`})`,
    `  Pages: ${metrics.totalPages} · Words: ${metrics.totalWords.toLocaleString("en-GB")} · Pillar blocks: ${metrics.pillarBlocks}`,
    `  Tiers: ${Object.entries(metrics.tiers).map(([k, v]) => `${k}=${v}`).join(", ")}`,
    `  [agent] steps: ${metrics.agentSteps} · Example outputs: ${metrics.exampleOutputs}`,
    `  /llms-overview.txt: ${metrics.llmsOverviewBytes.toLocaleString("en-GB")} bytes (~${metrics.llmsOverviewApproxTokens.toLocaleString("en-GB")} tokens)`,
    `  Ground-truth coverage: ${metrics.documentedMcpTools} MCP tools · ${metrics.documentedMcpResources} MCP resources · ${metrics.documentedPublicReads} public API reads`,
    `  Cold-reader user stories: ${metrics.buyerStories}`,
  ];
  if (findings.length > 0) {
    lines.push("", "Findings:");
    for (const f of findings) {
      lines.push(`  [${f.rule}] ${f.location}: ${f.message}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

async function main(argv: readonly string[]): Promise<number> {
  const jsonMode = argv.includes("--json");
  const checkMode = argv.includes("--check");
  const report = await auditDocs(DEFAULT_ROOT);
  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    process.stdout.write(formatHumanReport(report));
  }
  return checkMode && !report.ok ? 1 : 0;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
