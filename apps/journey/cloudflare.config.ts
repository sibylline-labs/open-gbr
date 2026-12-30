import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-gbr-journey",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    workersDev: false,
    previewUrls: false,
  },
});
