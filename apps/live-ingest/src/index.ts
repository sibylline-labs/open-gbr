import { DurableObject } from "cloudflare:workers";
import { Hera, HeraError } from "@sibylline-labs/hera";
import { createEngineHost, isEnabled, type EngineHostEnv } from "./host.ts";
import { TimetableGateway, type TimetableBucket } from "./timetable-gateway.ts";

export { TimetableGateway };

declare global {
  namespace Cloudflare {
    // Types `ctx.exports`, through which the engine's container is handed the timetable gateway.
    interface GlobalProps {
      mainModule: typeof import("./index.ts");
    }
  }
}

const SERVICE = "open-gbr-live-ingest";
/** The marketplace gives one consumer group per product, and two engines would each get half of it. */
const ENGINE_NAME = "gb";

export interface LiveIngestEnv extends EngineHostEnv {
  /** @pragma:key srn:secret:open-gbr-live-ingest/RDM_KAFKA_DARWIN */
  readonly RDM_KAFKA_DARWIN?: string;
  /** @pragma:key srn:secret:open-gbr-live-ingest/RDM_KAFKA_TD */
  readonly RDM_KAFKA_TD?: string;
  /** @pragma:key srn:secret:open-gbr-live-ingest/RDM_KAFKA_TRUST */
  readonly RDM_KAFKA_TRUST?: string;
  /** @pragma:key srn:secret:open-gbr-live-ingest/NROD_STOMP */
  readonly NROD_STOMP?: string;
  /** The published timetable, read only. The engine reaches it through `TimetableGateway`. */
  readonly TIMETABLE_R2?: TimetableBucket;
  readonly ENGINE: DurableObjectNamespace<LiveEngine>;
}

/** Exists only because a container has to belong to a Durable Object. It stores nothing. */
export class LiveEngine extends DurableObject<LiveIngestEnv> {
  private readonly host = createEngineHost(this.ctx.container!, this.env, {
    ...(this.env.TIMETABLE_R2 && { timetable: () => this.ctx.exports.TimetableGateway({}) }),
  });

  override fetch(request: Request): Promise<Response> {
    return this.host.fetch(request);
  }

  keepAlive(): Promise<void> {
    return this.host.keepAlive();
  }
}

/** Placed in western Europe, near both the feeds and the people watching. */
const engineOf = (env: LiveIngestEnv) => env.ENGINE.getByName(ENGINE_NAME, { locationHint: "weur" });

export default Hera.worker(
  {
    async fetch(request: Request, env: LiveIngestEnv): Promise<Response> {
      const { pathname } = new URL(request.url);
      if (pathname === "/healthz") {
        return Response.json(
          { ok: true, service: SERVICE, enabled: isEnabled(env), engineBound: Boolean(env.ENGINE) },
          { headers: { "cache-control": "no-store" } },
        );
      }
      return pathname.startsWith("/v1/live/")
        ? engineOf(env).fetch(request)
        : HeraError.toResponse(HeraError.notFound());
    },
    async scheduled(_controller: ScheduledController, env: LiveIngestEnv): Promise<void> {
      await engineOf(env).keepAlive();
    },
  },
  { service: SERVICE },
);
