/**
 * Cloudflare Worker entrypoint for `open-gbr-gateway` (`cloudflare.config.ts`).
 *
 * Exports only the `ExportedHandler` default export so `workerd`'s strict module
 * entrypoint map accepts the bundle without rejecting non-handler library constants.
 */
export { default } from "./index.ts";
