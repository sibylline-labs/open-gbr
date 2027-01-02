# Writing Open GBR Docs

This document is the canonical authoring contract for Open GBR's site documentation at `https://opengbr.sibylline.group/docs` (`sibylline-labs/open-gbr`). Read it before authoring or editing any page.

**Canonical evaluation manifest & protocol:**
- Versioned user stories & baseline: [`eval/buyer-stories.json`](./eval/buyer-stories.json)
- Repeatable bounded evaluation protocol: [`eval/cold-reader-protocol.md`](./eval/cold-reader-protocol.md)

---

## 1. Core Thesis: Two Readers, Zero Context Required

Open GBR's site documentation serves two readers simultaneously:

1. **Human engineers, UK rail builders, and technical evaluators** (rail frontend developers building on the public API, operators deploying their own Cloudflare stack, and DfT / TOC / CISO evaluators scrutinising DFTO 069/25 claims, trust boundaries, and accreditation scope).
2. **Coding agents and external AI evaluators** (Claude Code, OpenCode, Cursor, VS Code, Codex, and external chat UIs fetching `/llms-overview.txt`, `/llms.txt`, `/docs/*.md`, or connecting to `POST /mcp`) that need concrete answers in 1–2 fetches plus exact HTTP/MCP schemas and error codes.

Every page above the `Reference` tier must pass one test: **if a cold reader lands directly on this page with zero prior context, do they understand what problem it solves, how Open GBR handles it mechanically, and how to prove or run it in minutes?**

---

## 2. Editorial Voice & Ground Truth

- **Write as scoped, with quiet confidence.** State clearly what Open GBR does and proves today. Never open guides with apologetic disclaimers; put genuine operational caps, accreditation gates, and non-goals in each pillar's `Concepts → Known limitations` page and `/docs/platform/six-real-walls`.
- **Origin stories, never sales pitches.** Every pillar's first concept page is `Origin Story` (never `Why <Feature>`). Name the real UK rail or engineering failure mode (baroque 1990s fares, opaque ticketing middleware, wildcard CORS abuse, unconstrained AI tool calls), explain why naïve workarounds fail, and show the structural invariant behind the design.
- **Lead with outcome, then mechanism, then proof.** Show the real command, request, or code, followed immediately by realistic `Example output`.
- **Honest scope everywhere.** Every generated eTicket is a watermarked `ZZ` test artefact (`TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL`) and never opens station barriers. Live National Rail feeds require the deployer's own free Rail Data Marketplace or Network Rail Open Data credentials; without them, feeds label themselves `simulated`, `published-timetable`, or `fixture`.
- **Zero state or roadmap fluff.** Describe how Open GBR works today. Never write `"coming soon"`, `"TBD"`, `"[WIP]"`, or internal tracker references.

---

## 3. Canonical Reader User Stories (`OGBR-US-1` – `OGBR-US-16`)

Every pillar exists to answer specific questions captured in [`eval/buyer-stories.json`](./eval/buyer-stories.json). Verify that a cold reader can answer every story mapped to your pillar directly from the published pages within 5 URL fetches:

### Fares & Ticketing (`OGBR-US-1` – `OGBR-US-4`)
- **`OGBR-US-1` £0-fee Condition 19 split-ticket search:** Explain how Open GBR evaluates RSPS5045 fares, Routeing Guide rules, Railcard discounts (5p floor, £12 morning minimum, July/August exemption), and NRCoT Condition 19 splits in exact integer pence, with a runnable local `curl` command and example output.
- **`OGBR-US-2` RSPS3001 barcode & multi-format fulfilment:** Explain the 233-character Type 06 Aztec binary format, `ZZ` test issuer enforcement, fail-closed rejection of live TOC IDs, and identical fulfilment across SVG, PDF 1.4, Apple Wallet `.pkpass`, and Google Wallet passes.
- **`OGBR-US-3` Verified Delay Repay assessment & settlement:** Explain DR15/DR30 integer-pence calculation, why claims never trust caller-supplied delay minutes (reading live Darwin instead), Mandate `rail:delay_repay` scoping to `ticket_utn`, and idempotent single-payout settlement.
- **`OGBR-US-4` Honest accreditation boundary (Six Real Walls):** Explain clearly why Open GBR test tickets do not open station barriers today and the exact paths (live RDM data, accredited TIS partner, or direct RDG/RSP accreditation) from software to live barriers.

