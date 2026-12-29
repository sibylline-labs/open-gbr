# Contributing to Open GBR

Welcome, disgruntled taxpayers, rail-data veterans, Effect/TypeScript builders, and accessibility nerds. Every PR that makes UK rail ticketing simpler, faster, more transparent, or better tested is warmly welcomed.

Before writing code, read **[`NOTICE.md`](NOTICE.md)** and the two core stack references below — **Pragma 2.0** and **Hera** enforce the repository's architecture and runtime guarantees automatically in CI.

---

## 1. Required Reading: Hera & Pragma 2.0

This repo is built on two open-source Sibylline Labs foundations. Keep both docs open when adding routes, Workers, Durable Objects, money flows, or external rail ports:

### Hera (`@sibylline-labs/hera` — Effect v4 LTS Runtime)
* **Docs:** [https://docs.sibylline.group/hera/](https://docs.sibylline.group/hera/)
* **Source & Guides:** [https://github.com/sibylline-labs/hera](https://github.com/sibylline-labs/hera)
* **Key rules in this repo:**
  * **Effect v4 LTS only (`effect@4.2+`)** — never write Effect v3 idioms (`Context.Tag`, `catchAll`, `fork`, `@effect/platform`). Verify imports against `node_modules/effect` and the Hera docs.
  * Domain operations use `Hera.fn("Domain.op")(function* (...) { ... })` with Effect `Schema` validation and `HeraError.define(...)` RFC 7807 errors.
  * Tests use `HeraTest` and **`@sibylline-labs/hera/testing/dst`** for seeded deterministic simulation and shrinking.

### Pragma 2.0 (`@sibylline-labs/pragma` — Typed `pragma.ts` Architecture & Financial Gates)
* **Docs:** [https://docs.sibylline.group/pragma/](https://docs.sibylline.group/pragma/) · [Quickstart](https://docs.sibylline.group/pragma/quickstart/) · [Boundaries](https://docs.sibylline.group/pragma/boundaries/) · [Pragmas](https://docs.sibylline.group/pragma/pragmas/)
* **Source:** [https://github.com/sibylline-labs/pragma](https://github.com/sibylline-labs/pragma)
* **Key rules in this repo:**
  * Architecture lives in directory-level **`pragma.ts`** files (`defineEstate`, `defineService`, `defineObject`, `defineDoor`, `defineClient`) using `@sibylline-labs/pragma`, `@sibylline-labs/pragma/arch`, and `@sibylline-labs/pragma/finance`.
  * **Zero YAML manifests:** never add `pragma.yaml` or `eris.yaml` (Pragma 2.0 fails closed with `yaml-manifest-deprecated`).
  * **Zero home-rolled Pragma shims:** import all `define*` constructors and archetypes directly from `@sibylline-labs/pragma*`.
  * Useful authoring verbs:
    ```bash
    bunx pragma lint . --strict              # verify all 6 static + financial gates
    bunx pragma inspect open-gbr-tis         # <=10-line slice of a service/door/object
    bunx pragma graph . --format mermaid     # render current architecture graph
    ```

### Mandate (`@sibylline-labs/mandate`)
* **Docs:** [https://docs.sibylline.group/mandate/](https://docs.sibylline.group/mandate/) · [Playground](https://docs.sibylline.group/mandate/playground/)
* **Source:** [https://github.com/sibylline-labs/mandate](https://github.com/sibylline-labs/mandate)

---

## 2. Development Setup

Requirements: [Bun](https://bun.sh) (`>= 1.4`) and [`ast-grep`](https://ast-grep.github.io) (enforced in CI).

```bash
bun install --frozen-lockfile
bun run ci
```

Cloudflare Workers use the GA **`cf` CLI** (`cloudflare.config.ts`) — **never add `wrangler`, `wrangler.jsonc`, or `wrangler.toml`**.

---

## 3. Non-Negotiable Engineering Invariants

1. **Integer pence only (`Minted<Pence>`):** Never represent money, fares, Railcard discounts, split-ticket savings, or Delay Repay payouts as floating-point GBP. All money moves through branded integer minor units enforced by `@sibylline-labs/pragma/finance`.
2. **Pure zero-I/O rail core:** `packages/rail-core/` must never import `node:fs`, `fetch`, `Date.now`, or `Math.random` directly — keep fare/routeing/split-ticket/barcode math deterministic so it runs identically in Cloudflare Workers, Bun CI, and the browser DST Seed Lab.
3. **Strict boundary separation:** Public search (`apps/gateway`, `apps/web`) never touches settlement state or external vendor keys; TIS money doors (`apps/tis`) require explicit payment/mandate verification and reconcile keys before calling external rails.
4. **Watermarked test eTickets only:** Any `RSPS3001` Type 06 Aztec output produced without an accredited RDG key must carry an explicit `TEST / UNACCREDITED` marker and never impersonate a live TOC issuer ID.
5. **Supply-chain hardening:** Never weaken `.npmrc` or `bunfig.toml` (`minimumReleaseAge`, `ignore-scripts=true`).

---

## 4. High-Impact Contribution Lanes

Pick a lane and open a focused PR:

* **Fares & Routeing (`packages/rail-core`, `apps/journey`):** `RSPS5045` flat-file parsers, 2-char restriction codes, Railcard minimum fares, Routeing Guide map-chain evaluator, NRCoT Condition 19 split-ticketing edge cases.
* **Live Trains & Delay Repay (`apps/darwin-ingest`):** Rail Data Marketplace Darwin `LDBWS` / PubSub ingestion, TOC-specific Delay Repay thresholds (15/30/60/120 min), cancellation & missed-connection attribution.
* **Barcode & Wallet Fulfilment (`packages/rail-core`, `apps/tis`):** FOIA `RSPS3001` v03-00 Type 06 bitfield golden vectors, Aztec SVG/PNG renderer, `RSPS3030` PDF & Apple Wallet `.pkpass` generator.
* **Rail Twins & DST (`packages/rail-twins`):** Fault-injected `Rars2Twin`, `RcsTwin`, and `LennonTwin` schedules with 1,000-seed `@sibylline-labs/hera/testing/dst` invariants.
* **Passenger UX, Accessibility & Welsh (`apps/web`):** WCAG 2.2 AA compliance, `cy-GB` Welsh translations, offline PWA ticket wallet, interactive Aztec inspector, and browser DST Seed Lab.
* **Agent-Native Retail (`apps/gateway`):** MCP tools + `@sibylline-labs/mandate` passkey checkout and automatic Delay Repay workflows.

---

## 5. Submitting a Pull Request

1. Branch from `main` with a clear descriptive name (e.g. `feat/rsps3001-type06-encoder`).
2. Run `bun run ci` locally — typecheck, `oxlint`, `ast-grep`, tests, and `pragma lint . --strict` must all pass.
3. Open a PR explaining the rail spec/behaviour covered, test vectors or DST seeds added, and any `pragma.ts` boundary changes.

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
