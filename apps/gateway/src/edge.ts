import { type HeraRouter, resolveRequestId } from "@sibylline-labs/hera";

/** Serves a public router. An outside caller never picks the request id that logs carry. */
export const serveAtEdge =
  (router: HeraRouter) =>
  (request: Request, requestId = resolveRequestId(request, undefined, "external")): Promise<Response> =>
    router(request, { heraCtx: { requestId } });
