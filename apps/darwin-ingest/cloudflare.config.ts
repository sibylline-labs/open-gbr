import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-gbr-darwin-ingest",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    env: {
      RAIL_EVENTS: bindings.queue({ name: "rail-events" }),
    },
  },
});
