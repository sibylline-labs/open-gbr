import { bindings, defineConfig } from "cf/config";

/** With no key and address, and no `deterministic` mode, every turn is refused with a 503. */
const hosted = { CHAT_MODE: "" };
const local = { CHAT_MODE: "deterministic" };

export default defineConfig(({ mode }) => {
  const vars = mode === "development" || mode === "test" ? local : hosted;
  return {
    worker: {
      name: "open-gbr-chat",
      compatibilityDate: "2026-07-01",
      entrypoint: "src/index.ts",
      workersDev: false,
      previewUrls: false,
      observability: { enabled: true },
      exports: {
        ChatBudgetDO: { type: "durable-object", storage: "sqlite" },
      },
      env: {
        CHAT_BUDGET: { type: "durable-object", worker: "open-gbr-chat", exportName: "ChatBudgetDO" },
        JOURNEY: bindings.worker({ worker: "open-gbr-journey", exportName: "JourneyEntrypoint" }),
        DARWIN: bindings.worker({ worker: "open-gbr-darwin-ingest", exportName: "DarwinEntrypoint" }),
        LIVE_INGEST: bindings.worker({ worker: "open-gbr-live-ingest" }),
        CHAT_MODE: bindings.text(vars.CHAT_MODE),
        /** `CHAT_LLM_BASE_URL` is set as a secret beside the key: an AI Gateway address holds a Cloudflare account id. */
        CHAT_LLM_MODEL: bindings.text("google-ai-studio/gemini-helium"),
        /**
         * What the model costs, in whole pence for a million tokens. The daily cap is only as true as these. They are
         * Gemini Helium's prices ($1.50 / $7.50 per 1M), rounded up in GBP: change them with the model.
         */
        CHAT_LLM_INPUT_PENCE_PER_MILLION: bindings.text("125"),
        CHAT_LLM_OUTPUT_PENCE_PER_MILLION: bindings.text("625"),
        /** The most the concierge may spend in a UTC day, in whole pence. `0` turns it off. */
        CHAT_DAILY_BUDGET_PENCE: bindings.text("500"),
      },
    },
  };
});
