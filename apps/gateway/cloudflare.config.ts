import { bindings, defineConfig } from "cf/config";
import { hostedSite } from "../accounts/passkey-site.ts";

export default defineConfig(({ mode }) => {
  /** A local Worker is reached by any address, so it holds no Mandate to one. A blank value is no pin. */
  const site = mode === "development" || mode === "test" ? { PASSKEY_RP_ID: "", PASSKEY_ORIGIN: "" } : hostedSite;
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
        ACCOUNTS: bindings.worker({ worker: "open-gbr-accounts", exportName: "AccountsEntrypoint" }),
        CLIENTS: bindings.worker({ worker: "open-gbr-clients", exportName: "ClientsEntrypoint" }),
        /** Tries at signing in or up, counted by route and network. */
        SIGN_IN_LIMIT: bindings.rateLimit({ namespace: "6901", simple: { limit: 30, period: 60 } }),
        /** Codes asked for from one network, whatever the address. */
        EMAIL_LIMIT: bindings.rateLimit({ namespace: "6902", simple: { limit: 10, period: 60 } }),
        DARWIN: bindings.worker({ worker: "open-gbr-darwin-ingest", exportName: "DarwinEntrypoint" }),
        JOURNEY: bindings.worker({ worker: "open-gbr-journey", exportName: "JourneyEntrypoint" }),
        TIS: bindings.worker({ worker: "open-gbr-tis", exportName: "TisEntrypoint" }),
        LIVE_INGEST: bindings.worker({ worker: "open-gbr-live-ingest" }),
      },
    },
  };
});
