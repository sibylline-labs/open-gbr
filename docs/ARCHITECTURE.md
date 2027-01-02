# Open GBR Architecture & Pragma 2.0 Topology

Every bounded context in Open GBR is a Cloudflare Worker configured with `cloudflare.config.ts` via the **`cf` CLI**, built on **Effect v4 LTS + [`@sibylline-labs/hera`](https://docs.sibylline.group/hera/)**, and checked statically by **[`@sibylline-labs/pragma`](https://docs.sibylline.group/pragma/) (`pragma.ts`)** — typed boundary declarations, zero hand-drawn diagrams that rot.

For the high-level overview, see [`README.md`](../README.md) and [`assets/architecture.svg`](assets/architecture.svg).

---

## Workspace Tree

```text
open-gbr/
├── pragma.ts                   # Estate root: domain objects, ArchPropertyPack & FinancePropertyPack
├── apps/
│   ├── gateway/                # EdgeGateway — the web Worker's API & /mcp, Mandate verifier, and a closed door for other apps
│   ├── journey/                # DomainWorker — RSPS5045/5046/5047 fares, Routeing Guide & split-ticketing
│   ├── tis/                    # FinancialWorker — TisLedger DO, Pence, RARS2/RCS/ToD/RSP & LENNON
│   ├── accounts/               # DomainWorker — passkey & email sign-in, one SQLite vault per passenger, erasure
│   ├── clients/                # DomainWorker — which other apps may call the API, and from which origins
│   ├── campaign/               # DomainWorker — the open letter, its signatures and letters to MPs
│   ├── chat/                   # DomainWorker — AI concierge: read-only rail tools, hard spend limits, offers to sign
│   ├── darwin-ingest/          # IngestWorker — live National Rail Darwin LDBWS -> rail-events Delay Repay queue
│   ├── live-ingest/            # IngestWorker — one container holding the live GB picture in memory, streamed once a second
│   ├── ios/                    # SwiftUI iPhone demo — not a Worker, not built in CI
│   └── web/                    # Bff — TanStack Start passenger UI, Aztec inspector, DST lab & live Pragma graph
└── packages/
    ├── rail-core/              # Pure zero-I/O UK rail domain, split-ticket solver, RSPS3001/RSPS3030 codecs
    ├── live-rail/              # Pure zero-I/O TD/TRUST/Darwin Push Port codecs, live GB rail state & berth diagrams
    ├── rail-tools/             # The nine read-only rail tools shared by /mcp and the concierge
    ├── rail-twins/             # Browser-safe fault-injected RARS2, RCS, ToD, RSP signer, LENNON & Passenger Assist twins + DST
    └── threat-sim/             # Zero-Node 8-vector adversarial threat simulator (runs in Bun CI & apps/web)
```

---

## Pragma 2.0 `pragma.ts` Layout

Architecture and boundary policies are declared directly in TypeScript using `@sibylline-labs/pragma`, `@sibylline-labs/pragma/arch`, and `@sibylline-labs/pragma/finance`:

| File | Role |
|---|---|
| `pragma.ts` | Estate root (`defineEstate`), shared domain objects, `ArchPropertyPack`, and `FinancePropertyPack` |
| `apps/gateway/pragma.ts` | `EdgeGateway` archetype: two doors, `internal` (every route & `/mcp`, for the web Worker's binding only) and `api` (for other people's apps, see [The Public Door](#the-public-door-appsgateway)), `SESSION_SIGNING_KEY`, `TIS_ATTESTATION_KEY` (the value `tis` holds), `OPERATOR_ADMIN_TOKEN`, the optional Google Wallet signing pair (`GOOGLE_WALLET_ISSUER_ID`, `GOOGLE_WALLET_SERVICE_ACCOUNT_KEY`), bindings to `journey`, `darwin-ingest`, `tis`, `live-ingest`, `accounts`, `clients`, `campaign` and `chat` (no ledger state, no direct vendor calls) |
| `apps/journey/pragma.ts` | `DomainWorker` archetype: fares, Routeing Guide, and NRCoT Condition 14 split-ticketing |
| `apps/tis/pragma.ts` | `FinancialWorker` archetype: `TisLedger` SQLite Durable Object, `TIS_ATTESTATION_KEY`, money doors (`issue`, `delayRepay`, `change`, `refund`), the operator's `recovery` door, and external rail ports (`rars2`, `rcs`, `tod`, `rspSigning`, `lennonExport`, `passengerAssist`) |
| `apps/accounts/pragma.ts` | `DomainWorker` archetype: `CeremonyDO`, `IdentityDO` and `PassengerVaultDO`, `OTP_PEPPER`, one binding-only door (`passenger`) and the email client. No money door and no HTTP surface |
| `apps/clients/pragma.ts` | `DomainWorker` archetype: `ClientRegistryDO`, `OAuthGrantsDO` and `CheckoutIntentDO` in the EU, `OTP_PEPPER`, `OAUTH_JWT_SIGNING_KEY`, the optional GitHub pair (`GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`), one binding-only door (`registry`), and the clients for email, GitHub and the key sets of apps' platforms. See [Developer Apps](#developer-apps-appsclients) |
| `apps/chat/pragma.ts` | `DomainWorker` archetype: `ChatBudgetDO` in the EU, `CHAT_LLM_API_KEY`, one binding-only door (`concierge`), and clients for `journey`, `darwin-ingest`, `live-ingest` and the model. No client reaches `tis`. See [Concierge](#concierge-appschat) |
| `apps/darwin-ingest/pragma.ts` | `IngestWorker` archetype: board RPC door over Darwin `LDBWS` (`RDM_DARWIN_API_KEY`), else the published timetable in R2 with the `live-ingest` snapshot laid over it, plus the cron poller and `rail-events` queue producer/consumer signing Delay Repay events under `TIS_ATTESTATION_KEY` |
| `apps/live-ingest/pragma.ts` | `IngestWorker` archetype: the one live engine container, its Rail Data Marketplace and Network Rail credentials, and the live door. It declares no queue and no storage, and the `no-persistence-in-live-ingest` ast-grep rule keeps it that way |
| `apps/web/pragma.ts` | `Bff` archetype: TanStack Start passenger UI communicating with `open-gbr-gateway` over service binding |

The nine Workers behind `web` are built from these files with [`Hera.createWorker(service, handlers, { clients })`](https://docs.sibylline.group/hera/workers-routes-and-rpc/). Each declared door has one handler, and each declared client has one factory, which a handler reads as `ctx.clients.<key>`; a missing or undeclared one does not compile. `pragma lint` then checks each RPC factory's binding against the Worker's `cloudflare.config.ts`, so a factory wired to the wrong service fails CI.

These Workers serve one deployment and have no organisation to verify, so those with a binding-only door state `singleTenant: { because }`. `open-gbr-tis` refuses a call that names any other organisation. `apps/web` is served by TanStack Start and keeps that framework's own handler.

Verify the full estate statically at any time:

```bash
bunx pragma lint . --strict
```

---

## Live Pragma 2.0 Inspection (`bunx pragma inspect`)

Inspect any service (`open-gbr-tis`, `open-gbr-gateway`, `open-gbr-journey`, `open-gbr-accounts`, `open-gbr-clients`, `open-gbr-darwin-ingest`, `open-gbr-live-ingest`, `open-gbr-web`) in `<= 10` lines:

```text
$ bunx pragma inspect open-gbr-tis
service open-gbr-tis (apps/tis/pragma.ts:37)
archetype FinancialWorker · tenant OrgTenant
owns objects=[RailTicket, TisSettlement, TisRefund, TisExchange +1] dos=[TisLedger:us]
keys [TIS_ATTESTATION_KEY:signing] · vendors [none]
doors issue(binding callers=open-gbr-gateway money), delayRepay(binding callers=open-gbr-gateway, open-gbr-darwin-ingest money), change(binding callers=open-gbr-gateway money), refund(binding callers=open-gbr-gateway money), recovery(binding callers=open-gbr-gateway)
clients rars2->srn:res:rdg/service/rars2[https], rcs->srn:res:rdg/service/rcs[https], tod->srn:res:rdg/service/tod[https], rspSigning->srn:res:rsp/service/signing[https], passengerAssist->srn:res:rdg/service/passenger-assist[https], lennonExport->srn:res:rsp/service/lennon[https]
```

---

## Machine-Generated SRN Graph (`bun run graph`)

Generated directly from `pragma.ts` via `bunx pragma graph . --format mermaid` — never hand-drawn:

```mermaid
flowchart LR
  classDef door fill:#3f2a12,stroke:#fb923c,color:#ffedd5
  classDef svc fill:#1e3a5f,stroke:#60a5fa,color:#f8fafc
  classDef res fill:#1f3d2b,stroke:#4ade80,color:#f8fafc
  classDef secret fill:#423117,stroke:#fbbf24,color:#fef3c7
  classDef config fill:#27272a,stroke:#a1a1aa,color:#f4f4f5
  classDef other fill:#3b2754,stroke:#c084fc,color:#f8fafc
  subgraph doors["door"]
    srn_door_open_gbr_accounts_passenger[/"open-gbr-accounts/passenger (binding · open)"/]:::door
    srn_door_open_gbr_campaign_campaign[/"open-gbr-campaign/campaign (binding · open)"/]:::door
    srn_door_open_gbr_chat_concierge[/"open-gbr-chat/concierge (binding · open)"/]:::door
    srn_door_open_gbr_clients_registry[/"open-gbr-clients/registry (binding · open)"/]:::door
    srn_door_open_gbr_darwin_ingest_board[/"open-gbr-darwin-ingest/board (binding · open)"/]:::door
    srn_door_open_gbr_darwin_ingest_delays[/"open-gbr-darwin-ingest/delays (queue)"/]:::door
    srn_door_open_gbr_darwin_ingest_poll[/"open-gbr-darwin-ingest/poll (cron)"/]:::door
    srn_door_open_gbr_gateway_api[/"open-gbr-gateway/api (public · open)"/]:::door
    srn_door_open_gbr_gateway_internal[/"open-gbr-gateway/internal (binding · open)"/]:::door
    srn_door_open_gbr_journey_search[/"open-gbr-journey/search (binding · open)"/]:::door
    srn_door_open_gbr_live_ingest_live[/"open-gbr-live-ingest/live (binding · open)"/]:::door
    srn_door_open_gbr_tis_change[/"open-gbr-tis/change (binding)"/]:::door
    srn_door_open_gbr_tis_delay_repay[/"open-gbr-tis/delay-repay (binding)"/]:::door
    srn_door_open_gbr_tis_issue[/"open-gbr-tis/issue (binding)"/]:::door
    srn_door_open_gbr_tis_recovery[/"open-gbr-tis/recovery (binding)"/]:::door
    srn_door_open_gbr_tis_refund[/"open-gbr-tis/refund (binding)"/]:::door
    srn_door_open_gbr_web_app[/"open-gbr-web/app (public · open)"/]:::door
  end
  subgraph svcs["svc"]
    srn_svc_live_rail["live-rail"]:::svc
    srn_svc_open_gbr_accounts["open-gbr-accounts"]:::svc
    srn_svc_open_gbr_campaign["open-gbr-campaign"]:::svc
    srn_svc_open_gbr_chat["open-gbr-chat"]:::svc
    srn_svc_open_gbr_clients["open-gbr-clients"]:::svc
    srn_svc_open_gbr_darwin_ingest["open-gbr-darwin-ingest"]:::svc
    srn_svc_open_gbr_gateway["open-gbr-gateway"]:::svc
    srn_svc_open_gbr_journey["open-gbr-journey"]:::svc
    srn_svc_open_gbr_live_ingest["open-gbr-live-ingest"]:::svc
    srn_svc_open_gbr_tis["open-gbr-tis"]:::svc
    srn_svc_open_gbr_web["open-gbr-web"]:::svc
    srn_svc_rail_core["rail-core"]:::svc
    srn_svc_rail_tools["rail-tools"]:::svc
    srn_svc_rail_twins["rail-twins"]:::svc
    srn_svc_root["root"]:::svc
    srn_svc_threat_sim["threat-sim"]:::svc
  end
  subgraph ress["res"]
    srn_res_cloudflare_ai_gateway[("cloudflare/ai-gateway")]:::res
    srn_res_cloudflare_cron_darwin_poll[("cloudflare/cron/darwin-poll")]:::res
    srn_res_cloudflare_email[("cloudflare/email")]:::res
    srn_res_cloudflare_queue_rail_events[("cloudflare/queue/rail-events")]:::res
    srn_res_github_oauth[("github/oauth")]:::res
    srn_res_national_rail_service_darwin[("national-rail/service/darwin")]:::res
    srn_res_network_rail_service_reference_files[("network-rail/service/reference-files")]:::res
    srn_res_network_rail_service_stomp[("network-rail/service/stomp")]:::res
    srn_res_rail_data_marketplace_service_kafka[("rail-data-marketplace/service/kafka")]:::res
    srn_res_rdg_service_passenger_assist[("rdg/service/passenger-assist")]:::res
    srn_res_rdg_service_rars2[("rdg/service/rars2")]:::res
    srn_res_rdg_service_rcs[("rdg/service/rcs")]:::res
    srn_res_rdg_service_tod[("rdg/service/tod")]:::res
    srn_res_rsp_service_lennon[("rsp/service/lennon")]:::res
    srn_res_rsp_service_signing[("rsp/service/signing")]:::res
    srn_res_uk_parliament_members_api[("uk-parliament/members-api")]:::res
    srn_res_workload_oidc_jwks[("workload-oidc/jwks")]:::res
  end
  srn_res_cloudflare_cron_darwin_poll -->|"cron: event#raw -> void"| srn_door_open_gbr_darwin_ingest_poll
  srn_res_cloudflare_queue_rail_events ==>|"queue:pull: event#recorded -> void · trust:secret:open-gbr-darwin-ingest/RDM_DARWIN_API_KEY"| srn_door_open_gbr_darwin_ingest_delays
  srn_svc_open_gbr_accounts -->|"https: ∅ -> void · trust:secret:open-gbr-clients/OAUTH_JWT_SIGNING_KEY"| srn_res_cloudflare_email
  srn_svc_open_gbr_campaign -->|"https: ∅ -> void"| srn_res_cloudflare_email
  srn_svc_open_gbr_campaign -->|"https: ∅ -> void"| srn_res_uk_parliament_members_api
  srn_svc_open_gbr_chat -->|"binding: board-query#raw -> void"| srn_door_open_gbr_darwin_ingest_board
  srn_svc_open_gbr_chat -->|"binding: query#raw -> void"| srn_door_open_gbr_journey_search
  srn_svc_open_gbr_chat -->|"binding: scope-query#raw -> void"| srn_door_open_gbr_live_ingest_live
  srn_svc_open_gbr_chat -->|"https: ∅ -> void"| srn_res_cloudflare_ai_gateway
  srn_svc_open_gbr_clients -->|"https: ∅ -> void · trust:secret:open-gbr-gateway/OPERATOR_ADMIN_TOKEN"| srn_res_cloudflare_email
  srn_svc_open_gbr_clients -->|"https: ∅ -> void · trust:secret:open-gbr-gateway/OPERATOR_ADMIN_TOKEN"| srn_res_github_oauth
  srn_svc_open_gbr_clients -->|"https: ∅ -> void · trust:secret:open-gbr-gateway/OPERATOR_ADMIN_TOKEN"| srn_res_workload_oidc_jwks
  srn_svc_open_gbr_darwin_ingest -->|"binding: scope-query#raw -> void"| srn_door_open_gbr_live_ingest_live
  srn_svc_open_gbr_darwin_ingest -->|"binding: event#recorded -> void · trust:secret:open-gbr-darwin-ingest/RDM_DARWIN_API_KEY"| srn_door_open_gbr_tis_delay_repay
  srn_svc_open_gbr_darwin_ingest ==>|"queue:push: event#recorded -> void · trust:secret:open-gbr-darwin-ingest/RDM_DARWIN_API_KEY"| srn_res_cloudflare_queue_rail_events
  srn_svc_open_gbr_darwin_ingest -->|"https: ∅ -> void"| srn_res_national_rail_service_darwin
  srn_svc_open_gbr_gateway -->|"binding: session#presented, access-token#verified -> void · trust:secret:open-gbr-clients/OAUTH_JWT_SIGNING_KEY"| srn_door_open_gbr_accounts_passenger
  srn_svc_open_gbr_gateway -->|"binding: mp-query#raw, signature#presented -> void"| srn_door_open_gbr_campaign_campaign
  srn_svc_open_gbr_gateway -->|"binding: turn#raw -> void"| srn_door_open_gbr_chat_concierge
  srn_svc_open_gbr_gateway -->|"binding: app#presented, checkout-intent#presented, operator#verified -> void · trust:secret:open-gbr-gateway/OPERATOR_ADMIN_TOKEN"| srn_door_open_gbr_clients_registry
  srn_svc_open_gbr_gateway -->|"binding: board-query#raw -> void"| srn_door_open_gbr_darwin_ingest_board
  srn_svc_open_gbr_gateway -->|"binding: query#raw -> void"| srn_door_open_gbr_journey_search
  srn_svc_open_gbr_gateway -->|"binding: scope-query#raw -> void"| srn_door_open_gbr_live_ingest_live
  srn_svc_open_gbr_gateway -->|"binding: mandate#verified -> void · trust:secret:open-gbr-gateway/SESSION_SIGNING_KEY"| srn_door_open_gbr_tis_issue
  srn_svc_open_gbr_gateway -->|"binding: operator#verified -> void · trust:secret:open-gbr-gateway/OPERATOR_ADMIN_TOKEN"| srn_door_open_gbr_tis_recovery
  srn_svc_open_gbr_live_ingest -->|"https: ∅ -> void"| srn_res_network_rail_service_reference_files
  srn_svc_open_gbr_live_ingest -->|"https: ∅ -> void"| srn_res_network_rail_service_stomp
  srn_svc_open_gbr_live_ingest -->|"https: ∅ -> void"| srn_res_rail_data_marketplace_service_kafka
  srn_svc_open_gbr_tis -->|"https: ticket#issued -> void · trust:allOf(secret:open-gbr-gateway/SESSION_SIGNING_KEY & secret:open-gbr-tis/TIS_ATTESTATION_KEY)"| srn_res_rdg_service_passenger_assist
  srn_svc_open_gbr_tis -->|"https: settlement#reserved -> void · trust:allOf(secret:open-gbr-gateway/SESSION_SIGNING_KEY & secret:open-gbr-tis/TIS_ATTESTATION_KEY)"| srn_res_rdg_service_rars2
  srn_svc_open_gbr_tis -->|"https: mandate#verified, ticket#quoted -> void · trust:secret:open-gbr-gateway/SESSION_SIGNING_KEY"| srn_res_rdg_service_rcs
  srn_svc_open_gbr_tis -->|"https: ticket#issued -> void · trust:allOf(secret:open-gbr-gateway/SESSION_SIGNING_KEY & secret:open-gbr-tis/TIS_ATTESTATION_KEY)"| srn_res_rdg_service_tod
  srn_svc_open_gbr_tis -->|"https: settlement#reserved, ticket#issued -> void · trust:allOf(secret:open-gbr-gateway/SESSION_SIGNING_KEY & secret:open-gbr-tis/TIS_ATTESTATION_KEY)"| srn_res_rsp_service_lennon
  srn_svc_open_gbr_tis -->|"https: ticket#issued -> void · trust:allOf(secret:open-gbr-gateway/SESSION_SIGNING_KEY & secret:open-gbr-tis/TIS_ATTESTATION_KEY)"| srn_res_rsp_service_signing
  srn_svc_open_gbr_web -->|"binding: session#presented, mp-query#raw, signature#presented, turn#raw, query#raw -> query#raw"| srn_door_open_gbr_gateway_internal
```

---

## The Public Door (`apps/gateway`)

`open-gbr-gateway` has two ways in, and neither can stand in for the other:

* **`InternalGatewayEntrypoint`** serves the whole API. Only the web Worker's service binding reaches it, and `pragma lint` holds it to that one caller.
* **`fetch()`** is what a public hostname serves, to apps other people build. It drops cookies, and refuses every request without a valid access token with a `401`. Only `/oauth/token` and the documents about the API need no token, and an [operator](#suspending-an-app) has a token of their own.

A token opens the reads its [scopes](API.md#sign-in-for-other-apps-oauth) name: rail data, live trains, and the account number, email address and saved tickets of a passenger who agreed. The one table of them is `READS` in [`reads.ts`](../apps/gateway/src/reads.ts), and `/openapi.json` is made from it. One write is reachable, `POST /v1/checkout/intents`, and it [issues nothing](#buying-through-another-app). The ticket routes refuse every token, and `/mcp` is not here.

**What a token has to be.** [`access.ts`](../apps/gateway/src/access.ts) checks the ES256 signature against the clients Worker's published keys, then the issuer, audience, type and times. That is not enough: the app must also be active. The gateway asks the clients Worker, and remembers the answer for 4.5 seconds in each isolate. Each read is also counted by the app's own object, which refuses an app that is not active, so a suspended app's next read fails wherever it lands. A request that names an origin must name one the token's own app registered.

**Which site may read a reply.** `Access-Control-Allow-Origin` names the caller's own origin, and only when an active app has registered exactly that origin. It is never `*`. Hera's `withCors` (`@sibylline-labs/hera/edge`) writes it, from a `RegisteredOrigin` that only a registry lookup can make. Pragma's `EdgeGateway` rules fail CI when the gateway writes it any other way. It goes on last, so refusals and faults follow the same rule. A network that is over its limit is the one exception: it is refused before its origin is looked up.

**One stored copy for every caller.** Hera's `originFreeEdgeCache` keeps a reply at Cloudflare's edge as its body and content type alone. A header meant for one caller can therefore never reach the next. `tests/e2e/public-door.e2e.test.ts` checks this in workerd with two registered origins and one that is not.

**How much an app may ask.** [`quota.ts`](../apps/gateway/src/quota.ts) counts from the cheapest to the dearest: the caller's network and then the app, on Cloudflare's rate limit bindings, and then the app's day, in one transaction in its own `ClientRegistryDO`. A limiter that is missing or down refuses. [`docs/API.md`](API.md#limits) has the numbers, which are set in `apps/gateway/limits.ts` and `QUOTAS` in `apps/clients/src/contract.ts`.

**What is written down.** One `gateway.governed_call` line for each call: `client_id`, `origin`, `route` as the document writes it, `status`, `latency_ms` and `quota_bucket` (`ok`, `warning`, `exhausted` or `minute`). The clients Worker writes `client.registered@1`, `client.activated@1`, `client.suspended@1`, `client.reinstated@1`, `client.retired@1`, `client.quota_warned@1` and `client.quota_exhausted@1`, with the app's id. No line holds an email address, a token, a code or a barcode, and `tests/e2e/third-party.e2e.test.ts` reads every line to check.

### Suspending an app

A person who holds `OPERATOR_ADMIN_TOKEN` can stop an app that misbehaves:

```bash
curl -X POST https://api.opengbr.sibylline.group/v1/operator/clients/<client_id>/suspend \
  -H "authorization: Bearer $OPERATOR_ADMIN_TOKEN"
```

| Action | Does |
|---|---|
| `suspend` | its reads, sign-ins, refreshes and purchases are refused from the next one, and its origins get no CORS header within 5 seconds. Its contact address is emailed. Only an active app can be suspended |
| `reinstate` | it works again, with the grants it had |
| `purge` | what its builder's delete does, in any state: everything it held is wiped, its grants end, and its id is never used again |

Each can be repeated. The answer is `{ data: { clientId, status } }`. An app's own token gets `403 operator_only`, and so does everyone while the secret is unset or shorter than 32 characters. No page can read the answer, because no origin is looked up. Set it with `bunx cf workers secrets update OPERATOR_ADMIN_TOKEN --worker open-gbr-gateway --text:file ./operator-token.txt`, or in the environment of `bun run deploy`. To change it, set another.

**Upgrading a deployment.** `scripts/deploy.ts` stops before it changes anything while the live web Worker still calls the gateway's `fetch()`. Deploy the release that moved it to `InternalGatewayEntrypoint` first.

---

## Passenger Accounts (`apps/accounts`)

Sign-in with no password and no identity vendor. Everything is one RPC entrypoint, `AccountsEntrypoint`, typed by `AccountsBinding` in [`apps/accounts/src/contract.ts`](../apps/accounts/src/contract.ts). Only the gateway calls it. The browser talks to the web Worker, the web Worker to the gateway, and each hop knows less about the session than the one before.

| Object | Named by | Holds |
|---|---|---|
| `CeremonyDO` | the WebAuthn challenge | one challenge, its purpose and its user, for 5 minutes |
| `IdentityDO` | SHA-256 of an email address or passkey id | the user it belongs to, and the codes sent in the last hour |
| `PassengerVaultDO` | the user id | sessions, passkeys, consents, and the tables for saved tickets, Railcards, commutes, assistance needs and preferences |

* **Two ways in.** A passkey can create an account and sign in to it with no email address. A 6-digit emailed code does both too.
* **Spent before opened.** A code or challenge is marked used before a session is written, so a copied proof opens at most one session.
* **Hashes only.** A bearer is answered once. The vault keeps its SHA-256, for 30 days from the last use. Use extends it at most once a day.
* **Same answer for every address.** Asking for a code never says whether the address has an account.
* **One network cannot use up another's codes.** An address gets 5 codes an hour for each network that asks, and 20 in all, so its mailbox cannot be flooded. A code is found by the `attempt` its start answered, or else by the network that asked for it. A stranger's requests and wrong guesses on another network never touch it. A network is stored as a keyed hash, for the hour its codes are.
* **Strangers cannot use up a returning passenger's hour.** A sign-in by emailed code also answers `known`: an end date 90 days off, and an HMAC of it over the address's object and the account. The browser sends it back when it next asks for a code. Once its network's 5 or the address's 20 are gone, known browsers share 5 more, so a mailbox gets 25 an hour at most. Those 5 are left out of both caps and are found by their `attempt` alone, so nobody without `known` is answered differently because of them, not even on the passenger's own network. Nothing is stored for it, and it is worth nothing once the account is deleted. The site keeps one, for the last address the browser signed in to by email. Any other browser has no such place while strangers hold the 20. A passkey is not affected.
* **Email off means refused.** With no `EMAIL_FROM` or no `OTP_PEPPER` (32 characters or more), email sign-in answers 503 and passkeys still work.
* **Saved tickets.** `tickets` lists a vault's eTickets and `importTickets` keeps new ones, keyed by the 11-character UTN. A saved ticket has a one-way `status` (`live` → `ended`) guarded by `SAVED_TICKETS` (`HeraStateMachine`) and SQLite triggers: sending an `ended` state transitions a live row once without rewriting its immutable fields, and sending a live copy (or another ended copy) leaves an ended row unchanged. A call takes at most 12 and a vault holds at most 200. Guest checkout is unchanged: the browser's offline wallet (`apps/web/src/lib/pwa-wallet.ts`) keeps working, and a signed-in passenger's wallet merges both lists so an ended state from the vault updates a stale live copy on another device.
* **Passkey signers.** `passkeySigners` returns the public key (a P-256 JWK), id and label of each passkey made for the configured site, and never a counter. The page asks the device to sign a Mandate with one of them. The gateway holds every Mandate to `PASSKEY_RP_ID` and `PASSKEY_ORIGIN` (set once, in `apps/accounts/passkey-site.ts`) in place of trusting the proof's own domain. A blank value, as on a local Worker, pins nothing.
* **Kept in the EU.** Every account object is created in Cloudflare's EU jurisdiction.
* **Travel preferences.** The vault keeps Railcards (one per code from `YNG`, `TSU`, `2TR`, `NEW`, `SRN`, `FAM`, `DIS`, at most one default), up to 10 commutes (one per route), the Passenger Assist profile and a Delay Repay preference (`dr15` or `dr30`, auto-claim, payout `original_method`, `bank_transfer` or `rail_voucher`). The accounts Worker bundles nothing from `rail-core`, so a test holds its Railcard list equal to `rail-core`'s.
* **Assist is health data.** `saveAssistProfile` is refused with `consent_required` unless `assist_profile` consent is the latest consent event, and recording its withdrawal deletes the profile in the same transaction.
* **Export.** `exportAccount` reads the account, consents, Railcards, commutes, assist profile, Delay Repay preference and tickets in one transaction, for the passenger to keep. It holds no passkey key and no session hash.
* **Consent is append-only.** SQLite triggers abort any `UPDATE`, `DELETE` or `REPLACE` on `consent_events`.
* **A lost device can be shut out.** `removePasskey` needs a sign-in from the last 15 minutes. One transaction counts what else signs in, deletes the passkey and ends every session but the one that asked: a session does not say what opened it, and a lost device may hold one opened by email. An account always keeps an email address or one passkey for this site. Letting go of the passkey's `IdentityDO` is owed from the same transaction, as an alarm job that repeats until it has an answer. One release runs at a time, and the passkey cannot be added again until it has landed.
* **Erasure finishes.** Deleting an account needs a sign-in from the last 15 minutes. It ends every session, releases the email address and passkeys, and a moment later an alarm deletes the vault, the consent ledger included. The alarm repeats until it has. The vault holds nothing the ledger needs: the anonymised LENNON entries in `open-gbr-tis` are never touched.
* **Nothing half made stays.** An identity and the vault behind it are written one after the other. A minute later each checks the other, so a call that died in between leaves nothing behind.

### From the browser to the vault

| Hop | Holds | Sends on |
|---|---|---|
| Browser | the cookies `__Host-open-gbr-session` and, for 90 days after a sign-in by email, `__Host-open-gbr-known`, which no script can read | the cookies, to this host alone |
| `open-gbr-web` | nothing | the bearer, as `Authorization`, to account routes and no others, and `known`, as `X-Open-GBR-Known`, when an emailed code is asked for |
| `open-gbr-gateway` | nothing | the user the bearer claims, and its SHA-256 |
| `open-gbr-accounts` | the SHA-256 | |

* **The page never sees the bearer.** The web Worker answers a sign-in with a body of its own, `{ "signedIn": true }`, never with the gateway's.
* **Same site only.** A `POST`, `PUT` or `DELETE` whose `Origin` is not the site's own is refused, so no other site can sign a visitor in to an account it controls.
* **For the passenger on the page.** A write in a session says whose page it came from, in `x-open-gbr-passenger`: a change to an account or to a builder's apps, the answer to an app that asks for access, and the approval of a purchase. The web Worker refuses one that does not say, and the gateway refuses one whose bearer claims somebody else, so a page left open across another tab's sign-in cannot write to the next passenger's vault or agree to anything for them. The page then shows who is signed in.
* **The vault decides.** Only a sign-in sets the session cookie and only a sign-out drops it, so a slow reply cannot undo either. The vault says when a session is over, and a cookie that outlives one opens nothing. Signing in ends the session the cookie held before. A sign-out that did not reach the vault says so and changes nothing.
* **Erasure and export at the edge.** `DELETE /api/account` drops both cookies only when the gateway agreed, so a refused deletion (`reauth_required`) leaves the passenger signed in. `GET /api/account/export` is served as a download, `open-gbr-account-export.json`, holding the vault's data with no envelope.
* **Counted at the edge.** Sign-in routes allow 30 tries a minute for each route from one network, and 10 emailed codes. A network is an IPv4 address or an IPv6 /64. Without the limiter the routes refuse. The numbers are in `apps/gateway/cloudflare.config.ts`.
* **Only what works is offered.** `/account` asks which ways in are set up, so email appears once a sender and a pepper are.

A fork that serves another domain sets `PASSKEY_RP_ID` and `PASSKEY_ORIGIN` in `apps/accounts/cloudflare.config.ts`. A passkey works only on the domain it was made for, so `scripts/deploy.ts` refuses settings that do not match the web Worker's domain, and refuses a build that would answer codes to callers. It makes an `OTP_PEPPER` when none is set.

For `cf dev`, put a test `OTP_PEPPER` in the gitignored `apps/accounts/.dev.vars`. The local settings have no sender and set `ACCOUNTS_ALLOW_DEV_OTP=true`, so `startEmail` answers the code itself as `devCode`. That works only while `PASSKEY_ORIGIN` is a loopback address, so the flag does nothing on a public origin.

---

## Developer Apps (`apps/clients`)

Other people's apps, and the builders who own them. A signed-in account registers an app at [`/developers`](https://opengbr.sibylline.group/developers). Everything is one RPC entrypoint, `ClientsEntrypoint`, typed by `ClientsBinding` in [`apps/clients/src/contract.ts`](../apps/clients/src/contract.ts). Only the gateway calls it, and it passes on a user id that the accounts Worker has just read from a live session.

`ClientRegistryDO` is one class, Hera's `ClientRegistry` with the builder and GitHub kinds added, and what an object holds depends on its name:

| Named by | Holds |
|---|---|
| `client:<ulid>` | one app: its state, its builder, its contact address, its public keys or its origins and redirect addresses, and what it has used of today |
| `origin:<sha256>` | the active apps that registered this origin |
| `builder:<ulid>` | one builder: the ids of their apps, their GitHub link, and the codes sent in the last hour |
| `github:<number>` | the one builder a GitHub account is linked to |

```mermaid
stateDiagram-v2
  [*] --> pending_contact: register
  pending_contact --> active: enter the emailed code
  active --> pending_contact: change the contact address
  active --> suspended: operator
  suspended --> active: operator
  pending_contact --> deleted_retired: delete
  active --> deleted_retired: delete
  suspended --> deleted_retired: delete
```

* **Two kinds of app.** A server app (`bff`) registers up to 2 ES256 public keys, or the issuer, key address and subject of its platform's OIDC tokens. A browser app (`spa`) registers up to 5 origins and 5 redirect addresses. An app keeps its kind.
* **Exact origins.** An origin is `https://` and a host, with a port if it has one. A wildcard, a path or plain `http` is refused. A local Worker also takes `http://localhost` and `http://127.0.0.1`.
* **No private key.** A key that arrives with its private half is refused and never repeated in the answer.
* **Reachable before active.** An app works once its builder enters a 6-digit code sent to its contact address. A code lasts 5 minutes, takes 5 guesses and works once. One builder can send 10 an hour.
* **The app's own object decides.** An `origin:` object only says which apps to ask. The gateway's answer comes from the app itself, so a suspended or deleted app stops at the gateway's next question, within 5 seconds, whatever an origin's list still says.
* **Deleted at once, for good.** Deleting an app wipes its contact address, keys and addresses in the same transaction. The object keeps its id and the fact that it is retired, so the id is never used again and answers `401 invalid_client`.
* **Apps go with the account.** Deleting an account at `/account` deletes its apps and lets go of its GitHub account.
* **GitHub is optional.** With `GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_SECRET` set, a builder links a GitHub account before registering an app, and one GitHub account serves one builder. The link asks for no scope and keeps the account's number, name and opening date. The token is dropped once they are read. Without the pair, an account and a contact address are enough.
* **Kept in the EU**, like every account object.

To ask builders for a GitHub account, register a GitHub app whose callback is `https://<your domain>/api/developers/github/callback`, and store its pair:

```bash
bunx cf workers secrets update GITHUB_OAUTH_CLIENT_ID --worker open-gbr-clients --text:file ./github-client-id.txt
bunx cf workers secrets update GITHUB_OAUTH_CLIENT_SECRET --worker open-gbr-clients --text:file ./github-client-secret.txt
```

Contact codes need `EMAIL_FROM` in `apps/clients/cloudflare.config.ts` and an `OTP_PEPPER`, which `scripts/deploy.ts` makes when none is set. Without a sender, `startContact` answers 503 and no app becomes active. For `cf dev`, put a test `OTP_PEPPER` in the gitignored `apps/clients/.dev.vars`. The local settings answer the code itself as `devCode`, on a loopback address only.

### Signing in to an app

The clients Worker is also the OAuth 2.1 authorization server. [`docs/API.md`](API.md#sign-in-for-other-apps-oauth) says how an app uses it. `OAuthGrantsDO` holds what has been handed out:

| Named by | Holds |
|---|---|
| `user:<ulid>` | one passenger's grants, and the SHA-256 of their codes (60 seconds) and refresh tokens (30 days) |
| `client:<ulid>` | the SHA-256 of the assertion ids one server app has used, while they could still pass |

```mermaid
sequenceDiagram
  participant A as Browser app
  participant W as open-gbr-web
  participant G as open-gbr-gateway
  participant C as open-gbr-clients
  A->>W: /oauth/authorize (PKCE S256)
  W->>W: consent page, signed in
  W->>G: the passenger's session, allow
  G->>C: the user id just read, the same request
  C-->>A: redirect with a code
  A->>G: /oauth/token (code, verifier, Origin)
  G->>C: exchangeToken
  C-->>A: access token (5 min), refresh token (30 days)
  A->>G: /v1/journeys/search
```

* **Spent once, in one place.** A code, a refresh token or an assertion is marked used in the same transaction that answers it, so one of two requests that arrive together wins. Using a code or refresh token again, with everything it is tied to, deletes the grant and every token under it.
* **Checked first, spent last.** Everything that can refuse a request, a missing signing key included, runs before its code is spent.
* **The request is read again.** What is granted is read from the app's own request by the clients Worker, never from what the page sent. Until the app and its redirect address are established, a refusal has no address to go back to.
* **A server app acts for nobody.** Its token has no `sub`, and holds `rail:read` and `live:read` at most.
* **Gone with the app or the account.** An app writes down whose grant it is before the grant exists. Deleting the app ends them all, and so does deleting the passenger's account. An access token that is already out lasts 5 minutes at most.
* **Outbound calls.** The only address fetched is the key set a server app registered. No redirect is followed, and the answer is capped and kept for 10 minutes.

Tokens need `OAUTH_ISSUER` (the site's origin) and `API_ORIGIN` (the gateway's public address), both set in `apps/accounts/passkey-site.ts`, and `OAUTH_JWT_SIGNING_KEY` on the clients Worker. `scripts/deploy.ts` makes a key when none is set, and refuses settings that do not match the gateway's domain. The key is `v1:` and a PKCS#8 P-256 private key in hex. To change it with no token refused, set `v1:<old>,v2:<new>`, and drop `v1` five minutes later. The highest version signs, and all of them are published:

```bash
bunx cf workers secrets update OAUTH_JWT_SIGNING_KEY --worker open-gbr-clients --text:file ./signing-keys.txt
```

For `cf dev`, put a key of that form in the gitignored `apps/clients/.dev.vars`. Without one, `/oauth/token` answers 503.

### Buying through another app

An app can ask a passenger to buy a ticket or claim Delay Repay. It never sets the price, and never sees the passkey. [`docs/API.md`](API.md#buying-through-another-app-v1checkoutintents) says how an app uses it. `CheckoutIntentDO` holds one purchase, named `intent:<ulid>`: the app, the passenger, the priced order, the most it can move in whole pence, and the address to go back to.

```mermaid
sequenceDiagram
  participant A as Browser app
  participant W as open-gbr-web
  participant G as open-gbr-gateway
  participant C as open-gbr-clients
  participant T as open-gbr-tis
  A->>G: /v1/checkout/intents (token with checkout:intent)
  G->>G: price it from journey or darwin
  G->>C: openCheckout
  C-->>A: a link to /ceremony
  A->>W: the passenger follows it and signs in
  W->>W: passkey signs this purchase, this amount
  W->>G: the session and the proof
  G->>C: spendCheckout
  G->>G: whose passkey, which purchase, how much, which site
  G->>T: issue, then keep the ticket in the vault
  W-->>A: /ceremony/return redirects with intent and utn
```

* **Spent, then checked, then issued.** `open` becomes `spent` in one transaction, so one of any number of submissions goes on. A proof that is refused has still used the purchase up. What is not the passenger's doing (a missing setting or binding, a session that is over, an app that was suspended) is checked before that and costs nothing.
* **Four checks beside the signature.** `verifyMandate` holds a proof to `PASSKEY_RP_ID` and `PASSKEY_ORIGIN`, and takes any key. `checkCeremonyProof` adds that the key is a passkey on this passenger's account, that the proof names this purchase, that it covers exactly this route and amount, and that nobody else was delegated it. With either setting blank, nothing is approved and the answer is 503.
* **What was shown is what is issued.** The legs and the fare are kept when the purchase is opened. The planner is not asked again.
* **No oracle.** A purchase of someone else's and one that never was give the same `404`.
* **The page never holds the way back.** `/ceremony/return` reads it from the purchase and answers a `302`. It leads to the app only once the purchase is `settled`, and only while the app is active and still registers the address.
* **A ticket is not lost.** If the vault does not take it, the reply hands it to the page, which keeps it on the device and offers it to the vault again.
* **Gone in a day.** The object empties itself 24 hours after the purchase runs out. The ticket stays in the vault and the money in the ledger.

---

## Concierge (`apps/chat`)

Answers a passenger's question with the nine read-only tools `/mcp` also serves, plus `rail_lookup_policy` for the rules of travel and four gateway-resolved read-only Aftercare lookups (`rail_get_assist_status`, `rail_check_order_status`, `rail_quote_refund`, `rail_quote_change`), and streams the answer as server-sent events. The request and every event are typed in [`contract.ts`](../apps/chat/src/contract.ts).

```mermaid
sequenceDiagram
  participant P as Passenger's page
  participant W as open-gbr-web
  participant G as open-gbr-gateway
  participant C as open-gbr-chat
  participant B as ChatBudgetDO (EU)
  participant M as Language model
  P->>W: POST /api/chat/stream
  W->>G: the conversation alone, and the session
  G->>G: count the caller, read the passenger's vault
  G->>C: hashed keys, Railcards, tickets, conversation
  C->>B: reserve turn, tokens and money
  B-->>C: reserved, or 429
  C->>M: one round
  M-->>C: words, or a tool to run
  C-->>P: text, tool results and offers, as they come
```

* **It cannot buy, refund or change.** The Worker has no binding to `open-gbr-tis`, and its dispatcher is typed to `CHAT_TOOLS`, which all read, so another does not compile. Read-only Aftercare lookups (`rail_get_assist_status`, `rail_check_order_status`, `rail_quote_refund`, `rail_quote_change`) are resolved inside `open-gbr-gateway` (counting orders against `ORDER_LIMIT` and stripping barcodes, health needs and notes) before calling `open-gbr-chat`. An offer (`action_proposal`) carries the exact [Mandate](https://docs.sibylline.group/mandate/) scope (`rail:ticket_issue`, `rail:delay_repay`, `rail:ticket_refund`, or `rail:ticket_change`) and a cap in whole pence. Only the passenger's own passkey can sign it, and the gateway checks the signature as it does any other.
* **Rules are cited or not answered.** `rail_lookup_policy` runs the clause index in `packages/rail-core`. A model or a typed question chooses a topic and a few closed words; restriction codes, calling times, delays, money and order status are never taken from them. What cannot be settled abstains, with a summary a passenger can hand to station staff. It carries no passenger words.
* **Offers come from tools, never from the model's words.** A ticket offer is the price the split solver returned. A Delay Repay offer is one of the passenger's own tickets, capped at its fare, and its estimate uses that ticket and the passenger's own scheme.
* **Who is asking comes from the vault.** The gateway reads the account again on every request. The body cannot name a passenger: unknown fields are dropped in the web Worker and again in the gateway. An ended session is a guest; an account that cannot be read refuses the turn, so an outage never lifts a limit.
* **Spend is reserved before it happens.** Before each model round and each batch of tools, one transaction checks three limits and counts against all of them: a conversation (20 turns, 40,000 tokens, 16 tool calls), an account (100,000 tokens a day) and the whole site (`CHAT_DAILY_BUDGET_PENCE`, 500 by default). What a round did not use is given back. A reply that is lost stays charged.
* **Kill switch.** `CHAT_DAILY_BUDGET_PENCE=0` refuses every turn with `429`. A blank, or a value that is not a whole number of pence, also refuses. Unset is 500.
* **No key, no guess.** Without `CHAT_LLM_API_KEY` and `CHAT_LLM_BASE_URL` a turn answers `503 chat_model_unconfigured`. `CHAT_MODE=deterministic` answers common questions from the tools with no model and no key, which is how `cf dev` runs.
* **Little is shared, and nothing is kept.** The model sees the conversation, the page's route, and the passenger's Railcards and the journeys, dates and fares of their latest tickets. Ticket numbers, barcodes and accessibility needs stay out of its prompt. The budget ledger holds hashes and counts, and the log holds no message.

**On the page** (`apps/web/src/components/chat/`), Help in the header and `/support` show one conversation, held in the page's memory. It ends when the page does, or when the passenger signs out.

* **The passenger signs what they see.** The card builds the Mandate scope from the route, ticket and cap it shows, and does not read the offer's own `scope` or `submitTo`. The signature goes straight to `/api/tickets/issue`, `/api/tickets/delay-repay`, `/api/tickets/refund`, or `/api/tickets/change`. A question has no field that could carry one, and Slide 11 ticket collection runs directly against `/api/orders/pickup` using the device's own `pickupSecret`.
* **A lost reply does not buy twice.** With no answer to a signed request, the page sends the same signature again. The ledger sells one ticket for one proof.
* **Each look-up says where it came from**, and a train whose delay is not known is called unknown, never "nothing owed".
* **With no signal**, Help shows the ticket numbers on the device and six of the travel conditions. Its code loads with every page, so it still opens in a tunnel.

Set both model secrets once. `CHAT_LLM_BASE_URL` is a secret because a Cloudflare AI Gateway address holds an account id:

```bash
bunx cf workers secrets update CHAT_LLM_API_KEY --worker open-gbr-chat --text:file ./model-key.txt
bunx cf workers secrets update CHAT_LLM_BASE_URL --worker open-gbr-chat --text:file ./model-address.txt
```

The model and its prices are in [`cloudflare.config.ts`](../apps/chat/cloudflare.config.ts). Change them together: the daily limit is only as true as the prices.

---

## Live Train Engine (`apps/live-ingest`)

```mermaid
flowchart LR
  feeds["Rail Data Marketplace (Kafka)<br/>Network Rail (STOMP)"] --> engine
  files["Network Rail CORPUS and SMART<br/>at start, then daily"] --> engine
  timetable["Published timetable (R2, read only)<br/>at start, then every 3 hours"] --> engine
  replay["GB replay, when no credential is set"] --> engine
  subgraph live["open-gbr-live-ingest"]
    cache["Workers Cache, 3 s"] --> worker["Worker"] --> object["LiveEngine<br/>Durable Object"] --> engine["Engine container<br/>basic, 1 GiB"]
  end
  gateway["open-gbr-gateway<br/>/v1/live/*"] --> cache
```

* **Memory only.** Britain's feeds carry about 150 million messages a month. The engine folds each into one picture with [`@open-gbr/live-rail`](../packages/live-rail/README.md) and keeps nothing else. A restart starts again from what arrives next.
* **One engine.** The marketplace gives one consumer group per product, and Darwin numbers its messages across both partitions, so exactly one process may read them. A Durable Object with a fixed name owns the container. A cron run each minute restarts it if it has stopped.
* **Placed by Network Rail's own files.** The feeds name places and signal berths by code. CORPUS and SMART say where those are, so the engine downloads both before it connects, and again every day. After a failure it tries again within 5 seconds to 10 minutes and goes on with what it has. A train passing a place without coordinates, such as a junction, stays at the last station that reported it.
* **Routed by the published timetable.** With no Darwin, a train would have no route and its dot would jump from station to station. The engine reads the day's published timetable from the same R2 bucket the boards use. The container has no bucket binding and no credential: the Worker answers its requests for `timetable/` files (read only) through an outbound intercept. Today is held whole, with yesterday's overnight trains and tomorrow's earliest. A train is found by its uid and run date, or, if it was activated before the engine started, by where TRUST reports it and when it was booked to be there, narrowed by each report until one train fits. Darwin and short-notice schedules still win, and a train that more than one trip fits is given no route. Running trains with the same headcode in neighbouring describer areas are told apart by whose route goes on into the new area.
* **One frame a second.** Changes are gathered for a second, cut down to each view, written out once per view and sent to everyone watching it.
* **Only what a view shows.** The map asks for the box on screen plus a margin. It is sent a train again only when it would show that train differently, in gzip frames. In a simulated national peak (3,500 trains) that is 1 to 3 MB an hour for a region, 4 MB for half of England and 5 to 6 MB for the whole country.
* **Bounded.** 2,000 viewers in all, 10 from one address, and 256 MB of unread frames. Beyond any of these a new stream is refused with `429` and `X-Live-Fallback: poll`, and the client reads the cached snapshot every 3 seconds.
* **Replaced on deploy.** Cloudflare leaves a running container on its old image. The container carries the Worker version that started it, and the next version replaces it.
* **Kill switch.** `LIVE_INGEST_ENABLED` must be exactly `true`. Anything else stops the container within a minute, which ends every feed, and refuses reads with `live_ingest_disabled`.

---

## Refunds and Changes (`apps/gateway` & `apps/tis`)

`TisEntrypoint.refund` gives money back on a ticket. `TisEntrypoint.change` swaps it for another on the same route. Both are RPC-only money doors for `open-gbr-gateway`, each needing a verified Mandate for that one ticket (`rail:ticket_refund`, `rail:ticket_change`). `quoteRefund` and `quoteChange` give the same answer without moving anything. The gateway serves all four at `POST /v1/tickets/{refund,change}` and `/quote`, to the site and to `/mcp` and never to the public API ([shapes and codes](API.md#refunds-and-changes-v1ticketsrefund--v1ticketschange)). The fare rules are in [`packages/rail-core/src/aftercare.ts`](../packages/rail-core/src/aftercare.ts).

* **Worked out, not told.** The gateway reads the sale from the ledger (`ticketRecord`), the new fare and the price of a used outward half from the journey planner, and lateness from Darwin. The request schemas are closed, so a caller who sends a price or a reason is refused.
* **Mandate first.** The gateway quotes, checks the Mandate against that quote, and only then signs the request for the ledger. One Mandate is one payment: its root digest is the reconcile key, so a repeat gets the first receipt.
* **Signed by the caller.** Every money door (`issue`, `delayRepay` on both `TisEntrypoint` and `TisDelayRepayEntrypoint`, `change`, `refund`) and operator `recovery` refuses a request without an HMAC under `TIS_ATTESTATION_KEY` over the door, the tenant and every field, so `open-gbr-tis`, `open-gbr-darwin-ingest`, and `open-gbr-gateway` hold that key with the same value and `scripts/deploy.ts` sets all three together (`attestTicketRequest` / `requireAttestation` in [`apps/tis/src/attestation.ts`](../apps/tis/src/attestation.ts)). Each door checks it before the ledger is opened, after the request has been decoded: one that does not match the door's shape is refused with 400. A key shorter than 16 characters counts as no key.
* **Never more than the fare.** Delay Repay paid plus the refund never passes what the ticket cost. Each payout reads that total again in the transaction that pays.
* **One ending.** An `issued` ticket becomes `refunded`, `partially_refunded` or `exchanged`, for good. None of those takes Delay Repay, a refund or a change. A ticket that has had any payout cannot be changed.
* **The old ticket lasts until the new one is real.** A change holds the new seat and signs the new barcode first. A full train or a signing outage leaves the passenger with the ticket they had.
* **One ticket each.** A seat hold, a UTN and a reconcile key belong to one ticket for good, for sales as well as changes. A second request for a hold or key in use gets `409` with `request_in_progress`, and may be sent again. A sale or change that fails gives back its seat and collection reference.
* **Dead at once.** `verifyEticket` and `fulfilEticket` ask the ledger as well as checking the signature, and refuse if they cannot. Hotlisting the barcode, releasing the seat and cancelling the collection reference are registered in the same transaction, and the ledger's alarm retries them until they are done.
* **Ask before the day.** A passenger who changes their mind gets a refund only until the day before the ticket is valid (National Rail condition 29.1). Disruption and an unused return leg are refundable after that.
* **Fee ceilings.** A voluntary refund fee is capped at £5 (500p) per National Rail condition 29.2 (£10 applies only to Season Tickets, which this refund path does not handle). Booking changes sit outside condition 29.2, so their ceiling remains £10 (1000p) with a £5 (500p) default.
* **The strict reading wins.** A ticket sold without a fare band follows Advance rules, and so does one bought by changing an Advance ticket.

---

## Orders With No Clear Answer (`apps/tis`)

A rail call can time out after the seat is held, or the ledger can stop before it commits. Nobody then knows whether there is a ticket. [`apps/tis/src/recovery.ts`](../apps/tis/src/recovery.ts) finds out, for sales and changes alike, without selling twice.

```mermaid
stateDiagram-v2
  [*] --> pending: key written
  pending --> issued: committed
  pending --> refused: the railway said no
  pending --> reconciling: unclear answer, or cut off
  refused --> pending: sent again
  reconciling --> issued: a retry committed
  reconciling --> needs_review: three tries failed
  needs_review --> resolved_retry: operator, safe_retry
  needs_review --> resolved_refund: operator, agreed_refund
```

* **Watched before the rail is asked.** The order's key, its stored request and the alarm are written in one transaction. A ledger that dies at any later point still wakes and finds it.
* **No waiting for ever.** A rail that says nothing for 10 seconds counts as an unclear answer.
* **Three tries.** The alarm tries 5 seconds after the order, 30 seconds after that try and 120 seconds after the next. A try is counted before it runs, so one that kills the ledger is still used up. Each looks first for the seat and collection reference an earlier one got.
* **A repeat never buys again.** The same order sent again while it is open gets `409 order_reconciling`. After a refund it gets `409 order_refunded`.
* **One ending.** The ticket, its `LENNON` lines and the order's status commit together, and only from the status the attempt started in. A late retry cannot put a ticket on a refunded order.
* **A refund nets to zero.** Nothing was posted for an order with no ticket, so `agreed_refund` posts the purchase and its reversal together. The seat and the collection reference go back, and the alarm repeats that until the railway takes them.
* **The key opens no ticket.** An order's `reconcileKey` is in the `LENNON` lines, the outbox and the operator's queue, so it answers only with a status. The ticket takes the buyer's pickup secret, worked out from the Mandate's signatures. The ledger keeps its hash, written with the order. See [Collecting the ticket](API.md#collecting-the-ticket).
* **Simulated.** [`packages/rail-twins/src/recovery-dst.ts`](../packages/rail-twins/src/recovery-dst.ts) races repeats, the alarm and two operators over 1,000 seeds with crashes and lost replies.
* **History that cannot change.** Each change of status adds a row to `tis_recovery_audit`, in the same transaction. Triggers refuse an update, a replacement or a delete. The stored request names no passenger, and is erased once the order is settled.

### Settling an order in review

A person who holds `OPERATOR_ADMIN_TOKEN` reads the queue, longest-waiting first, and decides:

```bash
curl https://api.opengbr.sibylline.group/v1/operator/recovery \
  -H "authorization: Bearer $OPERATOR_ADMIN_TOKEN"

curl -X POST https://api.opengbr.sibylline.group/v1/operator/recovery/<reconcileKey>/resolve \
  -H "authorization: Bearer $OPERATOR_ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"action":"agreed_refund","note":"The railway confirmed it holds no booking"}'
```

| Action | Does |
|---|---|
| `safe_retry` | tries once more. If the railway still gives no ticket, the answer is `503 order_retry_failed` and the order stays in the queue. It is refused with `409 order_too_late` once the day of travel has passed, or for a change from the day the old ticket is for, because the passenger may have used it |
| `agreed_refund` | refunds the order and closes it for good |

The same decision again answers `duplicate: true` and changes nothing. `note` is 1 to 500 characters and is kept for good, so it must not name the passenger. The gateway signs each decision under `TIS_ATTESTATION_KEY`, and `tis` refuses one it did not sign. As with [suspending an app](#suspending-an-app), no other token opens these routes and no reply carries a CORS header. `tis.order.needs_review@1` and `tis.order.refunded@1` go to the outbox. `open-gbr-tis` consumes `tis-events` (with `tis-events-dlq`) via `reviewAlerts`, deduplicates `tis.order.needs_review@1` once per `event_id` in `tis_review_alerts`, emails `OPERATOR_ALERT_EMAIL` when `EMAIL` and `EMAIL_FROM` are configured, and always emits one `tis.order_needs_review` error log with `reconcileKey` omitted.

## Passenger Assist (`apps/tis`)

A passenger asks for help at the station on one leg of a ticket. `TisLedger` keeps the request in `tis_assist_requests` and sends it to every train company on the leg through `PassengerAssistPort`, which a twin answers here. The code is [`apps/tis/src/assist.ts`](../apps/tis/src/assist.ts), and the routes are in [`docs/API.md`](API.md#passenger-assist-v1assist).

```mermaid
stateDiagram-v2
  [*] --> submitted : asked
  submitted --> confirmed : every company said yes
  submitted --> amended : changed
  submitted --> pending_timeout : nobody answered in time
  confirmed --> amended : changed
  amended --> amended : changed again
  amended --> confirmed : every company said yes again
  amended --> pending_timeout : nobody answered in time
  pending_timeout --> confirmed : a late yes
  submitted --> cancelled
  confirmed --> cancelled
  amended --> cancelled
  pending_timeout --> cancelled
  cancelled --> [*]
```

* **The barcode is the proof.** Every call carries the ticket's signed barcode, and `open-gbr-tis` checks it as `verifyEticket` does. For a signed-in passenger the gateway takes it from their vault.
* **Commit, then tell.** A request commits with the message it owes the companies, and the ledger's alarm retries that. The stored message holds only the request's id, because it outlives a cancel. Reading a request asks the companies again, and books again if they have lost it.
* **An answer fits one revision.** Changing a request clears every yes, and a late answer to the old one changes nothing.
* **Silence is never a yes.** A request is answered within 24 hours, or by two hours before the first train if that is sooner. After that it reads `pending_timeout`, and the passenger is told they can still turn up and go.
* **Nobody's name.** A row holds the ticket number, four yes-or-no needs, a note of up to 280 characters and the trains. It has no field for a name, an email address or a phone number, and nothing about it goes to the outbox or the logs. Cancelling clears the needs and the note, and the ledger's alarm clears them 28 days after the journey's day ends, whatever the status. The saved profile stays in the passenger's EU vault.
* **It ends with the ticket.** A refund or a change cancels the ticket's live requests in the same transaction.

---

## Deterministic Simulation & Threat-Sim Details

Run the standalone 1,000-seed `HeraDst` suite directly:

```bash
bun test packages/rail-twins/test/rars2-twin.test.ts
```

Or run the full 8-vector adversarial scorecard (human-readable or JSON):

```bash
bun run threat-sim
bun run threat-sim --json
```
