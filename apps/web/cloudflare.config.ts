import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-gbr-web",
    compatibilityDate: "2026-07-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "./src/server.ts",
    domains: ["opengbr.sibylline.group"],
    workersDev: false,
    previewUrls: false,
    env: {
      GATEWAY: bindings.worker({ worker: "open-gbr-gateway", exportName: "InternalGatewayEntrypoint" }),
    },
  },
});
