import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-gbr-gateway",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/worker.ts",
    workersDev: false,
    previewUrls: false,
    env: {
      DARWIN: bindings.worker({ worker: "open-gbr-darwin-ingest", exportName: "DarwinEntrypoint" }),
      JOURNEY: bindings.worker({ worker: "open-gbr-journey", exportName: "JourneyEntrypoint" }),
      TIS: bindings.worker({ worker: "open-gbr-tis", exportName: "TisEntrypoint" }),
      LIVE_INGEST: bindings.worker({ worker: "open-gbr-live-ingest" }),
    },
  },
});
