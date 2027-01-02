import { defineClient, defineDoor, defineKey, defineService } from "@sibylline-labs/pragma";
import { EdgeGateway } from "@sibylline-labs/pragma/arch";

export default defineService("open-gbr-gateway", {
  archetype: EdgeGateway,
  keys: [
    defineKey({ name: "SESSION_SIGNING_KEY", category: "signing" }),
    defineKey({ name: "TIS_ATTESTATION_KEY", category: "signing" }),
    defineKey({ name: "OPERATOR_ADMIN_TOKEN", category: "auth", custody: ["secret"] }),
    defineKey({ name: "GOOGLE_WALLET_ISSUER_ID", category: "signing" }),
    defineKey({ name: "GOOGLE_WALLET_SERVICE_ACCOUNT_KEY", category: "signing" }),
  ],
  doors: {
    internal: defineDoor({
      door: "srn:door:open-gbr-gateway/internal",
      exposure: "binding",
      entrypoint: "InternalGatewayEntrypoint",
      accepts: [
        "srn:obj:journey/query#raw",
        "srn:obj:darwin/board-query#raw",
        "srn:obj:tis/mandate#presented",
        "srn:obj:live/scope-query#raw",
        "srn:obj:accounts/session#presented",
        "srn:obj:clients/checkout-intent#presented",
        "srn:obj:campaign/mp-query#raw",
        "srn:obj:campaign/signature#presented",
        "srn:obj:chat/turn#raw",
      ],
      allowedCallers: ["open-gbr-web"],
      open: {
        because: "a visitor searches, books with a signed Mandate and signs in without a session, and account routes check one",
      },
    }),
    api: defineDoor({
      door: "srn:door:open-gbr-gateway/api",
      exposure: "public",
      accepts: [
        "srn:obj:clients/app#presented",
        "srn:obj:clients/access-token#presented",
        "srn:obj:clients/operator#presented",
        "srn:obj:clients/checkout-intent#presented",
        "srn:obj:journey/query#raw",
        "srn:obj:darwin/board-query#raw",
        "srn:obj:live/scope-query#raw",
      ],
      open: {
        because: "an app has to be able to ask for its first token. Everything else needs one, and opens only what its scopes name",
      },
    }),
  },
  clients: {
    accounts: defineClient({
      to: "srn:door:open-gbr-accounts/passenger",
      via: "binding",
      entrypoint: "AccountsEntrypoint",
    }),
    registry: defineClient({
      to: "srn:door:open-gbr-clients/registry",
      via: "binding",
      entrypoint: "ClientsEntrypoint",
    }),
    darwin: defineClient({
      to: "srn:door:open-gbr-darwin-ingest/board",
      via: "binding",
      entrypoint: "DarwinEntrypoint",
    }),
    journey: defineClient({
      to: "srn:door:open-gbr-journey/search",
      via: "binding",
      entrypoint: "JourneyEntrypoint",
    }),
    tis: defineClient({
      to: "srn:door:open-gbr-tis/issue",
      via: "binding",
      entrypoint: "TisEntrypoint",
    }),
    ticketChange: defineClient({
      to: "srn:door:open-gbr-tis/change",
      via: "binding",
      entrypoint: "TisEntrypoint",
    }),
    ticketRefund: defineClient({
      to: "srn:door:open-gbr-tis/refund",
      via: "binding",
      entrypoint: "TisEntrypoint",
    }),
    recovery: defineClient({
      to: "srn:door:open-gbr-tis/recovery",
      via: "binding",
      entrypoint: "TisEntrypoint",
    }),
    live: defineClient({
      to: "srn:door:open-gbr-live-ingest/live",
      via: "binding",
    }),
    campaign: defineClient({
      to: "srn:door:open-gbr-campaign/campaign",
      via: "binding",
      entrypoint: "CampaignEntrypoint",
    }),
    chat: defineClient({
      to: "srn:door:open-gbr-chat/concierge",
      via: "binding",
      entrypoint: "ChatEntrypoint",
    }),
  },
});
