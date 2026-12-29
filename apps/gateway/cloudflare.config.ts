import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-gbr-gateway",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    env: {
      JOURNEY: bindings.worker({ worker: "open-gbr-journey", exportName: "JourneyEntrypoint" }),
      TIS: bindings.worker({ worker: "open-gbr-tis", exportName: "TisEntrypoint" }),
    },
  },
});