### Live Rail & Signals (`OGBR-US-5` – `OGBR-US-8`)
- **`OGBR-US-5` Real-time WebSocket stream & polling fallback:** Show how to connect to `WS /v1/live/stream` with `area`, `bbox`, or `train` scoping, `frames=gzip` binary deltas, `applyDelta` resync, and `429` (`X-Live-Fallback: poll`) degradation to the 3-second edge-cached snapshot.
- **`OGBR-US-6` Signal berth schematics & delay attribution:** Show how to query `GET /v1/live/areas/:areaId` and `GET /v1/live/trains/:id` for occupied berths, signal aspects, queuing trains, and live Delay Repay eligibility.
- **`OGBR-US-7` Connecting live National Rail & Network Rail feeds:** Provide step-by-step setup for `RDM_DARWIN_API_KEY` (2-minute LDBWS setup) and `RDM_KAFKA_*` / `NROD_STOMP` JSON secrets via `bunx cf workers secrets update`, plus the `LIVE_INGEST_ENABLED` kill switch.
- **`OGBR-US-8` Memory-only engine & feed provenance contract:** Explain why the live engine stores zero history (handling ~150M messages/month in memory), how CORPUS/SMART and the R2 timetable place trains, and how `FeedHealth` (`live` vs `simulated`, `fresh`/`stale`/`unavailable`) prevents fake data from impersonating live trains.

### Build & OAuth Apps (`OGBR-US-9` – `OGBR-US-12`)
- **`OGBR-US-9` Building a browser app (OAuth 2.1 PKCE + exact CORS):** Walk through registering a `spa` app at `/developers`, verifying its contact code, running OAuth 2.1 Authorization Code + PKCE (`S256`), refreshing single-use tokens, and understanding exact-origin CORS with zero wildcard `*`.
- **`OGBR-US-10` Building a server app (private_key_jwt & OIDC):** Walk through registering a `bff` app with ES256 public JWKs or platform workload OIDC federation, minting `client_credentials` assertions, and calling `https://api.opengbr.sibylline.group` with `rail:read` and `live:read`.
- **`OGBR-US-11` Passwordless passenger accounts & UK GDPR custody:** Explain WebAuthn passkeys and email OTP sign-in, EU-resident per-passenger vaults, saved tickets/Railcards/commutes, explicit `assist_profile` health-data consent, `GET /v1/account/export`, and `DELETE /v1/account` erasure that preserves anonymised `LENNON` ledger records.
- **`OGBR-US-12` Public door isolation & zero-leak edge caching:** Explain the separation between `InternalGatewayEntrypoint` (web BFF only) and the public `api` door, 5-second suspension propagation, cookie stripping, and per-origin CORS decoration outside the shared edge cache.

### Agents & Verification (`OGBR-US-13` – `OGBR-US-16`)
- **`OGBR-US-13` Connecting AI agents over Streamable HTTP MCP:** Provide copy-paste configs for Claude Code, OpenCode, Cursor, VS Code, and Codex pointing to `https://opengbr.sibylline.group/mcp`, listing all 18 tools and 3 resources with exact input schemas and example JSON-RPC calls.
- **`OGBR-US-14` Bounding AI checkout with passkey Mandate caps:** Show how `rail_book_with_mandate` and `POST /v1/tickets/issue` verify `rail:ticket_issue` (`crs_route` + `max_pence`) fail-closed (`403`) before touching the ticketing core, preventing over-budget, wrong-route, or replayed agent purchases.
- **`OGBR-US-15` Proving correctness with DST & 7-vector Threat-Sim:** Explain `bun run threat-sim`, the 7 attack/mutant pairs across 1,000 simulated crash/retry schedules, and static Pragma 2.0 boundary enforcement (`bunx pragma lint . --strict`).
- **`OGBR-US-16` Self-hosting the 10-Worker stack with cf CLI:** Provide exact commands to boot locally in 30 seconds, deploy all 10 Workers in topological order via `bun run deploy` (`cf` CLI, zero `wrangler`), configure custom domains (`passkey-site.ts`), and rotate `OAUTH_JWT_SIGNING_KEY` with zero downtime.

---

## 4. Page Type Blueprints

Every page in `apps/web/src/content/docs/` fits one of seven page types:

