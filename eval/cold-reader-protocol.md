# Cold-Reader Evaluation Protocol

This protocol measures whether Open GBR's site docs (`https://opengbr.sibylline.group/docs`) actually answer the **16 canonical reader & evaluator questions** (`OGBR-US-1` – `OGBR-US-16` in [`./buyer-stories.json`](./buyer-stories.json)) for a cold human developer, technical evaluator, or external AI chat agent—not just whether a fact exists somewhere inside the GitHub repository.

---

## 1. Why Bounded Cold-Reader Evals Matter

Repository READMEs and deep Markdown files hide discovery failures on the live web surface. At the pre-overhaul baseline (`b4db8ec`), Open GBR already ran an 8-Worker Cloudflare stack with OAuth 2.1, live GB train streaming, passenger vaults, RSPS3001/RSPS3030 codecs, and 7-vector threat simulation—yet `/docs` was a single 220-word page with zero guides, zero `/llms-overview.txt`, and **0 / 16 passing stories**.

Running both **`bun run audit:docs --check`** (fast structural, drift, and hygiene telemetry) and **bounded cold-reader evaluations** (real fetch-constrained discovery) keeps both layers honest.

---

## 2. Rules of Engagement

Every cold-reader run evaluates one pillar (or all 4 pillars in parallel) under strict isolation:

1. **Zero prior context.** Each evaluator starts in a fresh context window with **no access to local source code or prior chat history**—only the target site URL (`https://opengbr.sibylline.group` or a local built Worker preview `http://127.0.0.1:<port>`) and the `buyerQuestion`s from `eval/buyer-stories.json`.
2. **Hard fetch budget: max 5 URL fetches per pillar group.** Evaluators begin at `/llms-overview.txt`, `/llms.txt`, or `/docs`—just like an external AI chat session or cold developer—and may fetch at most **5 URLs total** per pillar (including `.md` mirrors or HTML pages).
3. **Quote-locked evidence.** Every verdict cites exact fetched URLs and verbatim quoted lines proving each `passCriteria` item. Never infer or extrapolate beyond quoted text.
4. **No credit for unreachable pages.** If the answer exists on a page the evaluator could not discover within 5 fetches, score the story `PARTIAL` or `FAIL` and record a **Docs / IA / Discovery Gap**.

---

## 3. Scoring Rubric

| Verdict | Definition |
|---|---|
| **`PASS`** | Every `passCriteria` point in `eval/buyer-stories.json` is answered directly with verbatim evidence within ≤ 5 URL fetches—clear outcome, concrete mechanism, and runnable command/config or verifiable proof. |
| **`PARTIAL`** | The capability is named or summarized, but misses a required proof point (e.g., missing runnable example, missing error code/cap, or buried past the 5-fetch budget). |
| **`FAIL`** | Missing, contradicted by another page, or completely unreachable within 5 fetches. |

### Gap Classification (Required for Every `PARTIAL` or `FAIL`)

Classify every non-`PASS` finding into one of two buckets so iterations stay honest:

- **Docs / IA / Discovery Gap:** Open GBR already implements this, but copy, sidebar navigation, `/llms-overview.txt`, `/llms.txt`, or cross-links failed to surface it clearly. **Action:** Fix in `apps/web/src/content/docs/` and `apps/web/src/lib/docs/`.
- **Product / Accreditation Gap:** The capability is intentionally outside MIT software scope (e.g., live RDG signing keys or RARS2 seat quotas) or not yet shipped. **Action:** Document the boundary calmly in `<pillar>/concepts/known-limitations.md` and `/docs/platform/six-real-walls`.

---

## 4. Reference Baseline (`b4db8ec`, Dec-31)

| Metric | Pre-Overhaul Baseline (`b4db8ec`) |
|---|---|
| **Cold-Reader Score (≤ 5 fetches)** | **0 PASS · 4 PARTIAL · 12 FAIL** (`0.0%` pass rate) |
| **Site Docs Pages** | `1` route (`/docs`, `apps/web/src/components/Docs.tsx`) · `~220` words |
| **Outcome Guides** | `0` |
| **Origin Stories / Known Limitations** | `0` |
| **Agent Discovery (`/llms-overview.txt`, `/llms-full.txt`, `/docs/*.md`)** | None (`0` bytes; `/llms.txt` listed only public API routes without site docs overview or `.md` mirrors) |

---

## 5. How to Run an Evaluation Iteration

1. **Snapshot structural health first:**
   ```bash
   bun run audit:docs --json
   bun run audit:docs --check
   ```
   Confirm `findings` is `[]` and verify page counts, pillar-block grammar, API/MCP ground-truth coverage, and `/llms-overview.txt` byte budget (`8–32 KiB`).
2. **Fan out 4 isolated cold-reader evaluators** (one per pillar in `eval/buyer-stories.json`: `Fares & Ticketing`, `Live Rail & Signals`, `Build & OAuth Apps`, `Agents & Verification`) against the target URL with a hard 5-fetch budget per evaluator.
3. **Compile the delta scorecard:**
   - Record `PASS / PARTIAL / FAIL` counts and per-story transitions (`FAIL → PASS`, etc.) with exact fetch count and cited URLs.
   - Separate any remaining `PARTIAL` / `FAIL` items into **Docs Gaps** vs **Product / Accreditation Gaps**.
4. **Iterate from a clean base:**
   - Fix Docs Gaps following [`WRITING-DOCS.md`](../WRITING-DOCS.md).
   - Run `bun scripts/ci.ts` and re-run affected pillars to confirm the delta live.
