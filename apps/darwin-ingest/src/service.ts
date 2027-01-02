/** The Worker's three doors and three clients, wired from `pragma.ts`. */
import * as Effect from "effect/Effect";
import { Hera, type HeraRpcClient } from "@sibylline-labs/hera";
import { queueDoor } from "@sibylline-labs/hera/v1";
import { defineClient } from "@sibylline-labs/hera/v1/descriptors";
import type { R2BinaryBucketLike } from "@open-gbr/rail-core";
import service from "../pragma.ts";
import type { TisDelayRepayBinding } from "../../tis/src/contract.ts";
import { type BoardQuery, DarwinDelayEvent } from "./contract.ts";
import { type DarwinLogger, delaysDoorSpec, POLLED_STATIONS, publishDelays, settleDelay } from "./events.ts";
import { FIXTURE_CRS } from "./fixture.ts";
import type { LiveIngestBinding } from "./live.ts";
import { type BoardSource, makeBoardSource } from "./source.ts";

export interface DarwinIngestEnv {
  /** @pragma:key srn:secret:open-gbr-darwin-ingest/RDM_DARWIN_API_KEY */
  readonly RDM_DARWIN_API_KEY?: string;
  /**
   * The same value `open-gbr-tis` holds. Without it, Delay Repay events cannot be attested to TIS.
   * @pragma:key srn:secret:open-gbr-darwin-ingest/TIS_ATTESTATION_KEY
   */
  readonly TIS_ATTESTATION_KEY?: string;
  /** Published timetable, so boards are real when no Darwin key is set. */
  readonly TIMETABLE_R2?: R2BinaryBucketLike;
  /** Live Network Rail running over that timetable. */
  readonly LIVE_INGEST?: LiveIngestBinding;
  readonly RAIL_EVENTS: Queue;
  readonly TIS?: TisDelayRepayBinding;
}

export const delayRepayClient = defineClient({
  to: "srn:door:open-gbr-tis/delay-repay",
  in: ["srn:obj:darwin/event#recorded"],
});

/** The bindings behind `clients` in `pragma.ts`. An optional one that is not bound is `undefined`. */
const darwinClients = {
  events: (env: DarwinIngestEnv) => env.RAIL_EVENTS,
  live: (env: DarwinIngestEnv) => env.LIVE_INGEST,
  delayRepay: (env: DarwinIngestEnv): HeraRpcClient<TisDelayRepayBinding> | undefined =>
    env.TIS && Hera.rpcClient(env.TIS, { service: "tis" }),
};

const sources = new WeakMap<DarwinIngestEnv, BoardSource>();
/** One source per environment object, so its board cache outlives a single request. */
function sourceFor(env: DarwinIngestEnv, live: LiveIngestBinding | undefined): BoardSource {
  const existing = sources.get(env);
  if (existing !== undefined) return existing;
  const { LIVE_INGEST: _, ...settings } = env;
  const source = makeBoardSource({ ...settings, ...(live && { LIVE_INGEST: live }) });
  sources.set(env, source);
  return source;
}

export const makeDarwin = (log: DarwinLogger) =>
  Hera.createWorker<DarwinIngestEnv>()(
    service,
    {
      board: ({ env, clients }, query: BoardQuery) => sourceFor(env, clients.live)(query),
      poll: ({ env, clients }) => {
        const stations = env.RDM_DARWIN_API_KEY || env.TIMETABLE_R2 ? POLLED_STATIONS : [FIXTURE_CRS];
        return Effect.map(
          publishDelays(stations, sourceFor(env, clients.live), clients.events, log),
          (result) => ({ ...result, stations: stations.length }),
        );
      },
      delays: ({ env, clients }, event: DarwinDelayEvent) =>
        settleDelay(event, clients.delayRepay, env.TIS_ATTESTATION_KEY, log),
    },
    { clients: darwinClients, singleTenant: { because: "Train times and delays are national and public." } },
  );
type Darwin = ReturnType<typeof makeDarwin>;

/** Consumes `rail-events`. A message whose settlement fails is redelivered. */
export const makeDelaysDoor = (darwin: Darwin) =>
  queueDoor<typeof delaysDoorSpec, typeof DarwinDelayEvent, DarwinIngestEnv>({
    door: delaysDoorSpec,
    service: service.name,
    decode: DarwinDelayEvent,
    // The Worker takes no org and is given none, so that refusal cannot happen.
    handle: ({ body }, env) =>
      darwin.dispatch("delays", { env, org: null }, body).pipe(Effect.catchTag("TenantIdentityError", Effect.die)),
  });
