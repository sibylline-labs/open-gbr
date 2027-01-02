---
title: Origin Story
description: Why AI agent rail checkout needs cryptographic passkey spend caps, static Pragma 2.0 boundaries, and mutant-killing threat simulation instead of prompt guardrails.
pillar: Agents & Verification
tier: origin-story
---

Letting an AI assistant search train times is easy. Letting an AI assistant actually **buy a rail ticket or claim Delay Repay** exposes the two biggest failure modes in modern agentic software: unconstrained tool execution and untested "vibe-coded" financial logic.

## Why Prompt Rules and Happy-Path Tests Fail

1. **System prompts are not access control:** Telling an LLM *"only spend up to £65 on Cardiff trains"* inside a system prompt fails the moment untrusted fare text, station remarks, or user edits hijack context. Without cryptographic parameter verification outside the model, an agent with a booking tool can book £299 First Class tickets on the wrong corridor or replay a stale approval.
2. **Architectural diagrams rot in weeks:** Drawing a tidy box-and-arrow diagram claiming "the frontend never talks to the ticketing ledger" does nothing when a rushed Friday PR imports a ledger client directly into the gateway or reflects an unvalidated CORS `Origin` header.
3. **Green unit tests hide concurrency races:** A sequential test never reveals a check-then-write seat oversell under concurrent retries, a duplicate Darwin webhook draining Delay Repay twice, or a floating-point penny drift accumulating across 1,000 settlements.

## The Structural Design Choice

Open GBR applies three mechanical layers that leave zero room for honour-system security:

- **Pre-execution Mandate enforcement (`@sibylline-labs/mandate`):** Every money tool (`rail_book_with_mandate`, `rail_claim_delay_repay`, `rail_refund_ticket`, `rail_change_ticket`) and write route (`POST /v1/tickets/{issue,delay-repay,refund,change}`) verifies a WebAuthn passkey-signed Mandate at `open-gbr-gateway` before `open-gbr-tis` is ever invoked. Route, ticket UTN, integer-pence cap, expiry, and RP origin are verified cryptographically; any mismatch fails closed with `403`.
- **Executable architecture (`@sibylline-labs/pragma`):** Every Worker declares its archetype, doors, callers, secrets, and external ports in `pragma.ts`. `Hera.createWorker` ties those declarations directly to TypeScript handler compilation, and `pragma lint . --strict` blocks any boundary violation in CI.
- **Adversarial mutant verification (`packages/threat-sim` & `HeraDst`):** Every single one of Open GBR's 7 threat-sim scenarios runs against both the hardened code and a deliberate bug mutant across 1,000 deterministic crash/retry schedules — proving not just that tests pass, but that the test harness catches regressions immediately.
