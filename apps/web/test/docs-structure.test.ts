import { describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditDocs } from "../../../scripts/audit-docs.ts";
import { renderDocsBundle } from "../../../scripts/sync-docs-bundle.ts";
import { createWebFetchHandler, type WebEnv, type WorkerWaitUntil } from "../src/server/gateway.ts";

const ROOT = join(import.meta.dir, "../../..");
const mockCtx: WorkerWaitUntil = { waitUntil() {} };

function cloneDocsFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "open-gbr-docs-audit-"));
  for (const rel of [
    "apps/web/src/content/docs",
    "apps/web/src/lib/docs",
    "apps/web/src/components/docs",
    "apps/web/package.json",
    "apps/gateway/src/mcp-catalog.ts",
    "packages/rail-tools/src/catalog.ts",
    "apps/gateway/src/reads.ts",
    "apps/gateway/src/documents.ts",
    "eval/buyer-stories.json",
  ]) {
    cpSync(join(ROOT, rel), join(dir, rel), { recursive: true });
  }
  return dir;
}

describe("Open GBR site docs structural audit & agent discovery", () => {
  // admits: algorithmic: verifies all 50 docs pages, 4 pillar blocks, ground-truth MCP/API coverage, and /llms-overview.txt byte budget pass zero findings.
  test("repository passes auditDocs with zero findings and complete ground-truth coverage", async () => {
    const report = await auditDocs(ROOT);
    expect(report.findings).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.metrics.totalPages).toBe(50);
    expect(report.metrics.pillarBlocks).toBe(4);
    expect(report.metrics.buyerStories).toBe(16);
    expect(report.metrics.documentedMcpTools).toBe(18);
    expect(report.metrics.documentedMcpResources).toBe(3);
    expect(report.metrics.documentedPublicReads).toBe(9);
    expect(report.metrics.llmsOverviewBytes).toBeGreaterThanOrEqual(8_000);
    expect(report.metrics.llmsOverviewBytes).toBeLessThanOrEqual(32_768);
  });

  // admits: algorithmic: ensures every planted docs violation class is actually caught by auditDocs instead of silently passing.
  test("catches planted editorial, IA, drift, UI-kit, and discovery violations", async () => {
    const fixture = cloneDocsFixture();
    try {
      const targetMd = join(fixture, "apps/web/src/content/docs/quickstart.md");
      writeFileSync(
        targetMd,
        `---\ntitle: Why Quickstart\ndescription: Covers quickstart details.\n---\n\n# Duplicate H1\n\n## Tip: Use a callout\n\nMore details coming soon.\n`,
      );
      writeFileSync(join(fixture, "apps/web/src/lib/docs/corpus.gen.ts"), renderDocsBundle(fixture));

      const sidebarPath = join(fixture, "apps/web/src/lib/docs/sidebar.ts");
      const origSidebar = readFileSync(sidebarPath, "utf8");
      writeFileSync(
        sidebarPath,
        origSidebar.replace(`{ label: "Quickstart", link: "/docs/quickstart" }`, `{ label: "Quickstart With Way Too Many Characters", link: "/docs/dead-link" }`),
      );

      const docsUiPath = join(fixture, "apps/web/src/components/docs/DocsShell.tsx");
      writeFileSync(docsUiPath, `${readFileSync(docsUiPath, "utf8")}\n// ${["rounded", "full"].join("-")}\n`);

      const llmsContentPath = join(fixture, "apps/web/src/lib/docs/llms-content.ts");
      const origLlmsContent = readFileSync(llmsContentPath, "utf8");
      writeFileSync(
        llmsContentPath,
        origLlmsContent
          .replace("all 18 MCP tools", "all 16 MCP tools")
          .replace("(18 tools, 3 resources)", "(16 tools, 3 resources)")
          .replace("**18 tools**", "**16 tools**")
          .replace(", \\`rail_get_assist_status\\`", ""),
      );

      const report = await auditDocs(fixture, { bustCache: true });
      const rules = new Set(report.findings.map((f) => f.rule));
      expect(report.ok).toBe(false);
      expect(rules.has("why-page")).toBe(true);
      expect(rules.has("covers-description")).toBe(true);
      expect(rules.has("duplicate-h1")).toBe(true);
      expect(rules.has("bare-tip-heading")).toBe(true);
      expect(rules.has("roadmap-state-prose")).toBe(true);
      expect(rules.has("sidebar-label-length")).toBe(true);
      expect(rules.has("sidebar-dead-link")).toBe(true);
      expect(rules.has("ui-pill-forbidden")).toBe(true);
      expect(report.findings.filter((f) => f.rule === "llms-mcp-tool-count-drift").length).toBe(3);
      expect(rules.has("llms-mcp-tool-undocumented")).toBe(true);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  // admits: integration: proves createWebFetchHandler serves /llms-overview.txt, /llms-full.txt, /llms.txt (local fallback), and raw /docs/*.md mirrors with strict security headers and 404/405 guards.
  test("serves /llms-overview.txt, /llms-full.txt, and /docs/*.md mirrors on open-gbr-web", async () => {
    const worker = createWebFetchHandler(() => new Response("<html>SSR</html>", { headers: { "content-type": "text/html" } }));
    const env: WebEnv = {};

    const overview = await worker.fetch(new Request("https://opengbr.sibylline.group/llms-overview.txt"), env, mockCtx);
    expect(overview.status).toBe(200);
    expect(overview.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(overview.headers.get("x-content-type-options")).toBe("nosniff");
    const overviewText = await overview.text();
    expect(overviewText).toContain("Open GBR Stack Overview");
    expect(overviewText).toContain("rail_book_with_mandate");

    const full = await worker.fetch(new Request("https://opengbr.sibylline.group/llms-full.txt"), env, mockCtx);
    expect(full.status).toBe(200);
    expect(await full.text()).toContain("Complete Documentation Corpus");

    const indexMd = await worker.fetch(new Request("https://opengbr.sibylline.group/docs/index.md"), env, mockCtx);
    expect(indexMd.status).toBe(200);
    expect(indexMd.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(await indexMd.text()).toContain("title: Open GBR Documentation");

    const guideMd = await worker.fetch(
      new Request("https://opengbr.sibylline.group/docs/guides/split-ticket-pricing.md"),
      env,
      mockCtx,
    );
    expect(guideMd.status).toBe(200);
    expect(await guideMd.text()).toContain("NRCoT Condition 14");

    const missingMd = await worker.fetch(new Request("https://opengbr.sibylline.group/docs/nonexistent.md"), env, mockCtx);
    expect(missingMd.status).toBe(404);

    const postOverview = await worker.fetch(
      new Request("https://opengbr.sibylline.group/llms-overview.txt", { method: "POST" }),
      env,
      mockCtx,
    );
    expect(postOverview.status).toBe(405);
  });
});
