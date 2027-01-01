---
title: Security & Custody
description: Review Open GBR's trust boundaries, EU passenger data residency, fail-closed Mandate spend verification, exact-origin CORS invariants, and supply-chain hardening.
pillar: Platform & Evaluation
tier: security-platform
---

Open GBR treats security boundaries as mechanically enforced invariants rather than documentation promises. Every boundary below is verified in CI by `pragma lint --strict`, `ast-grep`, `oxlint`, `workerd` E2E tests, and the 7-vector threat simulator.

## Custody & Isolation Matrix

| Surface | Custody Boundary | Mechanical Enforcement |
|---|---|---|
| **Passenger sessions** | Browser holds `__Host-open-gbr-session` (`HttpOnly`, `Secure`). Web BFF forwards bearer to account routes only; gateway hashes to SHA-256; vault stores only the hash. | `apps/web/src/server/account.ts`, same-origin check on state-changing routes, `tests/e2e/accounts.e2e.test.ts` |
| **Passenger PII & health data** | One EU-jurisdiction `PassengerVaultDO` per user (`open-gbr-accounts`). `assist_profile` requires explicit granted consent and deletes atomically on withdrawal. | `PassengerTenant` (`jurisdiction: "eu"`), append-only SQLite triggers on `consent_events`, UK GDPR export & erasure |
| **Third-party apps & CORS** | Zero wildcard `*` CORS, zero shared client secrets, zero cookie forwarding on `api.opengbr.sibylline.group`. `Access-Control-Allow-Origin` accepts only a `RegisteredOrigin` verified from an active app. | Pragma's `EdgeGateway` CORS rules, body-only edge cache, `tests/e2e/public-door.e2e.test.ts` |
| **Ticketing & money doors** | Only `open-gbr-tis` holds ledger state or rail settlement ports. Money doors require a gateway-verified `@sibylline-labs/mandate` proof (`rail:ticket_issue` or `rail:delay_repay`) pinned to `PASSKEY_RP_ID`/`PASSKEY_ORIGIN`. | `FinancialWorker` archetype (`pragma.ts`), `apps/gateway/src/mandate.ts`, `packages/threat-sim` S1–S5 |
| **Live train telemetry** | Zero persistence of national train positions; container receives read-only R2 timetable files through Worker intercept with no bucket credential. | `no-persistence-in-live-ingest` `ast-grep` rule, `apps/live-ingest/pragma.ts` |
| **Public repository & supply chain** | Zero committed secrets, account IDs, or private tracker keys; `.npmrc` pins `ignore-scripts=true` and release age checks. | `public-scrub` CI gate (`scripts/ci.ts`), `.npmrc`, `bunfig.toml` |

## Fail-Closed Defaults Across the Stack

- **Unverified or missing Mandate:** `POST /v1/tickets/issue`, `POST /v1/tickets/{delay-repay,refund,change}`, `rail_book_with_mandate`, `rail_claim_delay_repay`, `rail_refund_ticket`, and `rail_change_ticket` fail closed with HTTP `403` before invoking `open-gbr-tis`.
- **Missing secrets or bindings:** Missing `OTP_PEPPER` or `EMAIL_FROM` answers `503` rather than silently bypassing verification; missing `OAUTH_JWT_SIGNING_KEY` answers `503` before spending any authorization code; missing `GATEWAY` binding fails ticketing writes with `503 gateway_unbound`.
- **Live operator impersonation:** `RspTestSigner` enforces `IssuingSystemID = "ZZ"`. Any barcode claiming a live TOC issuer ID fails closed at both sign and verify time.
- **Public door isolation:** `https://api.opengbr.sibylline.group` strips `Cookie` headers before routing, rejects all non-GET and `/mcp` paths, and enforces `4.5s` isolate standing caches so a suspended app loses access within 5 seconds.

## Security Headers on Every Web Response

`open-gbr-web` wraps every HTML, API, and Markdown response via `withSecurityHeaders`:

- `x-content-type-options: nosniff`
- `x-frame-options: DENY`
- `referrer-policy: strict-origin-when-cross-origin`
- `permissions-policy: camera=(), microphone=(), geolocation=()`
- Strict `content-security-policy` (`default-src 'self'`, `frame-ancestors 'none'`, `base-uri 'self'`)
- Automatic `308` HTTP-to-HTTPS upgrade on non-local hostnames so passkeys and `__Host-` cookies never downgrade.

## Related Documentation

- Test live security defences interactively on [`/proofs`](/proofs) or run [Run Threat Simulation](/docs/guides/run-threat-sim).
- Review OAuth and public-door internals in [Public Door & CORS](/docs/developers/concepts/public-door-cors).
- Review UK GDPR custody and erasure flows in [Passenger Accounts](/docs/guides/passenger-accounts).
