# Open GBR

**An open-source, taxpayer-built reference implementation of UK national rail retail (`DFTO 069/25`) — built in public on Cloudflare Workers, [Hera](https://docs.sibylline.group/hera/), [Pragma 2.0](https://docs.sibylline.group/pragma/), and [Mandate](https://docs.sibylline.group/mandate/).**

> In December 2026, DfT Operator Limited published tender **`DFTO 069/25`** (*Great British Railways Online Retail*, Find a Tender `115137-2026` / `120045-2026`) with an estimated maximum value of **£670m ex-VAT (£804m inc-VAT)** over 5–10 years to replace 14 train-operator websites with one website, app, API gateway, and ticketing engine. Requests to participate close **1 February 2027**.
>
> Read **[`NOTICE.md`](NOTICE.md)** first for the ruthless, honest breakdown of what that £804m ceiling actually bundles (acquiring, 24/7 contact centres, 10-year opex) **and** the exact 3 rail-industry gates that keep an unaccredited weekend repo from opening Euston's ticket barriers on Monday morning. Everything else is software — so we're building it in public under MIT.

---

## What Open GBR Builds (on Real UK Rail Data)

| Layer | Real UK Rail Spec / Open Feed | What Ships Here |
|---|---|---|
| **Timetables** | RDM `Timetable - Full Refresh - Daily` (`RSPS5046`, OGL3 NWR Schedule) | Edge-cached GB timetable & calling-point graph + authentic corridor seed pack for zero-key local dev |
| **Fares & Routeing** | RDM `Fares - Full Refresh - Weekly` (`RSPS5045`) + `Routeing Guide` | Pure Effect/TypeScript fare evaluator, 2-char restriction codes, Railcard minimum-fare rules, and **automatic £0-fee Condition 19 split-ticketing** |
| **Live Trains & Delay Repay** | RDM **Darwin `LDBWS` JSON API** (OGL3) & Darwin PubSub (`RSPS5053`) | Real-time departures, platforms, cancellations, and automatic 15 / 30 / 60 / 120-min **Delay Repay** eligibility calculation |
| **Barcode eTickets** | FOIA-public **`RSPS3001` v03-00** Type 06 Aztec + **`RSPS3030`** eTicket layout | Byte-accurate 233-char Type 06 Aztec encoder/decoder, 11-char UTN (`IssuingSystemID` + 9-char sequence), PDF & Apple Wallet `.pkpass` signed via pluggable `RspSigningPort` (**clearly marked `TEST / UNACCREDITED`**) |
| **TIS & Settlement** | `RARS2` seat quotas, `RCS` (`RSPS2001`), `ToD`, and `LENNON` settlement | Typed Pragma 2.0 external doors backed by deterministic, fault-injected Rail Twins (`packages/rail-twins`) + double-entry `LENNON` ledger exporter |
| **Deterministic Proofs (DST)** | [`@sibylline-labs/hera/testing/dst`](https://docs.sibylline.group/hera/) | 1,000-seed simulation proving zero seat double-allocation, zero double Delay Repay payouts, and exact integer-pence value conservation under crash/retry races |
| **Agent-Native Checkout** | [`@sibylline-labs/mandate`](https://docs.sibylline.group/mandate/) + MCP | Passkey-signed cryptographic spend mandates + MCP server so your AI agent can find the cheapest split-ticket, book within a hard cap, and auto-claim Delay Repay with £0 booking fees |

---

## Architecture (Enforced Statically by Pragma 2.0 + Hera)

Every bounded context is a Cloudflare Worker configured with **`cf`** (`cloudflare.config.ts`, zero `wrangler`), built on **Effect v4 LTS + [`@sibylline-labs/hera`](https://docs.sibylline.group/hera/)**, and checked statically by **[`@sibylline-labs/pragma`](https://docs.sibylline.group/pragma/) (`pragma.ts`)** — zero YAML manifests, zero hand-drawn diagrams that rot.

```text
open-gbr/
├── pragma.ts                   # Estate root: domain objects, RailTenant, Arch & Finance packs
├── apps/
│   ├── gateway/                # EdgeGateway — public HTTP + MCP router (0 vendors, 0 owned state)
│   ├── journey/                # DomainWorker — RSPS5045/5046 fares, Routeing Guide & split-ticketing
│   ├── tis/                    # FinancialWorker — Minted<Pence>, RARS2/RCS/RSP ports, Aztec & LENNON
│   ├── darwin-ingest/          # IngestWorker — live National Rail Darwin LDBWS -> Delay Repay queue
│   └── web/                    # Bff — passenger UI, Aztec inspector, DST Seed Lab & £cost vs £804m ticker
└── packages/
    ├── rail-core/              # Pure zero-I/O UK rail domain, split-ticket solver, RSPS3001 bit-packer
    └── rail-twins/             # Deterministic fault-injected RARS2, RCS, RSP test-signer & LENNON twins
```

### Core Platform Documentation

New to the stack? Start here before opening your first PR:

* **Hera SDK (Effect v4 LTS runtime for Workers, DOs & CLIs):** [docs.sibylline.group/hera](https://docs.sibylline.group/hera/) · [github.com/sibylline-labs/hera](https://github.com/sibylline-labs/hera)
* **Pragma 2.0 (typed `pragma.ts` architecture & financial gates):** [docs.sibylline.group/pragma](https://docs.sibylline.group/pragma/) · [Quickstart](https://docs.sibylline.group/pragma/quickstart/) · [Boundaries](https://docs.sibylline.group/pragma/boundaries/) · [github.com/sibylline-labs/pragma](https://github.com/sibylline-labs/pragma)
* **Mandate (passkey-signed cryptographic spend authority):** [docs.sibylline.group/mandate](https://docs.sibylline.group/mandate/) · [Playground](https://docs.sibylline.group/mandate/playground/) · [github.com/sibylline-labs/mandate](https://github.com/sibylline-labs/mandate)

---

## Quick Start

Requires [Bun](https://bun.sh) (`1.4+`).

```bash
bun install
bun run ci          # typecheck, oxlint, ast-grep, unit & DST tests, pragma lint --strict
bun run graph       # render live Mermaid architecture graph from pragma.ts
```

---

## Join the Disgruntled Taxpayers

Rail engineers, fares nerds, OpenRailData veterans, accessibility advocates, Welsh translators, and curious builders are all welcome. Read **[`NOTICE.md`](NOTICE.md)** and **[`CONTRIBUTING.md`](CONTRIBUTING.md)** to pick a lane and open a PR.

## License

MIT — see [`LICENSE`](LICENSE).
