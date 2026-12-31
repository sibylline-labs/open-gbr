import { WorkerEntrypoint } from "cloudflare:workers";
import { Hera, HeraError, type HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import type { R2BinaryBucketLike } from "@open-gbr/rail-core";
import type { TisDelayRepayBinding } from "../../tis/src/contract.ts";
import { BoardQuery, type DarwinBoardBinding } from "./contract.ts";
import { makeDelaysDoor, makeLogger, POLLED_STATIONS, publishDelays } from "./events.ts";
import { FIXTURE_CRS } from "./fixture.ts";
import type { LiveIngestBinding } from "./live.ts";
import { type BoardSource, makeBoardSource } from "./source.ts";

const SERVICE = "open-gbr-darwin-ingest";

export interface DarwinIngestEnv {
  /** @pragma:key srn:secret:open-gbr-darwin-ingest/RDM_DARWIN_API_KEY */
  readonly RDM_DARWIN_API_KEY?: string;
  /** Published timetable, so boards are real when no Darwin key is set. */
  readonly TIMETABLE_R2?: R2BinaryBucketLike;
  /** Live Network Rail running over that timetable. */
  readonly LIVE_INGEST?: LiveIngestBinding;
  readonly RAIL_EVENTS: Queue;
  readonly TIS?: TisDelayRepayBinding;
}

/** @pragma:obj srn:obj:darwin/board-query#raw (entry) */
export type RawBoardQuery = BoardQuery;

export const boardDoor = defineDoor({
  door: "srn:door:open-gbr-darwin-ingest/board",
  accepts: ["srn:obj:darwin/board-query#raw"],
  open: { because: "read-only public train times, reachable only over the gateway's service binding" },
});

const sources = new WeakMap<DarwinIngestEnv, BoardSource>();
/** One source per environment object, so its board cache outlives a single request. */
function sourceFor(env: DarwinIngestEnv): BoardSource {
  const existing = sources.get(env);
  if (existing !== undefined) return existing;
  const source = makeBoardSource(env);
  sources.set(env, source);
  return source;
}

export class DarwinEntrypoint extends WorkerEntrypoint<DarwinIngestEnv> implements DarwinBoardBinding {
  board(query: BoardQuery, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({
      name: "board",
      service: SERVICE,
      input: BoardQuery,
      handler: (input) => sourceFor(this.env)(input),
    })(query, meta);
  }
}

const logger = makeLogger();
const delaysDoor = makeDelaysDoor(logger);

export default Hera.worker(
  {
    fetch(request: Request, env: DarwinIngestEnv): Response {
      if (new URL(request.url).pathname === "/healthz") {
        return Response.json({
          ok: true,
          service: SERVICE,
          darwinConfigured: Boolean(env.RDM_DARWIN_API_KEY),
          timetableBound: Boolean(env.TIMETABLE_R2),
          liveBound: Boolean(env.LIVE_INGEST),
          queueBound: Boolean(env.RAIL_EVENTS),
          tisBound: Boolean(env.TIS),
        });
      }
      return HeraError.toResponse(HeraError.notFound());
    },
    async scheduled(_controller: ScheduledController, env: DarwinIngestEnv): Promise<void> {
      const stations = env.RDM_DARWIN_API_KEY || env.TIMETABLE_R2 ? POLLED_STATIONS : [FIXTURE_CRS];
      const result = await Hera.rpcMethod({
        name: "poll",
        service: SERVICE,
        handler: () => publishDelays(stations, sourceFor(env), env.RAIL_EVENTS, logger),
      })();
      if (!result.ok || result.value.failed === stations.length) {
        throw HeraError.serviceUnavailable("Darwin poll failed for every station");
      }
    },
    queue: (batch: MessageBatch, env: DarwinIngestEnv) => delaysDoor(batch, env),
  },
  { service: SERVICE },
);
