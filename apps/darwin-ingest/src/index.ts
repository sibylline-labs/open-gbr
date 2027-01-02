import { WorkerEntrypoint } from "cloudflare:workers";
import { Hera, HeraError, type HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import service from "../pragma.ts";
import { isAttestationKeyConfigured } from "../../tis/src/attestation.ts";
import { BoardQuery, type DarwinBoardBinding } from "./contract.ts";
import { makeLogger } from "./events.ts";
import { type DarwinIngestEnv, makeDarwin, makeDelaysDoor } from "./service.ts";

export type { DarwinIngestEnv } from "./service.ts";

/** @pragma:obj srn:obj:darwin/board-query#raw (entry) */
export type RawBoardQuery = BoardQuery;

export const boardDoor = defineDoor({
  door: "srn:door:open-gbr-darwin-ingest/board",
  accepts: ["srn:obj:darwin/board-query#raw"],
  open: { because: "read-only public train times, reachable only over a service binding" },
});

const darwin = makeDarwin(makeLogger());
const delaysDoor = makeDelaysDoor(darwin);

export class DarwinEntrypoint extends WorkerEntrypoint<DarwinIngestEnv> implements DarwinBoardBinding {
  board(query: BoardQuery, meta?: HeraRpcInvokeMeta) {
    return Hera.rpcMethod({
      name: "board",
      service: service.name,
      input: BoardQuery,
      handler: (input) => darwin.dispatch("board", { env: this.env, org: null }, input),
    })(query, meta);
  }
}

export default Hera.worker(
  {
    fetch(request: Request, env: DarwinIngestEnv): Response {
      if (new URL(request.url).pathname === "/healthz") {
        return Response.json({
          ok: true,
          service: service.name,
          darwinConfigured: Boolean(env.RDM_DARWIN_API_KEY),
          attestationConfigured: isAttestationKeyConfigured(env.TIS_ATTESTATION_KEY),
          timetableBound: Boolean(env.TIMETABLE_R2),
          liveBound: Boolean(env.LIVE_INGEST),
          queueBound: Boolean(env.RAIL_EVENTS),
          tisBound: Boolean(env.TIS),
        });
      }
      return HeraError.toResponse(HeraError.notFound());
    },
    async scheduled(_controller: ScheduledController, env: DarwinIngestEnv): Promise<void> {
      const result = await Hera.rpcMethod({
        name: "poll",
        service: service.name,
        handler: () => darwin.dispatch("poll", { env, org: null }),
      })();
      if (!result.ok || result.value.failed === result.value.stations) {
        throw HeraError.serviceUnavailable("Darwin poll failed for every station");
      }
    },
    queue: (batch: MessageBatch, env: DarwinIngestEnv) => delaysDoor(batch, env),
  },
  { service: service.name },
);
