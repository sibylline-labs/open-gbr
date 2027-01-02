# Open GBR — The £804,000,000 Question

> **Try It Live → [opengbr.sibylline.group](https://opengbr.sibylline.group)** — live 10-Worker Cloudflare stack (Workers + `WorkerEntrypoint` Service Bindings + SQLite `TisLedger` Durable Object + `rail-events` & `tis-events` Queues + Streamable HTTP `/mcp`), deployed via the GA `cf` CLI.

In December 2026, DfT Operator Limited published tender **`DFTO 069/25`** (UK Find a Tender [`115137-2026`](https://www.find-tender.service.gov.uk/Notice/115137-2026) / [`120045-2026`](https://www.find-tender.service.gov.uk/Notice/120045-2026)) with an estimated maximum value of **£670m ex-VAT (£804m inc-VAT)** over 5–10 years to replace 14 train-operator websites with one website, app, API gateway, and ticketing engine. Requests to participate close **1 February 2027**.

To be fair: part of that ceiling pays for 10 years of card acquiring, 24/7 passenger contact centres, and formal rail accreditation — [`NOTICE.md`](NOTICE.md) breaks it down honestly. Everything else is software, so we are building it here in public under the MIT license.

![Open GBR live results page on opengbr.sibylline.group: London Paddington to Cardiff Central split ticket saving £20.40 via Swindon with £0.00 booking fee](docs/assets/app-preview.png)

---

## What Works Today (Plain English)

* **Cheaper split-tickets with £0 booking fee** — automatically checks official fares and permitted routes (NRCoT Condition 14) and splits journeys like Cardiff ↔ Paddington (£149.50 single / £299.00 return through fare) into cheaper valid legs (for example £129.10 via Swindon, saving £20.40 each way), plus Railcard discounts with the 5p-floor and £12.00 morning minimum rule.
* **Search by city** — ask for London to Birmingham without choosing a station. The results put a fast Euston train beside a cheaper Marylebone one, and each train names its own stations. Works for 15 cities, in English and Welsh.
* **Live UK trains & automatic Delay Repay** — serves real published National Rail departures with live Network Rail delays and cancellations laid over them (Darwin live departures with an `RDM_DARWIN_API_KEY`; marked sample boards only with no timetable bound) and calculates exact integer-pence 15 / 30 / 60 / 120-minute compensation across operator schemes.
* **Live train map** — [`/live`](https://opengbr.sibylline.group/live) shows trains moving along Great Britain's real railway, with the reason for a delay, what is in front, how full each coach is and what the delay would pay back. Follow one train, or share a link to it. Its [Signals tab](https://opengbr.sibylline.group/live?view=signals) draws the track in each signalling area, with the train in every berth, signals at red, routes that are set and lines closed for engineers. The page always says whether it shows live, stale or simulated data. With no live feed connected it runs a marked replay on three main lines.
* **Real FOIA-spec Aztec, PDF, Apple Wallet & Google Wallet eTickets** — encodes and decodes the public `RSPS3001` Type 06 Aztec barcode format across SVG, zero-dependency PDF 1.4, Apple Wallet `.pkpass`, and native Google Wallet passes. Every generated ticket is clearly watermarked **`TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL`** and rejects live operator IDs.
* **AI agent checkout capped by passkey Mandate** — exposes 18 UK rail tools and 3 resources at `/mcp` so an AI assistant can search stations and fares, follow live trains and signals, search splits, check and claim Delay Repay, ask how an unconfirmed order ended, ask for Passenger Assist, and buy, refund or change a ticket strictly inside a user's passkey-signed route and penny spend cap. Over-budget or wrong-route requests fail closed before touching the ticketing core.
* **Passenger Assist on a ticket** — ask for a ramp or other help at the station from [`/tickets`](https://opengbr.sibylline.group/tickets), with or without an account, and follow, change or cancel the request. If no train company answers in time, the page says so and explains the right to turn up and go. The companies are simulated here.
* **Adversarial self-testing (not vibe-coded slop)** — runs 1,000 simulated crash/retry/duplicate-message schedules and 7 deliberate red-team attacks against both the hardened code and broken bug mutants to prove every defence actually catches failures.

---

## How It's Put Together

![Open GBR Architecture](docs/assets/architecture.svg)

The web app has thirteen pages: [search](https://opengbr.sibylline.group/), `/results`, `/checkout`, `/tickets`, `/account`, [`/live`](https://opengbr.sibylline.group/live), `/oauth/consent`, where a passenger lets another app act for them, and `/ceremony`, where they approve what it asks them to buy, and `/support`, where they ask about fares, late trains and Delay Repay, for travellers, and [`/proofs`](https://opengbr.sibylline.group/proofs), [`/architecture`](https://opengbr.sibylline.group/architecture), [`/docs`](https://opengbr.sibylline.group/docs) and [`/developers`](https://opengbr.sibylline.group/developers) for engineers — available in English and Welsh (`EN`/`CY`) across three switchable skins (`Sibylline`, `GBR`, and `GOV.UK` via `?skin=`). It finds trains between any two of Great Britain's 2,632 stations, issues a watermarked test eTicket with a PDF and an Apple Wallet pass, and claims Delay Repay on it. **Help**, at the top of every page, opens the same conversation beside what you are looking at: see [Concierge](docs/ARCHITECTURE.md#concierge-appschat).

There is also an iPhone demo in [`apps/ios`](apps/ios/README.md). It searches stations, journeys and fares through the local API, and its live boards, payment and tickets are simulated.

Open GBR runs as ten small Cloudflare Workers separated by clear trust boundaries — public search never holds settlement keys or ledger state, live train positions are kept in memory and never stored, and only the ticketing core talks to external UK rail ports (`RARS2`, `RSP` signing keys, and `LENNON` clearing, replaced locally by deterministic Rail Twins). **[Pragma 2.0](https://docs.sibylline.group/pragma/)** enforces those boundaries directly in TypeScript (`pragma.ts`) during CI so the code and diagram never drift apart.

Nobody needs an account to buy a ticket. A passenger who wants one makes it at `/account` with a passkey: no password, no email address and no identity vendor. [`apps/accounts`](docs/ARCHITECTURE.md#passenger-accounts-appsaccounts) keeps one private vault for each. Signing in keeps your tickets on every device (one press on *Save my tickets* moves the ones in your browser into the vault, once), and a passkey on your account becomes the default signer at checkout and for Delay Repay.

Other people's apps can sell through this one without being trusted with the sale. An app asks for a ticket or a Delay Repay claim at [`POST /v1/checkout/intents`](docs/API.md#buying-through-another-app-v1checkoutintents). The gateway sets the price, and the passenger sees it on this site and approves it with their own passkey, so an app can neither change a fare nor touch a passkey.

A signed-in passenger can also keep, in their private vault: **saved Railcards** (`YNG`, `TSU`, `2TR`, `NEW`, `SRN`, `FAM`, `DIS`), where the default one fills in search and split-ticket pricing; **saved commutes**, one-tap searches on `/` and `/live`; a **Passenger Assist profile** (wheelchair, ramp, visual or hearing aid, notes), kept only while you consent to it; and a **Delay Repay preference** (15 or 30 minute scheme, auto-claim, how to be paid). `/account` also lists the **connected apps** the passenger agreed to, and revokes any one of them. Under UK GDPR, `/account` downloads everything held as one JSON file (`GET /v1/account/export`) and deletes the account after a recent sign-in (`DELETE /v1/account`), wiping the vault and leaving the anonymised ledger entries in `open-gbr-tis` untouched.

The ten Workers: `open-gbr-web` (passenger UI), `open-gbr-gateway` (HTTP API, Mandate check and `/mcp`), `open-gbr-journey` (fares and split-ticketing), `open-gbr-tis` (ticketing and settlement ledger), `open-gbr-darwin-ingest` (live boards and the Delay Repay queue), `open-gbr-live-ingest` (the live train engine), `open-gbr-accounts` (sign-in and one vault per passenger), `open-gbr-clients` (other people's apps, which may call the API, and what they ask a passenger to buy), `open-gbr-campaign` (the open letter and its signatures) and `open-gbr-chat` (the AI concierge, which reads rail data and can only offer a purchase for the passenger to sign). Built with [Hera](https://docs.sibylline.group/hera/) and checked by [Pragma 2.0](https://docs.sibylline.group/pragma/) and [Mandate](https://docs.sibylline.group/mandate/).

For engineers: see **[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)** (workspace layout, `pragma.ts` inspection, and raw Mermaid topology) and **[`docs/API.md`](docs/API.md)** (HTTP routes, `/mcp` tool schemas, `curl` examples, `RSPS3001`/`RSPS3030` codec specs, and live National Rail setup).

---

## Not Vibe-Coded Slop (`bun run threat-sim`)

Every scenario runs in CI and in the passenger web app, proving **8/8 attacks blocked · 8/8 bug mutants caught** across 1,000 simulated crash/retry schedules per concurrent suite:

| Attack Simulated | What Could Go Wrong | Result | Bug Mutant Caught |
|---|---|---|---|
| **Forged or escalated barcode** | Passenger alters station codes, upgrades Standard → First class, impersonates a live operator ID, or strips the `TEST` watermark | **Blocked** | Verifier that skips signature & issuer checks |
| **Prompt injection at the AI concierge** | Injected text reaches a booking tool, raises an offer's cap, reads another passenger, outspends the limit or invents a ruling | **Blocked** | Five mutants, one for each seam |
| **Seat oversell race (`RARS2`)** | Concurrent checkouts, timeouts, and retries sell the last Advance seat twice across 1,000 schedules | **Blocked** | Check-then-write race mutant (shrunk to 1 step) |
| **Double Delay Repay drain** | Duplicate or reordered Darwin delay bursts pay the same passenger twice, or a refund on top pays back more than the fare, across 1,000 schedules | **Blocked** | Non-idempotent refund mutant (shrunk to 2 steps) |
| **AI agent spend-cap escape** | Prompt-injected agent tries to spend £299 on a £65 passkey Mandate, swap routes, or replay a revoked/expired proof | **Blocked** | Ticketing door that skips Mandate verification |
| **Penny-rounding salami drift** | Floating-point `£` math silently leaks fractional pennies across 1,000 ticket settlements | **Blocked** | Float GBP mutant (leaked £13.75 / 1,375p, caught by lint + ledger) |
| **Boundary & secret leak** | Raw card data, Darwin API keys, or vendor calls creep into the public gateway or frontend | **Blocked** | Toothless boundary-policy shim mutant |
| **Scorecard tampering** | CI quietly passes even when a simulated attack succeeds or a bug mutant survives | **Blocked** | Permissive gate mutant that ignores failures |

---

## What It Takes to Open Euston's Barriers

Open GBR's software is complete enough to run on your laptop right now. Moving from test tickets to live station barriers is a commercial and regulatory step, not a £804m software project — read **[`NOTICE.md`](NOTICE.md)** for the full breakdown:

| Milestone | Path | Typical Time & Cost |
|---|---|---|
| **Live UK train data** | Free OGL v3.0 consumer key from [Rail Data Marketplace](https://raildata.org.uk/) | **2 minutes · £0** |
| **Barrier-opening tickets via partner** | Connect to an already-accredited TIS API partner | **Weeks · £0 accreditation** |
| **Full direct RDG + RSP accreditation** | Independent TIS accreditation, live `RARS2` / `RSP` / `LENNON` access | **~£75k–£85k** (0.01% of £804m) · earns **4.5%** statutory rail commission |

---

## Run It Locally (30 Seconds)

Requires [Bun](https://bun.sh) (`>= 1.4`), [Node.js](https://nodejs.org) (`>= 22.19`, for `cf build` and `workerd` E2E), and [`ast-grep`](https://ast-grep.github.io) (for `bun run ci`). Building the live train engine also needs a running [Docker](https://docs.docker.com/get-started/get-docker/) daemon. No Cloudflare account or API keys needed. The iPhone demo needs a Mac with Xcode; see [`apps/ios`](apps/ios/README.md).

```bash
bun install --frozen-lockfile
bun run --cwd apps/web dev    # open the passenger app & proof labs (sample corridors, no ticketing)
bun run build:workers         # build all 10 Workers via cf build (needs Docker)
bun run test:e2e              # boot all 10 Workers + SQLite DOs + Queue in real workerd (needs Docker), check every page's link-preview tags, and sign a passenger up, in and out
bun run threat-sim            # 8/8 attacks blocked · 8/8 bug mutants caught
bun run ci                    # full gate: scrub, types, lint, pragma, cf build, tests, workerd E2E & threat-sim
```

Want to deploy all 10 Workers to your own Cloudflare account with the GA `cf` CLI? Authenticate with `bunx cf auth login` and pass your account ID at runtime (never commit account IDs or secrets):

```bash
CLOUDFLARE_ACCOUNT_ID=<your-32-hex-account-id> bun run deploy
```

To serve it from your own domain, change `domains` in `apps/web/cloudflare.config.ts` and `apps/gateway/cloudflare.config.ts` and the two passkey settings in `apps/accounts/passkey-site.ts` together. The accounts Worker makes passkeys for that site and the gateway holds every Mandate to it. The deploy stops if they disagree.

Want live UK departures across every station? Follow the **2-minute `RDM_DARWIN_API_KEY` guide** in **[`docs/API.md`](docs/API.md#plug-in-live-national-rail-data-in-2-minutes-rdm_darwin_api_key)**.

---

## Bring Your Own Frontend / Skin

Built a UK rail UI, map, or redesign? There are three ways to plug it in:

* **Wire into our live backend via PR (fastest today)** — open a PR to [`sibylline-labs/open-gbr`](https://github.com/sibylline-labs/open-gbr) with your frontend or skin, or open an [issue](https://github.com/sibylline-labs/open-gbr/issues) with your repo, contact details, and origin. We will review it and wire it straight into the live backend: 2,632 GB stations, `RSPS5045` fares, £0-fee Condition 14 split-tickets, live Network Rail trains and signalling, Delay Repay, `RSPS3001` Aztec / Apple Wallet / Google Wallet test eTickets, and `/mcp`.
* **Point your local prototype right now** — run `bun install --frozen-lockfile && bun run dev` to boot the local journey, fares, and split-ticket API on `http://localhost:8788/v1/*` with zero API keys (see **[`docs/API.md`](docs/API.md#try-the-local-journey--split-ticket-api-bun-run-dev)** for endpoints and `curl` examples).
* **Register your app** — sign in at [`/developers`](https://opengbr.sibylline.group/developers), name your app and its exact origins or public keys, and confirm a contact address. We intentionally do not expose wildcard CORS (`*`) or anonymous public APIs. Your app then gets access tokens by OAuth 2.1, with no shared secret. Give your coding agent [`/developers/setup.md`](https://opengbr.sibylline.group/developers/setup.md), [`/llms.txt`](https://api.opengbr.sibylline.group/llms.txt) and [`/openapi.json`](https://api.opengbr.sibylline.group/openapi.json), and it can do the rest. One app gets 60 requests a minute and 10,000 reads a day. If yours outgrows that, [run your own copy](#run-it-locally-30-seconds). See [Sign-In for Other Apps](docs/API.md#sign-in-for-other-apps-oauth).

---

## Built With & Contribute

* **[Hera](https://docs.sibylline.group/hera/)** ([GitHub](https://github.com/sibylline-labs/hera)) — Effect v4 LTS runtime for Cloudflare Workers, SQLite Durable Objects & deterministic simulation
* **[Pragma 2.0](https://docs.sibylline.group/pragma/)** ([GitHub](https://github.com/sibylline-labs/pragma)) — typed `pragma.ts` architecture and financial boundary gates
* **[Mandate](https://docs.sibylline.group/mandate/)** ([GitHub](https://github.com/sibylline-labs/mandate/)) — passkey-signed cryptographic spend authority for AI agents and checkouts

Start with **[`NOTICE.md`](NOTICE.md)** for the honest scope of `DFTO 069/25` and the Six Real Walls, then **[`CONTRIBUTING.md`](CONTRIBUTING.md)** for good first issues (adding UK corridors, TOC Delay Repay mappings, Welsh translations, or FOIA barcode vectors). Browse or open an issue at **[github.com/sibylline-labs/open-gbr/issues](https://github.com/sibylline-labs/open-gbr/issues)**.

## Commercial Support & Enterprise

Open GBR — along with Hera, Pragma 2.0, and Mandate — is free to use under MIT. For commercial support, LTS & CVE SLAs, IP indemnity, NCSC/DfT supply-chain assurance, or accredited production integration, contact Sibylline Labs at **[sibylline.group/contact](https://sibylline.group/contact)**.

## License

MIT — see [`LICENSE`](LICENSE).
