import { bindings, defineConfig } from "cf/config";
import { hostedOAuth, hostedSite, localOAuth } from "../accounts/passkey-site.ts";
import { PER_MINUTE } from "./limits.ts";

export default defineConfig(({ mode }) => {
  const local = mode === "development" || mode === "test";
  const oauth = local ? localOAuth : hostedOAuth;
  /** A local Worker is reached by any address, so it holds no Mandate to one. A blank value is no pin. */
  const site = local ? { PASSKEY_RP_ID: "", PASSKEY_ORIGIN: "" } : hostedSite;
  return {
    worker: {
      name: "open-gbr-gateway",
      compatibilityDate: "2026-07-01",
      entrypoint: "src/worker.ts",
      /** Where other people's apps call. The web Worker uses `InternalGatewayEntrypoint` instead. */
      domains: ["api.opengbr.sibylline.group"],
      workersDev: false,
      previewUrls: false,
      env: {
        /** Every Mandate must be signed for this site. The accounts Worker holds the same two values. */
        PASSKEY_RP_ID: bindings.text(site.PASSKEY_RP_ID),
        PASSKEY_ORIGIN: bindings.text(site.PASSKEY_ORIGIN),
        /** Whose access tokens the public door takes, and the name they must be made out to. */
        OAUTH_ISSUER: bindings.text(oauth.OAUTH_ISSUER),
        API_ORIGIN: bindings.text(oauth.API_ORIGIN),
        ACCOUNTS: bindings.worker({ worker: "open-gbr-accounts", exportName: "AccountsEntrypoint" }),
        CLIENTS: bindings.worker({ worker: "open-gbr-clients", exportName: "ClientsEntrypoint" }),
        /** Tries at signing in or up, counted by route and network. */
        SIGN_IN_LIMIT: bindings.rateLimit({ namespace: "6901", simple: { limit: 30, period: 60 } }),
        /** Codes asked for from one network, whatever the address. */
        EMAIL_LIMIT: bindings.rateLimit({ namespace: "6902", simple: { limit: 10, period: 60 } }),
        /** Token requests from one network. Many server apps can share an address, so it is higher. */
        TOKEN_LIMIT: bindings.rateLimit({ namespace: "6903", simple: { limit: 120, period: 60 } }),
        /** Everything else at the public door, from one network. */
        PUBLIC_LIMIT: bindings.rateLimit({ namespace: "6904", simple: { limit: PER_MINUTE.network, period: 60 } }),
        /** Calls by one app, wherever they come from. */
        APP_LIMIT: bindings.rateLimit({ namespace: "6905", simple: { limit: PER_MINUTE.app, period: 60 } }),
        /** Open letter lookups and writes from one network. */
        CAMPAIGN_LIMIT: bindings.rateLimit({ namespace: "6906", simple: { limit: 30, period: 60 } }),
        /** Turns of the concierge from one network. Its own budget counts the cost. */
        CHAT_LIMIT: bindings.rateLimit({ namespace: "6907", simple: { limit: 20, period: 60 } }),
        /** Questions about orders from one network. A page with an open order asks twelve times a minute. */
        ORDER_LIMIT: bindings.rateLimit({ namespace: "6908", simple: { limit: 120, period: 60 } }),
        DARWIN: bindings.worker({ worker: "open-gbr-darwin-ingest", exportName: "DarwinEntrypoint" }),
        JOURNEY: bindings.worker({ worker: "open-gbr-journey", exportName: "JourneyEntrypoint" }),
        TIS: bindings.worker({ worker: "open-gbr-tis", exportName: "TisEntrypoint" }),
        LIVE_INGEST: bindings.worker({ worker: "open-gbr-live-ingest" }),
        CAMPAIGN: bindings.worker({ worker: "open-gbr-campaign", exportName: "CampaignEntrypoint" }),
        CHAT: bindings.worker({ worker: "open-gbr-chat", exportName: "ChatEntrypoint" }),
      },
    },
  };
});
