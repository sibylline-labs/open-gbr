import { bindings, defineConfig } from "cf/config";
import { hostedSite, localSite } from "../accounts/passkey-site.ts";

export default defineConfig(({ mode }) => {
  const site = mode === "development" || mode === "test" ? localSite : hostedSite;
  return {
    worker: {
      name: "open-gbr-gateway",
      compatibilityDate: "2026-07-01",
      entrypoint: "src/worker.ts",
      workersDev: false,
      previewUrls: false,
      env: {
        /** Every Mandate must be signed for this site. The accounts Worker holds the same two values. */
        PASSKEY_RP_ID: bindings.text(site.PASSKEY_RP_ID),
        PASSKEY_ORIGIN: bindings.text(site.PASSKEY_ORIGIN),
        ACCOUNTS: bindings.worker({ worker: "open-gbr-accounts", exportName: "AccountsEntrypoint" }),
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
