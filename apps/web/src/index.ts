import { Hera } from "@sibylline-labs/hera";
import { defineClient, defineDoor } from "@sibylline-labs/hera/v1/descriptors";

export interface WebEnv {
  readonly GATEWAY: Fetcher;
}

export const appDoor = defineDoor({
  door: "srn:door:open-gbr-web/app",
  accepts: ["srn:obj:journey/query#raw"],
  open: { because: "public UK national rail journey planner web application" },
});

export const gatewayClient = defineClient({
  to: "srn:door:open-gbr-gateway/api",
  in: ["srn:obj:journey/query#raw"],
});

export default Hera.worker<WebEnv, { fetch(req: Request, env: WebEnv): Response }>(
  {
    fetch(request, env) {
      const url = new URL(request.url);
      if (url.pathname === "/healthz") {
        return Response.json({ ok: true, service: "open-gbr-web", gatewayBound: Boolean(env.GATEWAY) });
      }
      return new Response("Open GBR — Taxpayer Rail Retail Reference (DFTO 069/25). See NOTICE.md.", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    },
  },
  { service: "open-gbr-web" },
);
