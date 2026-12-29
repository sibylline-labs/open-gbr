/**
 * Cloudflare Worker entrypoint for `open-gbr-web` (`cloudflare.config.ts` `entrypoint`).
 * Wraps TanStack Start's streaming SSR handler and the BFF gateway seam inside `Hera.worker`.
 */

import { Hera } from "@sibylline-labs/hera";
import { createStartHandler, defaultStreamHandler } from "@tanstack/react-start/server";
import {
  appDoor,
  createWebFetchHandler,
  gatewayClient,
  type WebEnv,
  type WebFetchHandler,
} from "./server/gateway.ts";

export { appDoor, gatewayClient };
export type { WebEnv };

const startFetch = createStartHandler(defaultStreamHandler);
const webHandler = createWebFetchHandler((request) => startFetch(request));

export default Hera.worker<WebEnv, WebFetchHandler>(webHandler, { service: "open-gbr-web" });