| Page type | Target length | Required anatomy | Never include |
|---|---|---|---|
| **Pillar Overview** (`/<pillar>/index.md`) | 220–400 words | Outcome opening → 3–4 crisp capability bullets → compact flow diagram → `:::cards` of 4 links (Quickstart, Origin Story, Top Guide, Reference). | Long flag/field tables, exhaustive caveats. |
| **Quickstart** (`/<pillar>/quickstart.md`) | 300–600 words | 1-line prerequisite → `**End state:** ...` → `:::steps` walkthrough with `[agent]` on AI-run steps + `title="Example output"` after read/inspect commands → 2–3 next links. | Full plumbing reference, walls of theory. |
| **Outcome Guide** (`/guides/<slug>.md`) | 500–950 words | Concrete problem & outcome → flow diagram where helpful → `:::steps` walkthrough with real commands/requests/code and `Example output` → Verification check → Next steps. | Hand-wavy prose without runnable commands or real payloads. |
| **Origin Story** (`/<pillar>/concepts/origin-story.md`) | 350–650 words | Real failure mode → why common workarounds fail → structural design choice → how it connects to the rest of Open GBR. | Marketing buzzwords, `"Why choose us"` pitch tables. |
| **Concept Deep Dive** (`/<pillar>/concepts/<slug>.md`) | 450–850 words | Mental model → invariants & lifecycle → worked example → cross-links to Reference. | Unverified guesses about code behavior. |
| **Known Limitations** (`/<pillar>/concepts/known-limitations.md`) | 200–450 words | Honest operational caps, rate/size bounds, and accreditation/scope non-goals grouped into 2–3 clear sections. | Security guarantees dressed as caveats, or trivial typos. |
| **Reference / Platform** (`/<pillar>/reference/*`, `/platform/*`) | Complete, scannable | Contract overview → crisp tables → exact verified routes, query parameters, JSON shapes, error codes, env vars, and concrete recovery steps. | Unverified flags, invented routes, roadmap promises. |

---

## 5. Formatting & UI Composition Rules

1. **Compose UI strictly from `@sibylline-labs/ui`.** Never invent custom color tokens, `rounded-full` pill buttons/badges, or dev-only visual review toolbars. All docs UI works across all three skins (`Sibylline`, `GBR`, `GOV.UK`) and passes WCAG 2.2 AA (`axe-core` 0 violations) at 375px, 768px, and 1280px.
2. **Outcome-driven `description:` frontmatter.** Every `.md` file declares YAML frontmatter with `title:` and an outcome-driven `description:` (never `"Covers ..."`). Never repeat `# H1` in the markdown body.
3. **Structured directives.**
   - Callouts: `:::tip[Title]`, `:::note[Title]`, `:::caution[Title]` (never bare `## Tip:` headings).
   - Step walkthroughs: `:::steps` containing `#### Step N: Title` or `#### Step N: Title [agent]` for steps executed by a coding agent.
   - Link cards: `:::cards` containing `- [Title](/docs/...) — Short outcome summary`.
4. **Show example output for every read/inspect command.** Immediately follow read/verify commands with a fenced ```` ```json title="Example output" ```` or ```` ```text title="Example output" ```` block.
5. **Single-line, badge-free sidebar.** Every sidebar label in `apps/web/src/lib/docs/sidebar.ts` is `<= 24` characters, carries no `Preview`/`Beta`/`WIP` markers, and resolves to a live route.
6. **Keep code lines readable.** Wrap long `curl` and CLI invocations with `\` and format JSON across multiple lines.

---

## 6. Verification & Structural Iteration Process

Every substantive docs iteration follows the 5-stage loop:

1. **Measure the baseline first.**
   - Run `bun run audit:docs --json` to capture page/word counts, tier mix, `[agent]` step & `Example output` coverage, and `/llms-overview.txt` byte budget.
   - Run the bounded 5-fetch cold-reader evaluation in [`eval/cold-reader-protocol.md`](./eval/cold-reader-protocol.md) against [`eval/buyer-stories.json`](./eval/buyer-stories.json). Classify every `PARTIAL` or `FAIL` as either a **Docs / IA / Discovery Gap** (fix here) or a **Product / Accreditation Gap** (document honestly in `Known limitations`).
2. **Shape Information Architecture before rewriting copy.**
   - Maintain the 3-zone sidebar (`Start Here` → 4 `PILLAR_BLOCKS` → `Platform & Evaluation`) and 5-slot pillar block grammar (`Overview` → `Quickstart` → `3` Champion Guides → collapsed `Concepts` [`Origin Story` first, `Known limitations` last] → collapsed `Reference`).
3. **Compose UI strictly from `@sibylline-labs/ui`.**
   - Verify layout, contrast, keyboard navigation, and mobile drawer behavior in Chrome across all 3 skins and 3 viewports (`apps/web/test/ui-layout.test.ts`).
4. **Author pages & synchronize single-fetch discovery.**
   - Keep `apps/web/src/lib/docs/llms-content.ts` (`/llms-overview.txt` within `8–32 KiB`, `/llms.txt` linking `llms-overview.txt` before `llms-full.txt`), per-page `/docs/*.md` mirrors, and `eval/buyer-stories.json` updated in the same PR.
5. **Verify, build, and re-evaluate.**
   - Run `bun run audit:docs --check` and `bun scripts/ci.ts`.
   - Re-run affected cold-reader pillars against the built Worker to confirm the score delta live.
