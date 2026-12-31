import { bindings, defineConfig, defineContainer, exports, triggers } from "cf/config";

const engine = defineContainer({
  name: "open-gbr-live-engine",
  // The `default` policy is deprecated, and an application cannot change policy once it exists.
  schedulingPolicy: "durable-object",
  images: { engine: { dockerfile: "./Dockerfile", buildContext: "../.." } },
  observability: { enabled: true },
  ssh: { enabled: false },
});

export default defineConfig({
  worker: {
    name: "open-gbr-live-ingest",
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    workersDev: false,
    previewUrls: false,
    // Snapshots are served from here to every poller, so a crowd costs the engine one read every 3 seconds.
    cache: { enabled: true },
    observability: { enabled: true },
    exports: {
      LiveEngine: exports.durableObject({ storage: "sqlite", container: engine }),
    },
    env: {
      ENGINE: bindings.durableObject({ worker: "open-gbr-live-ingest", exportName: "LiveEngine" }),
      /** The kill switch. Anything but `true` stops the engine within a minute and refuses every read. */
      LIVE_INGEST_ENABLED: bindings.text("true"),
      /** Read only: the engine asks the host for timetable files, so the container carries no credential. */
      TIMETABLE_R2: bindings.r2({ name: "open-gbr-rdm-snapshots" }),
      VERSION: bindings.versionMetadata(),
    },
    triggers: [triggers.scheduled({ schedule: "* * * * *" })],
  },
  containers: [engine],
});
