---
title: Run Threat Simulation
description: Execute Open GBR's 8-vector adversarial threat simulator, 1,000-seed deterministic simulation suites, and static Pragma 2.0 boundary checks to prove defences catch real bugs.
pillar: Agents & Verification
tier: guide
---

Ordinary unit tests prove a happy path works; they rarely prove that a concurrency race, floating-point leak, or skipped verifier would actually fail CI. Open GBR pairs every core security and financial invariant with **1,000-seed deterministic simulation (`HeraDst`)**, **8 adversarial attack vectors**, and **7 deliberate bug mutants** (`packages/threat-sim`) — proving both that attacks fail closed on hardened code **and** that breaking any guard immediately breaks CI.

## The Seven Threat-Sim Vectors

| ID | Attack Vector | Hardened Invariant | Paired Bug Mutant Caught |
|---|---|---|---|
| **S1** | Forged or escalated barcode | `RSPS3001` RSA-1024 + SHA-256 seal + `ZZ` issuer guard | Verifier skipping signature & issuer checks |
| **S2** | Seat oversell race (`RARS2`) | Serialized reservation lock across 1,000 crash/retry schedules | Check-then-write race mutant (shrunk to 1 step) |
| **S3** | Double Delay Repay or refund drain | Deterministic idempotency key & 100% fare cap on Delay Repay plus refunds across 1,000 schedules | Non-idempotent refund mutant (shrunk to 2 steps) |
| **S4** | AI agent spend-cap escape | Gateway Mandate `crs_route`, `ticket_utn` + `max_pence` check before `tis` | Ticketing door skipping Mandate verification |
| **S5** | Penny-rounding salami drift | Integer `Pence` branded arithmetic + double-entry `LENNON` conservation | Float GBP mutant (leaks £13.75 / 1,375p) |
| **S6** | Boundary & secret leak | Pragma 2.0 `pragma.ts` estate gates + `ast-grep` rules | Toothless boundary-policy shim mutant |
| **S7** | Scorecard tampering | Strict fail-closed scorecard gate | Permissive gate mutant ignoring failures |
| **S8** | Prompt injection at the AI concierge | Read-only tools, capped offers, session-only vault, spend caps, cite-or-abstain | One broken seam for each of the five |

:::steps
#### Step 1: Run the full 8-vector adversarial scorecard

```bash
bun run threat-sim
```

```text title="Example output"
Open GBR Adversarial Threat-Sim Scorecard
  PASS  S1  Forged or escalated barcode        (blocked · mutant caught)
  PASS  S2  Seat oversell race (RARS2)         (blocked · mutant caught)
  PASS  S3  Double Delay Repay drain           (blocked · mutant caught)
  PASS  S4  AI agent spend-cap escape          (blocked · mutant caught)
  PASS  S5  Penny-rounding salami drift        (blocked · mutant caught)
  PASS  S6  Boundary & secret leak             (blocked · mutant caught)
  PASS  S7  Scorecard tampering                (blocked · mutant caught)
  PASS  S8  Concierge prompt injection          (blocked · mutant caught)
Scorecard: 8/8 attacks blocked · 8/8 bug mutants caught
```

Pass `--json` (`bun run threat-sim --json`) for machine-readable CI telemetry.

#### Step 2: Run the 1,000-seed `HeraDst` concurrency suite directly

```bash
bun test packages/rail-twins/test/rars2-twin.test.ts
```

```text title="Example output"
bun test v1.4
packages/rail-twins/test/rars2-twin.test.ts:
✓ RARS2 twin never oversells last Advance seat across 1,000 simulated crash/retry schedules
✓ TisLedger settles Delay Repay idempotently with exact penny conservation across 1,000 schedules
```

#### Step 3: Run static Pragma 2.0, `ast-grep`, and full CI gates [agent]

```bash
bun run lint:pragma
bun run lint:rules
bun run ci
```

```text title="Example output"
━━━ pragma-lint (pass)
━━━ ast-grep (pass)
━━━ audit-docs (pass)
━━━ threat-sim (pass)
ci: PASSED
```
:::

:::tip[Selective CI gate execution]
Pass `--list`, `--only <gate,...>`, or `--skip <gate,...>` to `bun scripts/ci.ts` when iterating on one surface (for example `bun scripts/ci.ts --only audit-docs,typecheck,oxlint,pragma-lint`).
:::

## Next Steps

- Explore how Pragma 2.0 verifies doors and clients in [Boundary Enforcement](/docs/agents/concepts/boundary-enforcement).
- Run the interactive Barcode, Pragma, Mandate, and Delay Repay proofs in your browser on [`/proofs`](/proofs).
