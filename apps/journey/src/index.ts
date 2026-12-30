import { WorkerEntrypoint } from "cloudflare:workers";
import {
  Hera,
  type HeraRpcInvokeMeta,
  type HeraRpcResult,
  type HttpRpcReply,
  type HttpRpcRequest,
} from "@sibylline-labs/hera";
import { doorRouter } from "@sibylline-labs/hera/v1";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import { sourceForEnv, type JourneyEnv } from "./dataset.ts";
import { journeyRoutes, makeJourneyRoutes } from "./routes.ts";

export type { JourneyEnv } from "./dataset.ts";

export const searchDoor = defineDoor({
  door: "srn:door:open-gbr-journey/search",
  accepts: ["srn:obj:journey/query#raw"],
  open: { because: "public national rail fare and timetable search" },
});

const defaultRouter = doorRouter(searchDoor, journeyRoutes);

const defaultHandleMethod = Hera.httpRpcMethod("handle", {
  service: "open-gbr-journey",
  router: Hera.router(journeyRoutes),
});

const routersByEnv = new WeakMap<JourneyEnv, ReturnType<typeof doorRouter>>();
const rpcMethodsByEnv = new WeakMap<JourneyEnv, ReturnType<typeof Hera.httpRpcMethod>>();

function hasLiveSnapshotBinding(env?: JourneyEnv): env is JourneyEnv {
  return Boolean(env && (env.RDM_SNAPSHOT_R2 || env.RDM_SNAPSHOT_KV || env.TIMETABLE_R2));
}

function routerFor(env?: JourneyEnv) {
  if (!hasLiveSnapshotBinding(env)) return defaultRouter;
  const cached = routersByEnv.get(env);
  if (cached !== undefined) return cached;
  const routes = [...makeJourneyRoutes(() => sourceForEnv(env)).routes];
  const created = doorRouter(searchDoor, routes);
  routersByEnv.set(env, created);
  return created;
}

function rpcMethodFor(env?: JourneyEnv) {
  if (!hasLiveSnapshotBinding(env)) return defaultHandleMethod;
  const cached = rpcMethodsByEnv.get(env);
  if (cached !== undefined) return cached;
  const routes = [...makeJourneyRoutes(() => sourceForEnv(env)).routes];
  const created = Hera.httpRpcMethod("handle", {
    service: "open-gbr-journey",
    router: Hera.router(routes),
  });
  rpcMethodsByEnv.set(env, created);
  return created;
}

/** What the gateway's service binding calls; pair it with `Hera.httpRpcClient`. */
export class JourneyEntrypoint extends WorkerEntrypoint<JourneyEnv> {
  handle(input: HttpRpcRequest, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<HttpRpcReply>> {
    return rpcMethodFor(this.env)(input, meta);
  }
}

export default Hera.worker(
  {
    fetch(request: Request, env: JourneyEnv, _ctx: { waitUntil(promise: Promise<unknown>): void }) {
      return routerFor(env)(request);
    },
  },
  { service: "open-gbr-journey" },
);
