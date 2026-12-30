import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-gbr-journey",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    workersDev: false,
    previewUrls: false,
    env: {
      TIMETABLE_R2: bindings.r2({ name: "open-gbr-rdm-snapshots" }),
    },
  },
});
