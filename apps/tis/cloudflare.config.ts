import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-gbr-tis",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/worker.ts",
    workersDev: false,
    previewUrls: false,
    exports: {
      TisLedger: { type: "durable-object", storage: "sqlite" },
    },
    env: {
      TisLedger: { type: "durable-object", worker: "open-gbr-tis", exportName: "TisLedger" },
      EVENTS: bindings.queue({ name: "tis-events" }),
    },
  },
});
