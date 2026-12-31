import { createHeraLogger } from "@sibylline-labs/hera/logger";

/** What is written down of an app's calls: the app, the route and a refusal's code, never the token, the passenger or the query. */
export const log = createHeraLogger({
  service: "open-gbr-gateway",
  events: ["gateway.checkout_issued", "gateway.checkout_opened", "gateway.checkout_unsaved", "gateway.governed_read"],
});
