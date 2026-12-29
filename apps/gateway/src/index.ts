import { Hera } from "@sibylline-labs/hera";
import type { DarwinBoardBinding } from "@open-gbr/darwin-ingest/contract";
import { makeDepartureRoutes } from "./departures.ts";
import { defineClient, defineDoor, defineTransition } from "@sibylline-labs/hera/v1/descriptors";

export interface GatewayEnv {
  /** @pragma:key srn:secret:open-gbr-gateway/SESSION_SIGNING_KEY */
  readonly SESSION_SIGNING_KEY: string;
  readonly DARWIN: DarwinBoardBinding;
  readonly JOURNEY: Fetcher;
  readonly TIS: Fetcher;
}

/** @pragma:obj srn:obj:journey/query#raw (entry) */
export type RawJourneyQuery = unknown;

/** @pragma:obj srn:obj:tis/mandate#presented (entry) */
export type PresentedMandate = unknown;

/** @pragma:obj srn:obj:tis/mandate#verified (minted: open-gbr-gateway) */
export interface VerifiedMandate {
  readonly mandateId: string;
  readonly maxPence: number;
}

export const apiDoor = defineDoor({
  door: "srn:door:open-gbr-gateway/api",
  accepts: ["srn:obj:journey/query#raw", "srn:obj:tis/mandate#presented", "srn:obj:darwin/board-query#raw"],
  open: { because: "public national rail timetable search, live departures and mandate submission entrypoint" },
});

export const verifyMandate = defineTransition({
  name: "verify-mandate",
  from: ["srn:obj:tis/mandate#presented"],
  to: "srn:obj:tis/mandate#verified",
  anchor: { srn: "srn:secret:open-gbr-gateway/SESSION_SIGNING_KEY" },
});

export const journeyClient = defineClient({
  to: "srn:door:open-gbr-journey/search",
  in: ["srn:obj:journey/query#raw"],
});

export const tisClient = defineClient({
  to: "srn:door:open-gbr-tis/issue",
  in: ["srn:obj:tis/mandate#verified"],
});

export default Hera.worker<GatewayEnv, { fetch(req: Request, env: GatewayEnv): Response | Promise<Response> }>(
  {
    fetch(request, env) {
      const url = new URL(request.url);
      if (url.pathname === "/healthz") {
        return Response.json({
          ok: true,
          service: "open-gbr-gateway",
          signingConfigured: Boolean(env.SESSION_SIGNING_KEY),
          darwinBound: Boolean(env.DARWIN),
          journeyBound: Boolean(env.JOURNEY),
          tisBound: Boolean(env.TIS),
        });
      }
      if (url.pathname.startsWith("/v1/stations/")) {
        return makeDepartureRoutes(() => env.DARWIN)(request);
      }
      return Response.json(
        {
          service: "open-gbr-gateway",
          notice: "Open GBR reference gateway (DFTO 069/25). See NOTICE.md.",
        },
        { status: 404 },
      );
    },
  },
  { service: "open-gbr-gateway" },
);
