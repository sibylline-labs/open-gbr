/**
 * Cloudflare Worker entrypoint for `open-gbr-gateway` (`cloudflare.config.ts`).
 *
 * Exports only the handler and the entrypoint class so `workerd`'s strict module
 * entrypoint map accepts the bundle without rejecting non-handler library constants.
 */
export { default, InternalGatewayEntrypoint } from "./index.ts";
