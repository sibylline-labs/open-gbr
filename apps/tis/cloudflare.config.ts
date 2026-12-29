import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-gbr-tis",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
  },
});
