import { Hera } from "@sibylline-labs/hera";
import { defineClient, defineDoor } from "@sibylline-labs/hera/v1/descriptors";

export interface DarwinIngestEnv {
  /** @pragma:key srn:secret:open-gbr-darwin-ingest/RDM_DARWIN_API_KEY */
  readonly RDM_DARWIN_API_KEY: string;
  readonly RAIL_EVENTS: Queue;
}

/** @pragma:obj srn:obj:darwin/event#raw (entry) */
export type RawDarwinEvent = unknown;

export const darwinFeedDoor = defineDoor({
  door: "srn:door:open-gbr-darwin-ingest/feed",
  exposure: "webhook",
  accepts: ["srn:obj:darwin/event#raw"],
  open: { because: "ingest webhook authenticated via RDM subscription token before queueing" },
});

export const darwinFeedClient = defineClient({
  to: "srn:res:national-rail/service/darwin",
  via: "https",
});

export const railEventsClient = defineClient({
  to: "srn:res:cloudflare/queue/rail-events",
  via: "queue:push",
});

export default Hera.worker<DarwinIngestEnv, { fetch(req: Request, env: DarwinIngestEnv): Response }>(
  {
    fetch(request, env) {
      const url = new URL(request.url);
      if (url.pathname === "/healthz") {
        return Response.json({
          ok: true,
          service: "open-gbr-darwin-ingest",
          darwinConfigured: Boolean(env.RDM_DARWIN_API_KEY),
          queueBound: Boolean(env.RAIL_EVENTS),
        });
      }
      return Response.json({ ok: true, service: "open-gbr-darwin-ingest" });
    },
  },
  { service: "open-gbr-darwin-ingest" },
);
