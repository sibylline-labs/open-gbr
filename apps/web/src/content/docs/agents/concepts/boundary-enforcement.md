---
title: Boundary Enforcement
description: How Pragma 2.0 pragma.ts declarations, Hera.createWorker bindings, and ast-grep rules mechanically enforce Open GBR's eight-Worker trust boundaries in CI.
pillar: Agents & Verification
tier: concept
---

In Open GBR, architecture is executable TypeScript rather than prose. The estate root `pragma.ts` plus one `pragma.ts` file inside each of the eight `apps/*` directories declare every domain object, service archetype, door, allowed caller, secret, and external port.

## Six Static Invariants Enforced by `pragma lint . --strict`

1. **Archetype separation (`ArchPropertyPack` & `FinancePropertyPack`):**
   - `open-gbr-web` (`Bff`) may call only `open-gbr-gateway/internal`. It can never bind `open-gbr-tis`, hold secrets, or call rail vendors.
   - `open-gbr-gateway` (`EdgeGateway`) owns zero ledger state and zero rail vendor ports; it routes and verifies Mandates and OAuth tokens.
   - `open-gbr-tis` (`FinancialWorker`) is the sole owner of `TisLedger` and all six external rail ports (`rars2`, `rcs`, `tod`, `rspSigning`, `lennonExport`, `passengerAssist`).
   - `open-gbr-accounts` and `open-gbr-clients` (`DomainWorker`) declare EU-jurisdiction Durable Object tenants (`PassengerTenant`, `ClientTenant`).
2. **Compile-time wiring (`Hera.createWorker`):** Every backend Worker builds its handlers from its `pragma.ts` service object via `Hera.createWorker(service, handlers, { clients })`. Missing or undeclared doors or clients fail TypeScript compilation, and `pragma lint` cross-checks every RPC binding against `cloudflare.config.ts`.
3. **Money doors require Mandate scopes:** Every `open-gbr-tis` money door (`issue`, `delayRepay`, `change`, `refund`) carries `money: true` and declares exact `mandateScope` families (`rail:ticket_issue`, `rail:delay_repay`, `rail:ticket_change`, `rail:ticket_refund`) and required predicates (`max_pence`, `crs_route`, `ticket_utn`).
4. **Domain-object minting transitions:** Objects transition from `entry` to `minted` only through declared verifiers (for example `srn:obj:tis/mandate#verified` is minted exclusively by `open-gbr-gateway`).
5. **Companion `ast-grep` rules (`rules/`):** Catch low-level anti-patterns statically across the workspace, including floating-point money math, and `no-persistence-in-live-ingest`.
6. **Live browser snapshot parity (`pragma-snapshot` CI gate):** `scripts/sync-pragma-snapshot.ts --check` ensures the interactive Pragma graph rendered on [`/architecture`](/architecture) and [`/proofs`](/proofs) never drifts from the real `pragma.ts` and `cloudflare.config.ts` files on disk.
