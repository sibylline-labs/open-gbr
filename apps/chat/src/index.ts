/**
 * `open-gbr-chat`: answers passengers' questions from nine tools that only read.
 * Has one binding entrypoint reachable only from `open-gbr-gateway`, and answers 404 to any direct HTTP request.
 */
import { Hera } from "@sibylline-labs/hera";
import { WorkerEntrypoint } from "cloudflare:workers";
import service from "../pragma.ts";
import { clients } from "./clients.ts";
import { CHAT_PATH, ChatTurnInput } from "./contract.ts";
import { type ChatEnv, SERVICE } from "./env.ts";
import { onDefect } from "./rpc.ts";
import { answerTurn } from "./turn.ts";

export { ChatBudgetDO } from "./budget-do.ts";

/** Twenty messages of 2,000 characters, at three bytes each, and the passenger's context. */
const MAX_TURN_BYTES = 131_072;

const chat = Hera.createWorker<ChatEnv>()(
  service,
  { concierge: answerTurn },
  { clients, singleTenant: { because: "Rail data is the same for everyone. The gateway says whose conversation it is." } },
);

const concierge = (env: ChatEnv) =>
  Hera.publicRoute({
    name: "Chat.stream",
    method: "POST",
    path: CHAT_PATH,
    service: SERVICE,
    body: ChatTurnInput,
    maxBodyBytes: MAX_TURN_BYTES,
    onDefect: ({ defect_name }) => onDefect({ operation: "stream", defect_name }),
    handler: ({ body }) => chat.dispatch("concierge", { env, org: null }, body),
  });

/** `srn:door:open-gbr-chat/concierge`. HTTP, because a stream of events cannot travel over Hera's RPC. */
export class ChatEntrypoint extends WorkerEntrypoint<ChatEnv> {
  override fetch(request: Request): Promise<Response> {
    return concierge(this.env)(request);
  }
}

export default Hera.worker(
  {
    fetch: () =>
      Response.json({ service: SERVICE, notice: "Reach open-gbr-chat over its binding." }, { status: 404 }),
  },
  { service: SERVICE },
);
