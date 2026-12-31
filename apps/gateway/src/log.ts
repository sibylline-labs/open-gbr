import { createHeraLogger } from "@sibylline-labs/hera/logger";

/** What the public door writes down of a read: the app and the route, never the token, the passenger or the query. */
export const log = createHeraLogger({ service: "open-gbr-gateway", events: ["gateway.governed_read"] });
