# Defect classes: accounts

What to check on a change to the `accounts` surface in `.claude/surfaces.yml`. Each class traces to
[`docs/ARCHITECTURE.md`](../../ARCHITECTURE.md#passenger-accounts-appsaccounts) and the passenger
vault suite in `apps/accounts/test/` and `tests/e2e/accounts.e2e.test.ts`.

## A1: Durable Object addressed outside EU jurisdiction

**Shape:** `CeremonyDO`, `IdentityDO`, or `PassengerVaultDO` is obtained without `euNamespace`
(`.jurisdiction("eu")`).

**Why it kills:** UK/EU passenger personal data and health-related Passenger Assist profiles leave
the declared EU storage boundary.

**Fingerprint:** direct `env.CEREMONY.idFromName` / `getByName` calls bypassing
`apps/accounts/src/namer.ts`, or `apps/accounts/pragma.ts` changing `jurisdiction: "eu"`.

**Typical severity:** high.

**Check mode:** deterministic. `bunx pragma lint . --strict` and `apps/accounts/test/`.

## A2: Plaintext session bearer or OTP stored, logged, or re-emitted

**Shape:** a raw `gbr_` bearer token, 6-digit email code, or `OTP_PEPPER` is persisted in SQLite,
returned outside initial sign-in, or written into a log line or error detail.

**Why it kills:** any storage read, account export, or log drain compromises active passenger
sessions or allows code replay.

**Fingerprint:** `vault-do.ts`, `identity-do.ts`, `sign-in.ts`, or `log.ts` storing or emitting raw
credentials instead of SHA-256 hashes, or `exportAccount` including session hashes or passkey
private material.

**Typical severity:** critical.

**Check mode:** hybrid. `apps/accounts/test/` and `tests/e2e/accounts.e2e.test.ts` cover export and
storage assertions; new tables and log sites require review.

## A3: Challenge or email code reused, or account existence leaked

**Shape:** a WebAuthn ceremony challenge or 6-digit email OTP is checked without marking it spent
before opening the session, or `startEmail` responds differently for known vs unknown addresses.

**Why it kills:** concurrent submissions mint multiple sessions from one proof, and attackers can
enumerate registered passenger email addresses.

**Fingerprint:** `ceremony-do.ts`, `identity-do.ts`, or `sign-in.ts` separating read and mark-used
across async boundaries, or returning distinct status/detail for unregistered emails.

**Typical severity:** high.

**Check mode:** deterministic. `apps/accounts/test/` and `tests/e2e/accounts.e2e.test.ts`.

## A4: Dev OTP or unconfigured email/pepper fails open

**Shape:** `ACCOUNTS_ALLOW_DEV_OTP` returns `devCode` when `PASSKEY_ORIGIN` is a non-loopback host,
or email sign-in proceeds when `EMAIL_FROM` is unset or `OTP_PEPPER` is shorter than 32 characters.

**Why it kills:** any caller can obtain valid login codes directly from the HTTP response in a
hosted deployment, or brute-force unpeppered 6-digit hashes.

**Fingerprint:** `apps/accounts/src/secrets.ts`, `env.ts`, or `mail.ts` relaxing loopback-origin
checks or pepper length validation.

**Typical severity:** critical.

**Check mode:** deterministic. `apps/accounts/test/` and `scripts/deploy.ts` preflight checks.

## A5: Health-data consent bypassed or consent ledger mutated

**Shape:** `saveAssistProfile` writes without an active `assist_profile` consent event, consent
withdrawal leaves the assist profile behind, or `consent_events` allows `UPDATE`/`DELETE`/`REPLACE`.

**Why it kills:** violates UK GDPR special-category health data controls and destroys the
append-only consent audit trail.

**Fingerprint:** `vault-do.ts`, `vault-profile.ts`, or `vault-schema.ts` dropping the SQLite
append-only triggers or splitting consent withdrawal from assist-profile deletion.

**Typical severity:** high.

**Check mode:** deterministic. `apps/accounts/test/` and `tests/e2e/accounts.e2e.test.ts`.

## A6: Incomplete account erasure or missing reauth window

**Shape:** `deleteAccount` proceeds without a sign-in within the last 15 minutes, leaves sessions
or identity pointers active, or stops retrying vault deletion after a transient failure.

**Why it kills:** a stolen stale session can erase an account, or erased passenger data and
identity bindings persist indefinitely.

**Fingerprint:** `vault-do.ts`, `lifecycle.ts`, or `rpc.ts` relaxing the 15-minute reauth check,
skipping identity/app release, or clearing the purge alarm before `deleteAll` succeeds.

**Typical severity:** high.

**Check mode:** hybrid. `tests/e2e/accounts.e2e.test.ts` checks reauth and erasure; alarm retry
paths require review.

## A7: A stranger can block a passenger's email sign-in

**Shape:** `IdentityDO` counts, replaces or locks codes by address alone, or lets a caller name its own
network.

**Why it kills:** anyone who knows an address can keep its owner out by asking for codes or guessing
wrong, at no cost.

**Fingerprint:** `identity-do.ts` reading `email_codes` with neither the attempt nor the network, one
network's cap as high as the address's, or `network` in a public body of `contract.ts`.

**Typical severity:** high.

**Check mode:** deterministic. `apps/accounts/test/` and `tests/e2e/accounts.e2e.test.ts`.

## A8: Removed passkey still works, or the last way in removed

**Shape:** `removePasskey` runs without a sign-in within the last 15 minutes, leaves another session
open, deletes the account's only way to sign in, drops the `IdentityDO` release it owes, or lets the
passkey be added again while a release is still on its way.

**Why it kills:** a lost device keeps its access, a passenger is locked out of their own vault, or a
credential id is held for good by an account that no longer has it.

**Fingerprint:** `vault-do.ts` counting the ways in outside the deleting transaction, scheduling the
`release` job outside it, erasing without reading the owed releases, or `sign-in.ts` adding a passkey
without the second claim, calling `#release` for a removed passkey outside `#releaseOwed`, or undoing a
lost enrolment with `removePasskey`.

**Typical severity:** high.

**Check mode:** deterministic. `apps/accounts/test/` and `tests/e2e/accounts.e2e.test.ts`.

## A9: Codes kept for a known browser are lost, over-granted or noticed

**Shape:** a browser that signed in by email is refused while strangers hold the address at its cap, a
token works for another address or account or past its end, or anybody without one is answered
differently because of the codes kept for it.

**Why it kills:** strangers lock a passenger out of email sign-in, a mailbox gets more than 25 codes an
hour, or a neighbour on the passenger's network learns that the address has an account (A3).

**Fingerprint:** `identity-do.ts` counting a `reserved` code in either cap or finding one without its
attempt, `#isKnown` leaving the address, the account or the end out of what is signed, the token signed
with the key that hashes codes, or a call that sends `known` without `offerKnown`, which an older release
refuses.

**Typical severity:** high.

**Check mode:** deterministic. `apps/accounts/test/` and `tests/e2e/accounts.e2e.test.ts`.
