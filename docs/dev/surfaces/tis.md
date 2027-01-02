# Defect classes: tis

What to check on a change to the `tis` surface in `.claude/surfaces.yml`. Each class traces to
[`docs/ARCHITECTURE.md`](../../ARCHITECTURE.md), `packages/rail-twins/` 1,000-seed `HeraDst` suites,
and `packages/threat-sim/`.

## T1: Money route exposed over HTTP or outside declared callers

**Shape:** `open-gbr-tis` exposes ticket issuance, changes, refunds, Delay Repay, or LENNON settlement over
`fetch()` instead of RPC entrypoints (`TisEntrypoint`, `TisDelayRepayEntrypoint`), or widens `allowedCallers`
beyond `open-gbr-gateway` (and `open-gbr-darwin-ingest` for `delayRepay`).

**Why it kills:** bypasses gateway Mandate verification and Pragma `FinancialWorker` isolation.

**Fingerprint:** `apps/tis/src/worker.ts` or `apps/tis/src/index.ts` handling money mutations in
`fetch()`, or `apps/tis/pragma.ts` changing door exposure from `binding` or removing `money: true`.

**Typical severity:** critical.

**Check mode:** deterministic. `bunx pragma lint . --strict` and `tests/e2e/topology.e2e.test.ts`.

## T2: Floating-point currency arithmetic or raw Pence cast

**Shape:** fares, Railcard discounts, split savings, Delay Repay payouts, or LENNON entries use
floating-point GBP literals/math or cast an unchecked `number` to `Pence` (`as Pence`).

**Why it kills:** penny rounding drift breaks double-entry LENNON conservation and allows
under-charging or over-refunding.

**Fingerprint:** `as Pence` casts or float currency literals outside `packages/rail-core/src/money.ts`
(`pence()`, `mintPence`, `addPence`), or non-integer math in `delay-repay.ts` / `lennon.ts`.

**Typical severity:** high.

**Check mode:** deterministic. `rules/no-float-currency-literal.yml`, `rules/no-raw-pence-cast.yml`,
and `packages/rail-twins/test/rars2-twin.test.ts`.

## T3: Double spend, duplicate rail call, or broken conservation

**Shape:** an external rail port (`rars2`, `tod`, `lennonExport`) retries automatically
(`maxRetries > 0`), writes ledger state outside one atomic transaction with its outbox, or violates
double-entry integer-pence conservation or seat quota bounds under concurrent/faulted schedules.

**Why it kills:** double-books seats, double-pays Delay Repay refunds, or corrupts nightly LENNON
settlement totals.

**Fingerprint:** `apps/tis/src/tis-ledger.ts`, `ports.ts`, or `lennon.ts` dropping idempotency keys,
adding retries on non-idempotent rail calls, letting two tickets share a seat hold, UTN or reconcile
key, or failing `HeraDst` conservation invariants.

**Typical severity:** critical.

**Check mode:** deterministic. `packages/rail-twins/test/rars2-twin.test.ts` (1,000 `HeraDst` seeds
+ 19 negative mutants) and `bunx pragma lint . --strict`.

## T4: Gateway attestation or tenant isolation bypassed

**Shape:** `TisEntrypoint` accepts a money call without verifying the gateway HMAC attestation
(`TIS_ATTESTATION_KEY`) or accepts an `orgId` outside the single-tenant boundary / another tenant's
ledger.

**Why it kills:** allows forged internal requests or cross-tenant ledger access to issue tickets or
drain refunds.

**Fingerprint:** `apps/tis/src/index.ts` or `tis-ledger.ts` skipping attestation verification
(`requireAttestation` in `apps/tis/src/attestation.ts`, called by the `change` and `refund` doors) or
bypassing tenant routing on `TisLedger`.

**Typical severity:** critical.

**Check mode:** deterministic. `apps/tis/test/` and `packages/threat-sim`.

## T5: Delay Repay trusts caller delay or mismatched ticket leg

**Shape:** `delayRepay` accepts delay minutes from the caller instead of Darwin, skips verifying
that the claimed route matches the ticket's stored leg, or allows a duplicate payout on the same
UTN.

