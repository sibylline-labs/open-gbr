---
title: Architecture
description: Understand Open GBR's ten isolated Cloudflare Workers, Pragma 2.0 trust boundaries, Service Binding topology, and why public search never touches settlement state.
pillar: Platform & Evaluation
tier: security-platform
---

Open GBR separates UK rail retail into **ten small Cloudflare Workers** connected by typed Cloudflare Service Bindings (`WorkerEntrypoint` RPC) and checked statically at CI time by **Pragma 2.0 (`@sibylline-labs/pragma`)**. There is no monolithic backend, no hand-drawn diagram that drifts from code, and no shared database credential crossing service boundaries.

Explore the live interactive topology and mutate boundaries in your browser on [`/architecture`](/architecture).

## The Ten Workers

| Worker | Archetype | Responsibility & Custody Boundary |
|---|---|---|
| `open-gbr-web` | `Bff` | TanStack Start passenger UI (`opengbr.sibylline.group`), offline PWA wallet, and BFF proxy to `open-gbr-gateway` via `InternalGatewayEntrypoint`. Holds zero secrets and zero direct vendor calls. |
| `open-gbr-gateway` | `EdgeGateway` | Two isolated doors: `internal` (binding-only for `open-gbr-web`, full API + `/mcp`, Mandate verifier) and `api` (`api.opengbr.sibylline.group`, OAuth 2.1 Bearer reads only, exact-origin CORS). Holds zero ledger state. |
| `open-gbr-journey` | `DomainWorker` | `RSPS5045`/`RSPS5046`/`RSPS5047` fares, Routeing Guide, Railcard math, and NRCoT Condition 14 split-ticketing over published timetables in R2 (`TIMETABLE_R2`) or built-in seed packs. |
| `open-gbr-tis` | `FinancialWorker` | `TisLedger` SQLite Durable Object, `Pence` integer minor units, money doors (`issue`, `delayRepay`, `change`, `refund`), `RSPS3001`/`RSPS3030` fulfilment, and external rail ports (`RARS2`, `RCS`, `ToD`, `RSP`, `LENNON`, Passenger Assist). |
| `open-gbr-darwin-ingest` | `IngestWorker` | Departure boards (`RDM_DARWIN_API_KEY` or R2 timetable + live overlay), 5-minute cron poller, and `rail-events` Queue producer/consumer dispatching verified delays to `TisDelayRepayEntrypoint`. |
| `open-gbr-live-ingest` | `IngestWorker` | Single in-memory container owned by `LiveEngine` DO consuming RDM Kafka / NROD STOMP (or labelled replay), serving 1 Hz gzip WebSockets and 3 s edge-cached snapshots. Zero persistence. |
| `open-gbr-accounts` | `DomainWorker` | EU-jurisdiction `CeremonyDO`, `IdentityDO`, and per-passenger `PassengerVaultDO` for passwordless passkey/email sign-in, saved tickets, Railcards, commutes, assist profile, and UK GDPR export/erasure. |
| `open-gbr-clients` | `DomainWorker` | EU-jurisdiction `ClientRegistryDO`, `OAuthGrantsDO`, and `CheckoutIntentDO` governing third-party app registration, exact origins, OAuth 2.1 token issuance, and JWKS publication. |
| `open-gbr-campaign` | `DomainWorker` | EU-jurisdiction ledger of open-letter signatures and MP letters, confirmed by email code. |
| `open-gbr-chat` | `DomainWorker` | The AI concierge: read-only rail, policy and gateway-resolved Aftercare lookups, hard spend limits in an EU-jurisdiction `ChatBudgetDO`, and purchase, claim, refund and change offers only a passenger can sign. No binding to `open-gbr-tis`. |

## End-to-End Request Flow

```mermaid
flowchart LR
  Browser["Passenger Browser"] --> Web["open-gbr-web (Bff)"]
  Web -->|"InternalGatewayEntrypoint"| Gw["open-gbr-gateway"]
  ThirdParty["Third-Party App"] -->|"Bearer + Exact Origin"| Gw
  Gw --> Journey["open-gbr-journey"]
  Gw --> Darwin["open-gbr-darwin-ingest"]
  Gw --> Live["open-gbr-live-ingest"]
  Gw --> Accounts["open-gbr-accounts (EU)"]
  Gw --> Clients["open-gbr-clients (EU)"]
  Gw --> Chat["open-gbr-chat (EU)"]
  Chat -->|"read only"| Journey
  Chat -->|"read only"| Darwin
  Chat -->|"read only"| Live
  Gw -->|"Verified Mandate"| Tis["open-gbr-tis (Money)"]
```

## Four Pure Domain Packages

All business logic lives in zero-I/O workspace packages under `packages/` so unit tests, Workers, and browser proof labs run identical code:

- `packages/rail-core` — UK rail stations (2,632 GB stations), `Pence` branded integer arithmetic, `RSPS5045`/`5046`/`5047` evaluators, Condition 14 split solver, Delay Repay math, and `RSPS3001`/`RSPS3030` codecs (SVG, PDF 1.4, `.pkpass`, Google Wallet).
- `packages/live-rail` — Pure TD/TRUST/Darwin Push Port codecs, live GB train state folding, `applyDelta` client resync, and berth schematic builder.
- `packages/rail-twins` — Browser-safe fault-injected `RARS2`, `RCS`, `ToD`, `RSP`, and `LENNON` twins plus 1,000-seed `HeraDst` deterministic simulation harnesses.
- `packages/threat-sim` — Zero-Node 8-vector adversarial threat simulator proving attacks are blocked and paired bug mutants are caught.

## Inspecting the Live Estate

Run Pragma 2.0 inspection locally against any of the ten services:

```bash
bunx pragma inspect open-gbr-tis
bunx pragma lint . --strict
bun run graph
```

```text title="Example output"
service open-gbr-tis (apps/tis/pragma.ts:37)
archetype FinancialWorker · tenant OrgTenant
owns objects=[RailTicket, TisSettlement, TisRefund, TisExchange +1] dos=[TisLedger:us]
keys [TIS_ATTESTATION_KEY:signing] · vendors [none]
doors issue(binding callers=open-gbr-gateway money), delayRepay(binding callers=open-gbr-gateway, open-gbr-darwin-ingest money), change(binding callers=open-gbr-gateway money), refund(binding callers=open-gbr-gateway money), recovery(binding callers=open-gbr-gateway)
clients rars2->srn:res:rdg/service/rars2[https], rcs->srn:res:rdg/service/rcs[https], tod->srn:res:rdg/service/tod[https], rspSigning->srn:res:rsp/service/signing[https], passengerAssist->srn:res:rdg/service/passenger-assist[https], lennonExport->srn:res:rsp/service/lennon[https]
```
