---
title: Agent Discovery
description: Fetch Open GBR's entire documentation overview in a single ~20 KB request via /llms-overview.txt, browse /llms.txt, or read any page as raw Markdown via .md endpoints.
pillar: Platform & Evaluation
tier: security-platform
---

Open GBR's documentation is built for both human browsers and fetch-constrained AI agents. Every route is accessible without executing client-side JavaScript and exposes deterministic plain-text and Markdown endpoints.

## Discovery Endpoints

| Endpoint | Host | Format & Budget | Purpose |
|---|---|---|---|
| `GET /llms-overview.txt` | `opengbr.sibylline.group` | `text/plain` (`8–32 KiB`) | **Fetch this first.** Single-fetch plain-English reference covering all 4 pillars, all 16 MCP tools, OAuth 2.1 flows, RSPS3001/RSPS3030 codecs, Six Real Walls, and self-hosting commands. |
| `GET /llms-full.txt` | `opengbr.sibylline.group` | `text/plain` | Complete concatenated Markdown documentation corpus in one file for offline indexing or long-context ingestion. |
| `GET /docs/<slug>.md` | `opengbr.sibylline.group` | `text/markdown` | Raw Markdown source (with YAML frontmatter) for any individual documentation page, including `/docs/index.md`. |
| `GET /openapi.json` | Both hosts | `application/json` | Live OpenAPI 3.1 schema generated directly from `apps/gateway/src/reads.ts` and `checkout.ts` (checked in CI by `openapi-fresh`). |
| `GET /developers/setup.md` | Both hosts | `text/markdown` | Copy-paste coding-agent prompts for connecting a server (`bff`) or browser (`spa`) app. |
| `GET /llms.txt` | Both hosts | `text/plain` | Live deployment index pointing to `/llms-overview.txt` first, then `/docs`, `/developers/setup.md`, `/openapi.json`, discovery, and `/llms-full.txt`. |

## Verify Discovery Endpoints

```bash
curl -sI https://opengbr.sibylline.group/llms-overview.txt
curl -s https://opengbr.sibylline.group/docs/quickstart.md | head -n 6
```

```text title="Example output"
HTTP/2 200
content-type: text/plain; charset=utf-8
cache-control: public, max-age=300
x-content-type-options: nosniff

---
title: Quickstart
description: Boot Open GBR locally with zero API keys, query £0-fee split-tickets, run the 7-vector threat simulator, and verify the full 10-Worker stack in under two minutes.
pillar: Start Here
tier: quickstart
---
```

## Structural Quality & Cold-Reader Verification

The Open GBR repository enforces documentation quality in CI via `bun run audit:docs --check`:

- Verifies the 3-zone sidebar, 5-slot pillar block grammar, single-line (`<= 24` char) badge-free labels, and live route resolution.
- Verifies `/llms-overview.txt` remains inside its `8–32 KiB` single-fetch budget and every internal URL resolves to a live route.
- Cross-checks every MCP tool and resource in `packages/rail-tools/src/catalog.ts` and `apps/gateway/src/mcp-catalog.ts`, and every public read route in `apps/gateway/src/public.ts` against the published docs so documentation cannot silently drift from code.
- Evaluates reader discoverability against 16 canonical user stories (`eval/buyer-stories.json`) under a strict 5-fetch cold-reader protocol (`eval/cold-reader-protocol.md`).