**Why it kills:** allows fabricated Delay Repay claims or repeated refunds on a single ticket.

**Fingerprint:** `apps/tis/src/tis-ledger.ts` or `apps/gateway/src/booking.ts` trusting request
delay values, skipping stored-leg equality, or missing UTN idempotency checks.

**Typical severity:** critical.

**Check mode:** deterministic. `packages/rail-twins/test/rars2-twin.test.ts` and `packages/threat-sim`.

## T6: Unaccredited eTicket loses `ZZ` issuer or test watermark

**Shape:** `RSPS3001` Type 06 encoding/decoding accepts a live TOC `IssuingSystemID` without explicit
opt-in (`allowNonTestIssuer: true`), or Aztec SVG / RSPS3030 PDF 1.4 / `.pkpass` fulfilment omits
the `TEST / UNACCREDITED ISSUER` watermark.

**Why it kills:** produces counterfeit-looking National Rail barrier barcodes without RSP TIS
accreditation.

**Fingerprint:** `packages/rail-core/src/rsps3001.ts`, `rsps3030.ts`, `aztec.ts`, or
`apps/tis/src/eticket.ts` loosening `ZZ` issuer checks or removing forced watermark rendering.

**Typical severity:** critical.

**Check mode:** deterministic. `packages/rail-core/test/rsps3001.test.ts`,
`apps/tis/test/tis-eticket.test.ts`, and `packages/threat-sim`.

## T7: A dead ticket pays out, verifies, or takes its replacement with it

**Shape:** a `refunded`, `partially_refunded` or `exchanged` ticket takes a payout or still verifies;
Delay Repay plus refunds pass the fare; a change gives up the old ticket before the new one commits;
or `circumstance`, `departed` or `usedOutwardFarePence` reaches TIS from a passenger's request body.

**Why it kills:** pays out more than was paid in, lets a refunded passenger travel, or leaves one with
no ticket.

**Fingerprint:** a payout in `apps/tis/src/` without `requireUnmoved` in its transaction, a ticket status
written outside `TICKETS`, `verifyEticket` or `fulfilEticket` skipping `isTicketVoidRpc`, or a rail call
on the old ticket before the commit in `apps/tis/src/aftercare.ts`.

**Typical severity:** critical.

**Check mode:** deterministic. `apps/tis/test/aftercare.test.ts` and
`packages/rail-twins/src/aftercare-dst.ts`.

## T8: Passenger Assist keeps health data, opens without the ticket, or hides silence

**Shape:** what a passenger needs is copied out of its row (an operation payload, an outbox event, a log
line), outlives a cancel, a refund or a change, or gains a name, email or phone field; an assist call
reaches the ledger by ticket number without a checked barcode; or a request reads `confirmed` on an
answer to an older revision, or stays `submitted` past its deadline.

**Why it kills:** leaks special-category data tied to a journey, lets a stranger read or cancel someone's
help, or leaves a disabled passenger on a platform believing staff are coming.

**Fingerprint:** `apps/tis/src/assist.ts` putting more than `requestId` in the payload of
`enqueueOperation`, a status written outside `ASSISTS`, `settle` without its revision check, a dead-ticket
path without `endAssistFor`, or an assist RPC in `apps/tis/src/index.ts` that skips `ticketInHand`.

**Typical severity:** high.

**Check mode:** deterministic. `apps/tis/test/assist.test.ts` and `apps/gateway/test/assist.test.ts`.

## T9: An order sold twice, lost, or settled by no one

**Shape:** a repeat of an open order reaches the rail as a new sale; an attempt commits a ticket on a
refunded order; an order is left open with no alarm; `resolveOrder` runs without the gateway's
attestation; a ticket is given out for a `reconcileKey` alone; or a `tis_recovery_audit` row is changed or deleted.

**Why it kills:** charges a passenger twice, refunds a ticket they can still travel on, or keeps their
money with nobody told. The key is in LENNON lines, outbox events and the operator's queue, so a ticket it
opens is open to everyone who reads those.

