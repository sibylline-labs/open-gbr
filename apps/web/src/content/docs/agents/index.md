---
title: Agents & Verification
description: Connect AI agents to Open GBR's 18-tool Streamable HTTP MCP server, cap agent checkout with passkey Mandates, run 8-vector threat simulation, and deploy with the GA cf CLI.
pillar: Agents & Verification
tier: overview
---

Open GBR treats AI agents as first-class rail callers — without ever giving an LLM unconstrained spend authority or shipping vibe-coded infrastructure. Every tool validates arguments strictly against Effect schemas, every financial action requires a passkey-signed `@sibylline-labs/mandate`, and every defence is tested against deliberate bug mutants in CI.

- **Streamable HTTP `/mcp` server (`2025-03-26`)** — Exposes 18 UK rail tools and 3 JSON resources at `https://opengbr.sibylline.group/mcp` covering stations, fares, £0-fee split-ticketing, live trains, TD signalling, eTicket inspection, Delay Repay, and Mandate-capped checkout.
- **Cryptographic passkey spend caps (`@sibylline-labs/mandate`)** — `rail_book_with_mandate` (`rail:ticket_issue`), `rail_claim_delay_repay` (`rail:delay_repay`), `rail_refund_ticket` (`rail:ticket_refund`) and `rail_change_ticket` (`rail:ticket_change`) verify `crs_route`, `ticket_utn`, and integer `max_pence` fail-closed (`403` / `-32003`) before touching `open-gbr-tis`.
- **1,000-seed simulation & 8-vector Threat-Sim** — `bun run threat-sim` runs 8 adversarial attacks against both hardened code and deliberate bug mutants across 1,000 simulated crash/retry schedules (`8/8 attacks blocked · 8/8 mutants caught`).
- **Pragma 2.0 static boundaries & GA `cf` CLI** — `pragma.ts` verifies every service binding, money door, and secret custody boundary in CI, while `bun run deploy` ships all 10 Workers with zero `wrangler`.

```mermaid
flowchart LR
  Agent["AI Agent / MCP Client"] -->|"POST /mcp (18 tools, 3 resources)"| Gw["open-gbr-gateway"]
  Gw -->|"Read tools"| Read["journey · darwin · live-ingest"]
  Gw -->|"Verify Mandate (rail:ticket_issue / rail:delay_repay)"| Check{"Valid + In Cap?"}
  Check -->|"No"| Deny["403 / JSON-RPC -32003 (Fail Closed)"]
  Check -->|"Yes"| Tis["open-gbr-tis (TisLedger)"]
```

## Where to Start

:::cards
- [Agents Quickstart](/docs/agents/quickstart) — Initialize an MCP session, list all 18 tools and 3 resources, and watch an unmandated booking fail closed with `403`.
- [Origin Story](/docs/agents/concepts/origin-story) — Why prompt instructions never bound AI spend and why every defence must catch its own bug mutant.
- [Cap Agent Rail Spend](/docs/guides/cap-agent-rail-spend) — Build and verify `rail:ticket_issue` and `rail:delay_repay` passkey Mandates end to end.
- [MCP Tools & Resources Reference](/docs/agents/reference/mcp-reference) — Exact input schemas, validation rules, and resource URIs for `/mcp`.
:::
