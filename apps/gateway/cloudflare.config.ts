import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-gbr-gateway",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/worker.ts",
    workersDev: false,
    previewUrls: false,
    env: {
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
});
