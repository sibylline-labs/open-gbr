import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "open-gbr-darwin-ingest",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    workersDev: false,
    previewUrls: false,
    env: {
      TIMETABLE_R2: bindings.r2({ name: "open-gbr-rdm-snapshots" }),
      LIVE_INGEST: bindings.worker({ worker: "open-gbr-live-ingest" }),
      RAIL_EVENTS: bindings.queue({ name: "rail-events" }),
      TIS: bindings.worker({ worker: "open-gbr-tis", exportName: "TisDelayRepayEntrypoint" }),
    },
    triggers: [
      triggers.scheduled({ schedule: "*/5 * * * *" }),
      triggers.queue({ name: "rail-events", deadLetterQueue: "rail-events-dlq" }),
    ],
  },
});
