import { WorkerEntrypoint } from "cloudflare:workers";
import * as Effect from "effect/Effect";
import {
  Hera,
  type HeraCtxShape,
  type HeraRpcInvokeMeta,
  type HeraRpcResult,
  type HttpRpcReply,
  type HttpRpcRequest,
} from "@sibylline-labs/hera";
import { doorRouter } from "@sibylline-labs/hera/v1";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import service from "../pragma.ts";
import { sourceForEnv, type JourneyEnv } from "./dataset.ts";
import { journeyRoutes, makeJourneyRoutes } from "./routes.ts";

export type { JourneyEnv } from "./dataset.ts";

export const searchDoor = defineDoor({
  door: "srn:door:open-gbr-journey/search",
  accepts: ["srn:obj:journey/query#raw"],
  open: { because: "public national rail fare and timetable search" },
});

const defaultRouter = doorRouter(searchDoor, journeyRoutes);
const routersByEnv = new WeakMap<JourneyEnv, ReturnType<typeof doorRouter>>();

function routerFor(env?: JourneyEnv) {
  if (!env || !(env.RDM_SNAPSHOT_R2 || env.RDM_SNAPSHOT_KV || env.TIMETABLE_R2)) return defaultRouter;
  const cached = routersByEnv.get(env);
  if (cached !== undefined) return cached;
  const created = doorRouter(searchDoor, [...makeJourneyRoutes(() => sourceForEnv(env)).routes]);
  routersByEnv.set(env, created);
  return created;
}

interface SearchCall {
  readonly request: Request;
  readonly heraCtx: Pick<HeraCtxShape, "requestId">;
}

const journey = Hera.createWorker<JourneyEnv>()(
  service,
  {
    search: ({ env }, { request, heraCtx }: SearchCall) => Effect.promise(() => routerFor(env)(request, { heraCtx })),
  },
  { singleTenant: { because: "The timetable and fares are public and the same for every caller." } },
);

const search = (env: JourneyEnv, call: SearchCall) => journey.dispatch("search", { env, org: null }, call);

/** What the gateway's service binding calls; pair it with `Hera.httpRpcClient`. */
export class JourneyEntrypoint extends WorkerEntrypoint<JourneyEnv> {
  handle(input: HttpRpcRequest, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<HttpRpcReply>> {
    return Hera.httpRpcMethod("handle", {
      service: service.name,
      handler: (request, { heraCtx }) => search(this.env, { request, heraCtx }),
    })(input, meta);
  }
}

export default Hera.worker(
  {
    fetch(request: Request, env: JourneyEnv, _ctx: { waitUntil(promise: Promise<unknown>): void }) {
      return Hera.publicRoute({
        name: "Journey.search",
        service: service.name,
        handler: ({ heraCtx }) => search(env, { request, heraCtx }),
      })(request);
    },
  },
  { service: service.name },
);
