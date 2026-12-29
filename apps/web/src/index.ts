/**
 * Public BFF worker module exports for `open-gbr-web`.
 * Keeps the Pragma 2.0 door/client descriptors and `/healthz` + `/api/*` BFF seam importable
 * cleanly across Workers and unit tests.
 */

import { Hera } from "@sibylline-labs/hera";
import {
  appDoor,
  createWebFetchHandler,
  gatewayClient,
  type WebEnv,
  type WebFetchHandler,
} from "./server/gateway.ts";

export { appDoor, createWebFetchHandler, gatewayClient };
export type { WebEnv };

const fallbackHandler = createWebFetchHandler(
  () =>
    new Response(
      "Open GBR — Taxpayer Rail Retail Reference (DFTO 069/25). Run via TanStack Start / Vite.",
      {
        headers: { "content-type": "text/plain; charset=utf-8" },
      },
    ),
);

export default Hera.worker<WebEnv, WebFetchHandler>(fallbackHandler, { service: "open-gbr-web" });
