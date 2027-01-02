# Open GBR for iPhone

A SwiftUI demo of buying and using a train ticket. iOS 17 and later, no third-party packages.

Nothing it sells is a real ticket. Every ticket and QR code carries `TEST / UNACCREDITED ISSUER` and "Not valid for travel". There is no real account or payment.

## Run it

Open `OpenGBR.xcodeproj` in Xcode and run the `OpenGBR` scheme. For trains from the API, start the local server at the root of the repo first:

```bash
bun install --frozen-lockfile
bun run dev
```

Debug builds ask `http://localhost:8788`. Set `OPENGBR_API_URL` in the scheme to use another address. To run it on an iPhone, choose your own team under Signing & Capabilities and do not commit it.

Release builds use only the sample trains, because the hosted API needs a sign-in this app does not have.

## Where the data comes from

| Part of the app | Data |
|---|---|
| Station search, journeys and fares | `/v1/stations` and `/v1/journeys/search`, or sample trains when the API cannot be used |
| Live boards, station pages, saved routes and tracked trains | Sample |
| Accounts, payment, tickets and refunds | Simulated on the phone |

Search results, journey details, the fare calendar and live boards say where their data came from. Anything the API does not declare live is labelled "Simulated", and API data older than 15 minutes is labelled "Stale".

Known limits:

- A search reads one page of 20 trains on one day.
- Station groups, such as "London (all stations)", use the sample trains. The app does not use the API's city search yet.
- Railcard and child discounts are worked out in the app and are simpler than the API's, so totals can differ slightly.
- Saved routes on Home and tracked trains have no data label yet.

## Apple Wallet

No pass is included, so the Wallet buttons are hidden. To try them, add your own signed `OpenGBR-EUS-BHM.pkpass` to `OpenGBR/Resources/`.

## Check it

These need a Mac with Xcode, but no simulator. CI does not build or test this app.

```bash
sh apps/ios/scripts/check.sh       # type-checks the app; prints nothing when it is clean
sh apps/ios/scripts/test-core.sh   # runs the unit tests
```
