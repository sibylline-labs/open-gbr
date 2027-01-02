# Contributing to Open GBR

Welcome, disgruntled taxpayers, rail-data veterans, Effect/TypeScript builders, and accessibility nerds. Every PR that makes UK rail ticketing simpler, faster, more transparent, or better tested is warmly welcomed.

Before writing code, read **[`NOTICE.md`](NOTICE.md)** and the three core stack references below — **Hera**, **Pragma 2.0**, and **Mandate** enforce this repository's runtime, architectural, and financial guarantees automatically in CI.

---

## 1. Required Reading: Hera, Pragma 2.0 & Mandate

This repo is built on three open-source Sibylline Labs foundations. Keep their live docs open when adding routes, Workers, Durable Objects, money flows, MCP tools, or external rail ports:

### Hera (`@sibylline-labs/hera` — Effect v4 LTS Runtime & DST)

* **Live Docs:** [Overview](https://docs.sibylline.group/hera/) · [Quickstart](https://docs.sibylline.group/hera/quickstart/) · [Workers, Routes & RPC](https://docs.sibylline.group/hera/workers-routes-and-rpc/) · [SQLite DOs & Outbox](https://docs.sibylline.group/hera/durable-objects-and-outbox/) · [Deterministic Testing (DST)](https://docs.sibylline.group/hera/testing/) · [Errors & Logging](https://docs.sibylline.group/hera/errors-and-logging/)
* **Source:** [github.com/sibylline-labs/hera](https://github.com/sibylline-labs/hera)
* **Key rules in this repo:**
  * **Effect v4 LTS only (`effect@4.2+`)** — never write Effect v3 idioms (`Context.Tag`, `catchAll`, `fork`, `@effect/platform`). Verify imports against `node_modules/effect` and the Hera docs.
  * Build a Worker from its `pragma.ts` with `Hera.createWorker(service, handlers, { clients })`: one handler per declared door, one factory per declared client. Keep the factories in a `const clients`, or in the same file as the `createWorker` call, so `pragma lint` can check their bindings.
  * Domain operations use `Hera.fn("Domain.op")(function* (...) { ... })` with Effect `Schema` validation and `HeraError.define(...)` RFC 7807 errors.
  * Stateful ledgers (`apps/tis/src/tis-ledger.ts`) extend `TenantDurableObject` with lazy initialization and an atomic transactional outbox.
  * Concurrency and money invariants are proven with `HeraTest` and **`@sibylline-labs/hera/testing/dst`** across 1,000 deterministic seeds with negative-mutant shrinking:

```text
$ bun test packages/rail-twins/test/rars2-twin.test.ts
bun test v1.5.0 (9749a871a)

 13 pass
 0 fail
 51 expect() calls
Ran 13 tests across 1 file. [4.73s]
```

Those 13 tests exercise 1,000-seed `HeraDst` suites for `RARS2` seat quotas, two-node Delay Repay 15/30 payouts, `LENNON` double-entry integer-pence conservation, refunds and changes racing Delay Repay, and the recovery of unclear orders — plus 25 deliberate negative mutants that must fail and shrink to minimal counterexamples.

### Pragma 2.0 (`@sibylline-labs/pragma` — Typed `pragma.ts` Architecture & Financial Gates)

* **Live Docs:** [Overview](https://docs.sibylline.group/pragma/) · [Quickstart](https://docs.sibylline.group/pragma/quickstart/) · [Authoring Reference](https://docs.sibylline.group/pragma/reference/pragmas-syntax/) · [Gates, Posture & Pins](https://docs.sibylline.group/pragma/concepts/boundaries-and-gates/) · [Graph & Dash](https://docs.sibylline.group/pragma/guides/code-derived-architecture-graph/) · [CLI & Errors](https://docs.sibylline.group/pragma/reference/cli-and-errors/)
* **Source:** [github.com/sibylline-labs/pragma](https://github.com/sibylline-labs/pragma)
* **Key rules in this repo:**
  * Architecture lives in directory-level **`pragma.ts`** files (`defineEstate`, `defineService`, `defineObject`, `defineDoor`, `defineClient`, `defineDurableObject`, `defineKey`) using `@sibylline-labs/pragma`, `@sibylline-labs/pragma/arch`, and `@sibylline-labs/pragma/finance`.
  * **Typed boundary declarations:** declare all boundaries in `pragma.ts` so Pragma 2.0 and `scripts/ci.ts` can verify them statically.
  * **Zero home-rolled Pragma shims:** import all `define*` constructors and archetypes directly from `@sibylline-labs/pragma*`.
  * Useful authoring verbs with live expected output:

```text
$ bunx pragma lint . --strict
pragma: clean (0 findings)

$ bunx pragma inspect open-gbr-tis
service open-gbr-tis (apps/tis/pragma.ts:37)
archetype FinancialWorker · tenant OrgTenant
owns objects=[RailTicket, TisSettlement, TisRefund, TisExchange +1] dos=[TisLedger:us]
keys [TIS_ATTESTATION_KEY:signing] · vendors [none]
doors issue(binding callers=open-gbr-gateway money), delayRepay(binding callers=open-gbr-gateway, open-gbr-darwin-ingest money), change(binding callers=open-gbr-gateway money), refund(binding callers=open-gbr-gateway money), recovery(binding callers=open-gbr-gateway)
clients rars2->srn:res:rdg/service/rars2[https], rcs->srn:res:rdg/service/rcs[https], tod->srn:res:rdg/service/tod[https], rspSigning->srn:res:rsp/service/signing[https], passengerAssist->srn:res:rdg/service/passenger-assist[https], lennonExport->srn:res:rsp/service/lennon[https]

$ bunx pragma graph . --format mermaid
# Renders the live Mermaid architecture graph embedded in docs/ARCHITECTURE.md
```

### Mandate (`@sibylline-labs/mandate` — Passkey-Signed Spend Authority)

* **Live Docs:** [Overview](https://docs.sibylline.group/mandate/) · [Quickstart & CLI](https://docs.sibylline.group/mandate/quickstart/) · [Passkey & Edge PoP Playground](https://docs.sibylline.group/mandate/playground/) · [Executor & MCP Middleware](https://docs.sibylline.group/mandate/reference/sdk-and-middleware/) · [HTTP Edge PoP](https://docs.sibylline.group/mandate/concepts/tiers-and-pop/) · [Scopes & `narrows()` Lattice](https://docs.sibylline.group/mandate/concepts/narrows-lattice/)
* **Source:** [github.com/sibylline-labs/mandate](https://github.com/sibylline-labs/mandate)
* **Key rules in this repo:**
  * Ticket issuance (`POST /v1/tickets/issue` and MCP tool `rail_book_with_mandate` in `apps/gateway/src/mandate.ts`) enforces the `rail:ticket_issue` scope registry with `crs_route` (set of `CRS-CRS` station pairs) and integer `max_pence` spend caps via Mandate's monotonic `narrows()` lattice.
  * Verification fails closed (`HTTP 403`) **before** `open-gbr-gateway` ever touches the `TIS` service binding.

---

## 2. Development Setup & 2-Minute Rail Data Marketplace Guide

Requirements: [Bun](https://bun.sh) (`>= 1.4`), [Node.js](https://nodejs.org) (`>= 22.19`, for `cf build` and `workerd` E2E), [`ast-grep`](https://ast-grep.github.io) (enforced in CI), and a running [Docker](https://docs.docker.com/get-started/get-docker/) daemon for the live train engine's image. Without Docker, run `bun scripts/ci.ts --skip live-container`; CI runs that gate for you. CI runs the Chrome page tests (`test-browser`) as four parallel shards (`bun scripts/ci.ts --only cf-build,test-browser --shard 2/4`, building the Workers first so the build never counts against a test file's timeout); `test` runs every other test file. Both gates pick up whatever `bun test` does: `*.test.*`, `*_test.*`, `*.spec.*` and `*_spec.*` in `.ts`, `.tsx`, `.js`, `.jsx`, `.mts`, `.cts` and the like.

```bash
bun install --frozen-lockfile
bun run ci                    # full CI gate: scrub, tsc, oxlint, ast-grep, pragma, cf build (10 Workers), unit tests, workerd E2E, the live engine container & 8/8 threat-sim
bun run build:workers         # build & verify all 10 Cloudflare Workers via cf build, or only those named: bun run build:workers apps/gateway
bun run test:e2e              # boot all 10 Workers + SQLite DOs + RAIL_EVENTS Queue in one workerd instance (needs Docker), check every page's link-preview tags, and run passenger accounts, developer apps and their sign-in end to end
CLOUDFLARE_ACCOUNT_ID=<id> bun run deploy   # ensure queues, deploy all 10 Workers in topological order, bind test keys & smoke-verify
bun run dev                   # local journey & split-ticket server on http://localhost:8788 (zero keys)
bun run --cwd apps/web dev    # local TanStack Start passenger web app & interactive proof labs
bun run threat-sim            # 8/8 attacks blocked · 8/8 negative mutants killed · 1,000 DST seeds
```

Cloudflare Workers are configured with `cloudflare.config.ts` and deployed via the **`cf` CLI**.

### Change the Passenger UI (`apps/web`)

Every route sets its title, description, per-route social preview card, link-preview tags and canonical URL in `PAGE_HEADS` (`apps/web/src/lib/page-head.ts`) via `routeHead(...)`; `tests/e2e/web-meta.e2e.test.ts` automatically verifies every entry in `PAGE_HEADS`. All preview cards (`apps/web/public/og-image.png` and `apps/web/public/og/*.png`) and PNG icons are rendered by `bun apps/web/scripts/render-social-assets.ts`: re-run it when the brand mark or any page's card copy changes, inspect the results, and commit them.

Components and design tokens come from the public [Sibylline UI](https://github.com/sibylline-labs/ui) shadcn registry, set up in `apps/web/components.json`:

```bash
cd apps/web && bunx shadcn@4.24.1 add @sibylline/dialog   # add a component, or name an installed one to update it
bun run build:cf && bun test test/ui-layout.test.ts       # layout, keyboard & WCAG 2.2 AA in Chrome
bun test test/live-map.test.ts test/live-signals.test.ts   # the live map and berth diagram, against a feed the test controls
```

* `src/components/ui/`, `src/lib/sibylline-*.ts` and `styles/sibylline-tokens.css` are installed files. Fix a defect in the registry rather than here. Three local changes have to be kept when you update: the list of skins in `sibylline-skin-names.ts`, `renderLink` and `quiet` in `nav-header.tsx`, and keywords that rank as names do in `sibylline-match.ts`.
* Use token utilities (`bg-panel`, `text-ink-2`, `rounded-sm`), never a raw colour, so all three skins work: `?skin=sibylline`, `?skin=gbr` and `?skin=govuk`.
* Controls are rectangles. The `no-pill-controls` ast-grep rule fails CI on `rounded-full` and similar.
* Each page is a file in `src/routes/` over a component in `src/components/`. Link between them with TanStack Router's `<Link>`, so the wallet, language and skin survive the move. A search lives in the address (`src/lib/journey-search.ts`), and a price never does.
* The film in the header and the first-visit dialog streams from the public R2 bucket `open-gbr-media`, and its address is in `src/lib/film.ts`. For a new cut, upload it under a new name that carries its hash, point `FILM_SRC` at it, and replace the poster and captions in `public/film/`. The page's `media-src` allows that one host.
* The live map draws only files from this repo: never add a tile service or a map key. `bun scripts/build-rail-map.ts` rebuilds `src/assets/map/` from OpenStreetMap and ONS boundaries. Everything the map shows is also in the list beside it, for the keyboard and for screen readers.
* The berth diagram is drawn from the layout in `packages/live-rail`, never from a published track diagram. A signal is red, clear or not reported. The feed does not tell yellow from green, so no signal is ever drawn in either colour. Red is the one raw colour, `.signal-red` in `src/styles/app.css`.
* The map and the berth diagram stand in the same `LiveFrame`, so that nothing else on the page moves when one takes the other's place.
* Words about how fresh the live feed is come only from `src/lib/feed-status.ts` and `FeedStatus.tsx`, so simulated trains can never be called live.
* The browser suite runs all 9 pages in both languages, at three widths and in every skin, against the built Workers. Run `bun run build:workers` first when you change another Worker.
* Every journey in it opens its page with `watched(context)` and ends with `leave(context)`, so the page is checked after each tap and key press. A new journey does the same. Set `UI_FRAMES=<empty directory>` to keep a picture of every state. See [the page checks](https://github.com/sibylline-labs/ui#page-checks).
* The browser suite needs Google Chrome. Without it the suite is skipped locally, but CI always runs it.

### Change the iPhone App (`apps/ios`)

CI does not build this app, so run both scripts on a Mac with Xcode before you open a PR:

```bash
sh apps/ios/scripts/check.sh       # type-checks the app; prints nothing when it is clean
sh apps/ios/scripts/test-core.sh   # runs the unit tests
```

Keep the data labels (`FeedStatus` in `OpenGBR/Core/RailAPI.swift`) and the `TEST / UNACCREDITED ISSUER` mark on every ticket. Never commit a signing team or a `.pkpass`. See [`apps/ios/README.md`](apps/ios/README.md) for what is simulated.

### Bring Your Own Frontend / Skin

If you have built a UK rail interface mockup, journey planner, or alternate skin, there are three paths to connect it to Open GBR:

* **Wire into the live backend via PR (fastest today):**
  * Open a PR to [`sibylline-labs/open-gbr`](https://github.com/sibylline-labs/open-gbr) adding your skin (under `apps/web`, see [Change the Passenger UI](#change-the-passenger-ui-appsweb)) or standalone frontend, **or** open an [issue](https://github.com/sibylline-labs/open-gbr/issues) with your repo URL, contact details, and origin.
  * Once reviewed, we wire it straight into our live backend: 2,632 GB stations, `RSPS5045` fares, £0-fee Condition 14 split-tickets, live Network Rail trains and signalling, Delay Repay, `RSPS3001` Aztec / Apple Wallet / Google Wallet test eTickets, and `/mcp`.
* **Point your local prototype right now:**
  * Run `bun install --frozen-lockfile && bun run dev` to boot the local journey, fares, and split-ticket API on `http://localhost:8788/v1/*` with zero API keys or Cloudflare account.
  * See **[`docs/API.md`](docs/API.md)** for route schemas, response shapes, and `curl` examples (plus live train feeds when you add free credentials).
  * Note: any UI merged into this repo must preserve integer-pence money (`Pence`), `FeedStatus` live/stale/simulated provenance labels, and `TEST / UNACCREDITED ISSUER` barcode watermarks.
* **Register your app at [`/developers`](https://opengbr.sibylline.group/developers):**
  * We intentionally do not open wildcard CORS (`*`) or unauthenticated anonymous public APIs against the hosted stack.
  * An app registers its exact origins or its public keys, and works once its builder confirms a contact address. It then gets access tokens by OAuth 2.1, with no shared secret. See [Sign-In for Other Apps](docs/API.md#sign-in-for-other-apps-oauth).
  * [`/developers/setup.md`](https://opengbr.sibylline.group/developers/setup.md) has a prompt to paste into a coding agent, and [`/openapi.json`](https://api.opengbr.sibylline.group/openapi.json) describes every route.
  * An app that outgrows its [limits](docs/API.md#limits) can run its own copy with `bun run deploy`.

### Change the Public API

The routes an app can read are the table in [`apps/gateway/src/reads.ts`](apps/gateway/src/reads.ts), each with its query and reply schemas. `/openapi.json`, `/llms.txt` and `/developers/setup.md` are made from it when they are asked for. After a change, run `bun scripts/openapi.ts` and commit [`docs/openapi.json`](docs/openapi.json), so that the change shows in review. The `openapi-fresh` gate fails until you do. `tests/e2e/third-party.e2e.test.ts` drives a small app from another origin through all ten Workers, and needs Docker and Google Chrome.

### Plug In a Free OGL3 Darwin Key (`RDM_DARWIN_API_KEY`) in 2 Minutes

Out of the box, `apps/journey` runs on an authentic 3-corridor seed pack (`packages/rail-core/src/seed/`) and `apps/darwin-ingest` serves sample departure boards for every station, with a fixed London Paddington (`PAD`) board covering every Delay Repay band. To test against live National Rail trains across Great Britain:

1. Register a free [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/) developer account at **[Rail Data Marketplace](https://raildata.org.uk/)**.
2. Subscribe to **Live Departure Board (`LDBWS` JSON)** (schema: [`ldbws.json`](https://realtime.nationalrail.co.uk/LDBWS/static/ldbws.json)) and copy your consumer key (`x-apikey`).
3. **For local Worker dev (`cf dev`):** create `apps/darwin-ingest/.dev.vars` (gitignored — never commit secrets):
   ```dotenv
   RDM_DARWIN_API_KEY=your-rdm-darwin-api-key
   ```
4. **For a deployed Cloudflare Worker:** place the key in a local untracked file and bind it with the GA `cf` CLI:
   ```bash
   bunx cf workers secrets update RDM_DARWIN_API_KEY \
     --worker open-gbr-darwin-ingest \
     --text:file ./rdm-darwin-key.txt
   ```
5. Confirm `GET /healthz` on `open-gbr-darwin-ingest` reports `"darwinConfigured": true`. Remember to delete any temporary key file afterward and never pass secrets on public issue threads or logs.

---

## 3. Non-Negotiable Engineering Invariants

1. **Integer pence only (`Pence`):** Never represent money, fares, Railcard discounts, split-ticket savings, or Delay Repay payouts as floating-point GBP. Enforced by `rules/no-float-currency-literal.yml` (`ast-grep`) and `@sibylline-labs/pragma/finance`. Never cast to `Pence`: build it with `pence()`, `mintPence` or `addPence` from `rail-core`'s `money.ts` (enforced by `rules/no-raw-pence-cast.yml` and its `.tsx` twin).
2. **Pure zero-I/O rail core & browser-safe proof packages:** `packages/rail-core/`, `packages/live-rail/`, `packages/rail-twins/src/`, and `packages/threat-sim/src/` must never import `node:*`, `cloudflare:*` or `bun:*`, or call `fetch`, `Date.now`, `new Date()`, or `Math.random` — keep fare, routeing, split-ticket, barcode, live-train, and DST logic deterministic across Cloudflare Workers, Bun CI, and the browser DST Seed Lab. Enforced by `rules/no-io-in-pure-packages.yml` (`ast-grep`).
3. **Strict Pragma 2.0 boundary separation:** Public search (`apps/gateway`, `apps/web`) never holds vendor settlement keys or owned ledger state; TIS money doors (`apps/tis`) require explicit Mandate verification and reconcile keys before calling external rails.
4. **Watermarked test eTickets only:** Any `RSPS3001` Type 06 Aztec output produced without an accredited RDG key must carry `IssuingSystemID = "ZZ"` and the `TEST / UNACCREDITED ISSUER` watermark, and must reject live TOC issuer IDs fail-closed.
5. **Supply-chain hardening:** Never weaken `.npmrc` or `bunfig.toml` (`minimumReleaseAge`, `ignore-scripts=true`).
6. **Public repository hygiene:** Never commit secrets, private tracker IDs, internal URLs or paths, or planning scratch directories. `scripts/ci.ts` fails closed on every PR.

---

## 4. Good First Issues & Contribution Lanes

Looking for a focused, self-contained first PR? Pick one of these starter tasks (or check open [GitHub Issues](https://github.com/sibylline-labs/open-gbr/issues)):

| Good First Issue | Starting Files | Spec / Context | Verification |
|---|---|---|---|
| **Add a UK corridor to the seed pack** (e.g. Euston ↔ Manchester `EUS`–`MAN` or Waterloo ↔ Exeter `WAT`–`EXD`) | `packages/rail-core/src/seed/corridors.ts`, `apps/web/src/lib/corridors.ts` | National Rail Timetable + `RSPS5045`/`RSPS5046`/`RSPS5047` | `bun test packages/rail-core/test/ && bun run ci` |
| **Add TOC-specific Delay Repay 15 vs 30 operator mapping** (e.g. GWR/Avanti/LNER DR15 vs ScotRail/CrossCountry DR30) | `packages/rail-core/src/delay-repay.ts`, `apps/darwin-ingest/src/events.ts` | Published TOC Passenger Charters | `bun test packages/rail-core/test/ apps/darwin-ingest/test/` |
| **Parse `.NFO` non-derivable fare overrides** in the `RSPS5045` feed reader | `packages/rail-core/src/feeds/rsps5045.ts` | `RSPS5045` P-02-04 ([RSP public specs](https://www.rspaccreditation.org/publicDocumentation.php)) | `bun test packages/rail-core/test/feeds.test.ts` |
| **Model train associations (split/join portions) & fixed London Tube links** | `packages/rail-core/src/planner.ts`, `packages/rail-core/src/feeds/rsps5046.ts` | `RSPS5046` P-04-02 `AA` association records | `bun test packages/rail-core/test/journeys.test.ts` |
| **Add additional FOIA `RSPS3001` Type 06 golden vectors** (Season, Railcard-discounted, cross-London `+` Maltese Cross) | `packages/rail-core/src/rsps3001-vectors.ts`, `packages/rail-core/test/rsps3001.test.ts` | FOIA `RSPS3001` v03-00 Appendix F | `bun test packages/rail-core/test/rsps3001.test.ts` |
| **Expand Welsh (`cy-GB`) copy & station names + WCAG 2.2 AA tests** | `apps/web/src/lib/i18n.ts`, `apps/web/test/accessibility-i18n.test.ts` | Welsh Language Standards & WCAG 2.2 AA (`axe-core`) | `bun test apps/web/test/accessibility-i18n.test.ts` |
| **Add an adversarial scenario + negative mutant** (e.g. cross-org DO tenant escape or replay attack) | `packages/threat-sim/src/scenarios/`, `packages/threat-sim/src/runner.ts` | Must stay zero-Node (`packages/threat-sim/README.md`) | `bun run threat-sim && bun run ci` |

### Broader Domain Lanes

* **Fares & Routeing (`packages/rail-core`, `apps/journey`):** `RSPS5045` flat-file parsers, 2-char restriction codes, Railcard minimum fares, Routeing Guide map-chain evaluator, NRCoT Condition 14 split-ticketing edge cases.
* **Live Trains & Delay Repay (`apps/darwin-ingest`, `packages/live-rail`):** Network Rail train describer and TRUST feeds, signalling bit tables for more areas, learned berth diagrams, Rail Data Marketplace Darwin `LDBWS` / `RSPS5053` PubSub ingestion, TOC-specific Delay Repay thresholds (15/30/60/120 min), cancellation & missed-connection attribution.
* **Barcode & Wallet Fulfilment (`packages/rail-core`, `apps/tis`):** FOIA `RSPS3001` v03-00 Type 06 bitfield golden vectors, ISO/IEC 24778 Aztec SVG/PNG renderer, `RSPS3030` PDF 1.4, Apple Wallet `.pkpass` & Google Wallet pass generator.
* **Rail Twins, DST & Threat Sim (`packages/rail-twins`, `packages/threat-sim`):** Fault-injected `Rars2Twin`, `RcsTwin`, `TodTwin`, and `LennonTwin` schedules with 1,000-seed `@sibylline-labs/hera/testing/dst` invariants and negative-mutant kill proofs.
* **Passenger UX, Accessibility & Welsh (`apps/web`):** WCAG 2.2 AA compliance, `cy-GB` Welsh translations, offline PWA ticket wallet, interactive Aztec inspector, and browser DST Seed Lab.
* **Agent-Native Retail (`apps/gateway`):** Streamable HTTP `/mcp` tools + `@sibylline-labs/mandate` passkey checkout and automatic Delay Repay workflows.

---

## 5. Submitting a Pull Request

1. Branch from `main` with a clear descriptive name (e.g. `feat/rsps5045-nfo-parser` or `fix/railcard-july-exemption`).
2. Run `bun run ci` locally — public scrub, `tsc --noEmit`, `oxlint --deny-warnings`, `ast-grep`, `pragma lint . --strict`, all unit & 1,000-seed DST tests, and `threat-sim` (8/8 + 8/8) must all pass.
3. Open a PR explaining the UK rail spec or behaviour covered, test vectors or DST seeds added, and any `pragma.ts` boundary changes.

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
