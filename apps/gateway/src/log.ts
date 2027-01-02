import { createHeraLogger } from "@sibylline-labs/hera/logger";

/**
 * What is written down of an app's calls: the app, its origin, the route as it is written in the API's document, the outcome and how
 * near the app is to its quota. Never the token, the passenger, the query or an address that was asked for.
 */
export const log = createHeraLogger({
  service: "open-gbr-gateway",
  events: ["gateway.checkout_issued", "gateway.checkout_opened", "gateway.checkout_unsaved", "gateway.governed_call", "gateway.order_resolved"],
});
