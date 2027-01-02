---
title: Cap Agent Rail Spend
description: Enforce cryptographic WebAuthn passkey spend caps and corridor bounds on AI agent ticket purchases and Delay Repay claims with @sibylline-labs/mandate.
pillar: Agents & Verification
tier: guide
---

Prompt instructions ("do not spend more than £65") collapse the moment an AI agent encounters a prompt injection or misreads a fare table. Open GBR moves spend enforcement out of the LLM entirely into `open-gbr-gateway` (`apps/gateway/src/mandate.ts`) using **`@sibylline-labs/mandate`**: a human signs a WebAuthn ES256 passkey proof binding exact routes, ticket UTNs, and integer-pence caps, and the gateway fails closed (`403` / JSON-RPC `-32003`) before touching `open-gbr-tis`.

Try nudging a real Mandate by `+£0.01` against the live Worker on [`/proofs`](/proofs).

## Rail Mandate Scope Registry (`RAIL_MANDATE_REGISTRY`)

| Verb | Required Parameters | Default Bounds | Plain-English Approval Text |
|---|---|---|---|
| `rail:ticket_issue` | `crs_route` (sorted set of `CRS-CRS` pairs), `max_pence` (`0–100,000,000` integer) | `exp_seconds: 900`, `max_depth: 2`, `max_uses: 1` | `"Issue UK rail tickets on {crs_route} up to {max_pence} pence"` |
| `rail:delay_repay` | `ticket_utn` (set of 11-char UTNs), `max_pence` (`0–100,000,000` integer) | `exp_seconds: 900`, `max_depth: 1`, `max_uses: 1` | `"Claim Delay Repay on ticket {ticket_utn} up to {max_pence} pence"` |
| `rail:ticket_refund` | `ticket_utn`, `max_pence` | `exp_seconds: 900`, `max_depth: 1`, `max_uses: 1` | `"Refund ticket {ticket_utn} for up to {max_pence} pence"` |
| `rail:ticket_change` | `ticket_utn`, `crs_route`, `max_pence` | `exp_seconds: 900`, `max_depth: 1`, `max_uses: 1` | `"Change ticket {ticket_utn} on {crs_route} for up to {max_pence} pence"` |

:::steps
#### Step 1: Build the canonical scope URI for a passenger approval

Use `buildRailTicketScope` or `buildDelayRepayScope` from `apps/gateway/src/mandate.ts` (backed by `@sibylline-labs/mandate` `printScope`):

```ts
import { pence } from "@open-gbr/rail-core";
import { buildRailTicketScope, buildDelayRepayScope } from "./apps/gateway/src/mandate.ts";

// Allows a return itinerary between Paddington and Cardiff up to £129.10 (12910p)
const issueScope = buildRailTicketScope({
  crsRoute: ["PAD-CDF", "CDF-PAD"],
  maxPence: pence(12910),
});
// -> "rail:ticket_issue?crs_route=CDF-PAD,PAD-CDF&max_pence=12910"

// Allows claiming Delay Repay on one specific ticket up to £40.00 (4000p)
const repayScope = buildDelayRepayScope({
  utn: "ZZ000000001",
  maxPence: pence(4000),
});
// -> "rail:delay_repay?max_pence=4000&ticket_utn=ZZ000000001"
```

#### Step 2: Present the passkey-signed proof via JSON body or HTTP PoP headers

`open-gbr-gateway` accepts proofs on `POST /v1/tickets/{issue,delay-repay,refund,change}` and on the MCP tools `rail_book_with_mandate`, `rail_claim_delay_repay`, `rail_refund_ticket` and `rail_change_ticket`, in either form:

1. **Offline `mandate-proof@1` bundle** in the `mandate` JSON field (`verifyOfflineProof`), or
2. **HTTP Edge Proof-of-Possession headers** (`x-mandate-proof`, `signature`, `signature-input`, `content-digest`) verified via `verifyHttpRequest`.

#### Step 3: Understand every fail-closed check before `open-gbr-tis` is called

Before calling `TisEntrypoint`, `verifyMandate()` verifies all of the following:
- **WebAuthn ES256 signature & RP/Origin pin:** On hosted deployments, `PASSKEY_RP_ID` and `PASSKEY_ORIGIN` (configured once in `apps/accounts/passkey-site.ts`) are pinned server-side so a proof signed for a different site is refused.
- **Expiry & single-use replay:** Expired proofs or replayed proof IDs fail closed.
- **Monotonic parameter coverage (`narrows()`):**
  - Ticket price `farePence <= max_pence` (even `+1p` returns `403` `not_covered`).
  - Requested `from-to` pair is a member of `crs_route` (swapping `PAD-CDF` to `PAD-EDB` returns `403`).
  - For Delay Repay, a refund or a change, the barcode's 11-char UTN is a member of `ticket_utn`.

#### Step 4: Verify the spend-cap escape defence in CI [agent]

Run threat-sim scenario `S4` (`AI agent spend-cap escape`) to confirm that over-budget (£299 on a £65 cap), wrong-route, and revoked/expired proofs are blocked and that a broken door skipping Mandate checks is caught automatically:

```bash
bun run threat-sim --json
```

```json title="Example output"
{
  "scenario": "S4",
  "name": "AI agent spend-cap escape",
  "attackBlocked": true,
  "mutantCaught": true
}
```
:::

## Next Steps

- Test live Mandate mutations (+1p, wrong route, expired) in your browser on [`/proofs`](/proofs).
- Read all Mandate and gateway refusal codes in [Error Catalog & Codes](/docs/agents/reference/error-catalog).
