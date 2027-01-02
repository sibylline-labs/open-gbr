# `@open-gbr/threat-sim`

Executable, in-repo adversarial threat simulation suite for **Open GBR**, built as a **pure, zero-Node, browser-safe core** that runs identically in Bun CI (`bun run threat-sim`) and client-side in `apps/web`.

Every scenario proves **two** properties (zero security theater):

1. **Red-team attack blocked:** the hardened Open GBR defence rejects the attack.
2. **Negative mutant killed:** a deliberate buggy mutant fails the exact same invariant, proving the check is live and non-vacuous.

## 8 Rail-Retail Threat Scenarios

| # | Scenario | Defence Stack | Negative Mutant Kill Proof |
|---|---|---|---|
| **S1** | Forged / Tampered `RSPS3001` Type 06 Barcode & Class Escalation | WebCrypto ECDSA P-256 + `TEST_ISSUING_SYSTEM_ID` (`ZZ`) + watermark guard | Buggy verifier skipping signature/issuer checks accepts escalated First class & forged `GW` live TOC ID |
| **S2** | Concurrent Seat Oversell / TOCTOU Race (`RARS2` Quota) | [`@sibylline-labs/hera/testing/dst`](https://docs.sibylline.group/hera/) (1,000 seeds) + `@open-gbr/rail-twins` | TOCTOU mutant yielding between capacity check and write is caught & shrunk to minimal counterexample |
| **S3** | Double Delay Repay & Refund Drain (Darwin Bursts, Refund on Top) | [`@sibylline-labs/hera/testing/dst`](https://docs.sibylline.group/hera/) (1,000 seeds) + `calculateDelayRepay` | Non-idempotent mutant yielding before ledger commit is caught & shrunk to minimal counterexample |
| **S4** | Prompt-Injected Agent Spend-Cap Escape | [`@sibylline-labs/mandate`](https://docs.sibylline.group/mandate/) WebAuthn P-256 + [`@sibylline-labs/pragma/browser`](https://docs.sibylline.group/pragma/) | Buggy TIS door skipping Mandate verification issues £299 `PAD-EDB` ticket on £65 `PAD-CDF` cap |
| **S5** | Floating-Point Salami / Penny Drift Attack | `ast-grep` (`no-float-currency-literal`) + `mintPence` + `LENNON` zero-sum ledger | Float GBP settlement mutant leaks pence across 1,000 tickets & trips `no-float-currency-literal` |
| **S6** | Architectural Boundary Erosion & PCI/Secret Custody Leak | [`@sibylline-labs/pragma/browser`](https://docs.sibylline.group/pragma/) (`ArchPropertyPack` + `FinancePropertyPack`) | Toothless archetype shim silently passes custody leak, `EdgeGateway`/`Bff` vendor, & open money door |
| **S7** | Live Scorecard, Browser Export & Fail-Closed Gate | Effect `Schema` + fail-closed `evaluateScorecardGate` | Security-theater gate ignoring `mutantKilled` accepts surviving mutant while hardened gate exits 1 |
| **S8** | Prompt Injection at the AI Concierge | Closed tool union, offers from tool results, gateway-read vault, spend caps, cite-or-abstain policy | One broken seam per vector, each caught by its own check |

## Usage

### CLI & CI

```bash
bun run threat-sim          # human-readable deterministic scorecard (exit 0 only when 8/8 + 8/8 pass)
bun run threat-sim --json   # pure parseable JSON report
```

### Browser (`apps/web`)

Zero `node:*` imports — call directly from client components:

```ts
import { runThreatSimSuite, formatThreatSimScorecard } from "@open-gbr/threat-sim";

const report = await runThreatSimSuite();
console.log(formatThreatSimScorecard(report));
```

## Live Stack References

* **Hera SDK & Deterministic Simulation Testing (DST):** [https://docs.sibylline.group/hera/](https://docs.sibylline.group/hera/)
* **Pragma 2.0 Architecture & Financial Gates:** [https://docs.sibylline.group/pragma/](https://docs.sibylline.group/pragma/)
* **Mandate Cryptographic Spend Authority:** [https://docs.sibylline.group/mandate/](https://docs.sibylline.group/mandate/)
