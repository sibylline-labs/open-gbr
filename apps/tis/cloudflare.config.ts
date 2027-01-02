import { bindings, defineConfig, triggers } from "cf/config";

const hosted = { EMAIL_FROM: "opengbr@sibylline.group" };
const local = { EMAIL_FROM: "" };

export default defineConfig(({ mode }) => {
  const vars = mode === "development" || mode === "test" ? local : hosted;
  return {
    worker: {
      name: "open-gbr-tis",
      compatibilityDate: "2026-07-01",
      entrypoint: "src/worker.ts",
      workersDev: false,
      previewUrls: false,
      observability: { enabled: true },
      exports: {
        TisLedger: { type: "durable-object", storage: "sqlite" },
      },
      env: {
        TisLedger: { type: "durable-object", worker: "open-gbr-tis", exportName: "TisLedger" },
        EVENTS: bindings.queue({ name: "tis-events" }),
        EMAIL: bindings.sendEmail(),
        EMAIL_FROM: bindings.text(vars.EMAIL_FROM),
      },
      triggers: [triggers.queue({ name: "tis-events", deadLetterQueue: "tis-events-dlq", retryDelay: 65 })],
    },
  };
});