**Fingerprint:** in `apps/tis/src/`, a reconcile key written without `openOrder`, a ticket committed without
`settleOrder` in its transaction, a case status written outside `RECOVERY`, an attempt that runs before
`claimAttempt`, a barcode in `OrderStatus`, `collectOrder` without `pickup_hash` in its `WHERE`, a
repeat answered without `requireSameBuyer`, or a dropped trigger in `RECOVERY_MIGRATION`.

**Typical severity:** critical.

**Check mode:** deterministic. `packages/rail-twins/src/recovery-dst.ts` (1,000 seeds + 6 negative mutants), `apps/tis/test/recovery.test.ts` and
`tests/e2e/recovery.e2e.test.ts`.

## T10: Passenger Assist health data outlives the post-journey retention window

**Shape:** what a passenger needed in `tis_assist_requests` outlives the post-journey retention window
(`ASSIST_RETENTION_DAYS`, 28 days after the journey day ends in Europe/London) on any status, or a
cleared/expired row is re-booked by `readAssist` or `tellAssistDesk`.

**Why it kills:** retains special-category health data indefinitely after travel has finished instead of
clearing flags and free-text notes on schedule.

**Fingerprint:** in `apps/tis/src/assist.ts` or `apps/tis/src/tis-ledger.ts`, `requestAssist` /
`amendAssist` failing to schedule `clearAssist`, `readAssist` / `tellAssistDesk` re-booking a cleared or
expired row, or `TisLedger.jobs` missing `clearAssist`.

**Typical severity:** high.

**Check mode:** deterministic. `apps/tis/test/assist.test.ts`.

## T11: Unattested `issue` or `delayRepay` money call admitted

**Shape:** `TisEntrypoint.issue`, `TisEntrypoint.delayRepay`, or `TisDelayRepayEntrypoint.delayRepay`
accepts a request without a verified `TIS_ATTESTATION_KEY` HMAC attestation, or `open-gbr-gateway` /
`open-gbr-darwin-ingest` dispatches to those doors without signing under `TIS_ATTESTATION_KEY`.

**Why it kills:** extends T4 across all four money doors and both Delay Repay entrypoints; an
unattested or tampered RPC call could issue tickets or trigger Delay Repay payouts without caller
attestation.

**Fingerprint:** `apps/tis/src/index.ts` skipping `requireAttestation` on `issue` or `delayRepay`,
`apps/tis/src/requests.ts` dropping `attestation: Schema.String` from `IssueTicket`,
`PassengerClaim`, or `DarwinClaim`, or `apps/gateway/src/booking.ts` /
`apps/darwin-ingest/src/events.ts` calling `tis.issue` / `tis.delayRepay` without
`attestTicketRequest`.

**Typical severity:** critical.

**Check mode:** deterministic. `apps/tis/test/tis-ledger.test.ts`, `apps/gateway/test/mandate.test.ts`,
and `apps/darwin-ingest/test/worker.test.ts`.

## T12: Unattested `exportNightlyLennon` or persisted attestation token

**Shape:** `TisEntrypoint.exportNightlyLennon` accepts a request without a verified `TIS_ATTESTATION_KEY`
HMAC attestation, or any attested `TisEntrypoint` / `TisDelayRepayEntrypoint` handler forwards the
ephemeral `attestation` property to `TisLedger` RPCs where `openOrder` can persist it into
`tis_recovery_cases.payload_json`.

**Why it kills:** leaves the nightly LENNON settlement rail (`executePaymentRail`) open without caller
attestation, or leaks ephemeral HMAC tokens into SQLite recovery payloads.

**Fingerprint:** `apps/tis/src/index.ts` bypassing `callAttestedLedger` / `requireAttestation` on
`exportNightlyLennon`, `apps/tis/src/requests.ts` omitting `attestation: Schema.String` from
`ExportNightlyLennon`, or any `TisEntrypoint` handler forwarding `request` without stripping
`attestation` before invoking `TisLedger`.

**Typical severity:** high.

**Check mode:** deterministic. `apps/tis/test/tis-ledger.test.ts`.
