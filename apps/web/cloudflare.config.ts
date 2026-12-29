import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-gbr-web",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    env: {
      GATEWAY: bindings.worker({ worker: "open-gbr-gateway" }),
    },
  },
});
