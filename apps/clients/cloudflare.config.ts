import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-gbr-clients",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    workersDev: false,
    previewUrls: false,
    observability: { enabled: true },
    exports: {
      ClientRegistryDO: { type: "durable-object", storage: "sqlite" },
      OAuthGrantsDO: { type: "durable-object", storage: "sqlite" },
      CheckoutIntentDO: { type: "durable-object", storage: "sqlite" },
    },
    env: {
      REGISTRY: { type: "durable-object", worker: "open-gbr-clients", exportName: "ClientRegistryDO" },
      GRANTS: { type: "durable-object", worker: "open-gbr-clients", exportName: "OAuthGrantsDO" },
      INTENTS: { type: "durable-object", worker: "open-gbr-clients", exportName: "CheckoutIntentDO" },
    },
  },
});
