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
import { journeyRoutes } from "./routes.ts";

export const searchDoor = defineDoor({
  door: "srn:door:open-gbr-journey/search",
  accepts: ["srn:obj:journey/query#raw"],
  open: { because: "public national rail fare and timetable search" },
});

const router = doorRouter(searchDoor, journeyRoutes);

const handleMethod = Hera.httpRpcMethod("handle", {
  service: "open-gbr-journey",
  router: Hera.router(journeyRoutes),
});

/** What the gateway's service binding calls; pair it with `Hera.httpRpcClient`. */
export class JourneyEntrypoint extends WorkerEntrypoint {
  handle(input: HttpRpcRequest, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<HttpRpcReply>> {
    return handleMethod(input, meta);
  }
}

export default Hera.worker(
  {
    fetch(request: Request) {
      return router(request);
    },
  },
  { service: "open-gbr-journey" },
);
