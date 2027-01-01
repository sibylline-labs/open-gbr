---
title: Quickstart
description: Boot Open GBR locally with zero API keys, query £0-fee split-tickets, run the 8-vector threat simulator, and verify the full 10-Worker stack in under two minutes.
pillar: Start Here
tier: quickstart
---

Requires [Bun](https://bun.sh) `>= 1.4`, [Node.js](https://nodejs.org) `>= 22.19` (for `cf build` and `workerd` E2E), and [`ast-grep`](https://ast-grep.github.io) (for full `bun run ci`). Building the live train engine container also requires a running Docker daemon. No Cloudflare account or rail API keys are required locally.

**End state:** You have Open GBR's local journey & split-ticket API answering on `http://localhost:8788`, the passenger web app running locally, and the 8-vector adversarial threat simulator passing 8/8 attacks blocked and 8/8 bug mutants caught.

:::steps
#### Step 1: Clone and install dependencies

```bash
git clone https://github.com/sibylline-labs/open-gbr.git
cd open-gbr
bun install --frozen-lockfile
```

#### Step 2: Start the local journey and split-ticket API

`bun run dev` boots `apps/journey` on `http://localhost:8788` backed by the built-in 3-corridor `RSPS5045`/`RSPS5046`/`RSPS5047` seed pack:

```bash
bun run dev
```

In a second terminal, query a Paddington to Cardiff journey:

```bash
curl -s "http://localhost:8788/v1/journeys/search?from=PAD&to=CDF&date=2027-01-12&departAfter=08:00&limit=1"
```

```json title="Example output"
{
  "from": { "crs": "PAD", "name": "London Paddington" },
  "to": { "crs": "CDF", "name": "Cardiff Central" },
  "date": "2027-01-12",
  "journeys": [
    {
      "departure": { "time": "08:18", "dayOffset": 0 },
      "arrival": { "time": "10:12", "dayOffset": 0 },
      "splitTicket": {
        "throughPence": 14950,
        "throughDisplay": "£149.50",
        "splitPence": 12910,
        "splitDisplay": "£129.10",
        "savingsPence": 2040,
        "savingsDisplay": "£20.40",
        "bookingFeePence": 0,
        "bookingFeeDisplay": "£0.00",
        "isSplit": true,
        "splitStations": ["SWI"]
      }
    }
  ]
}
```

#### Step 3: Open the passenger web app and interactive proofs

```bash
bun run --cwd apps/web dev
```

Visit the local URL to test journey search (`/`), live train replay (`/live`), interactive RSPS3001 barcode tampering and Mandate attack proofs (`/proofs`), live Pragma 2.0 topology (`/architecture`), and the itemised DFTO `069/25` cost model (`/cost-of-ownership`).

#### Step 4: Run the 8-vector threat simulator and static architecture gates [agent]

```bash
bun run threat-sim
bun run lint:pragma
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
:::

## Next Steps

- Connect an AI assistant directly to the live `/mcp` server in [Agent & MCP Setup](/docs/agent-setup).
- Register a third-party browser or server app in [Build & OAuth Apps Quickstart](/docs/developers/quickstart).
- Deploy all 10 Workers to your own Cloudflare account in [Self-Host with cf CLI](/docs/guides/self-host-cf-deploy).
