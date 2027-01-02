import { defineClient, defineDoor, defineKey, defineObject, defineService } from "@sibylline-labs/pragma";
import { IngestWorker } from "@sibylline-labs/pragma/arch";
import { DarwinEvent } from "../../pragma.ts";

export const DarwinBoardQuery = defineObject({
  id: "srn:obj:darwin/board-query",
  domain: "darwin",
  states: { raw: "entry" },
});

// @pragma-allow arch-ingress-forbidden: cron poll, queue consumer and service-binding board Worker with no HTTP webhook; workersDev and previewUrls are false
export default defineService("open-gbr-darwin-ingest", {
  archetype: IngestWorker,
  owns: { objects: [DarwinEvent, DarwinBoardQuery] },
  keys: [defineKey({ name: "RDM_DARWIN_API_KEY", category: "vendor" })],
  vendors: ["national-rail/service/darwin"],
  doors: {
    poll: defineDoor({
      door: "srn:door:open-gbr-darwin-ingest/poll",
      exposure: "cron",
      accepts: ["srn:obj:darwin/event#raw"],
    }),
    board: defineDoor({
      door: "srn:door:open-gbr-darwin-ingest/board",
      entrypoint: "DarwinEntrypoint",
      accepts: ["srn:obj:darwin/board-query#raw"],
      allowedCallers: ["open-gbr-gateway", "open-gbr-chat"],
    }),
    delays: defineDoor({
      door: "srn:door:open-gbr-darwin-ingest/delays",
      exposure: "queue",
      accepts: ["srn:obj:darwin/event#recorded"],
    }),
  },
  clients: {
    events: defineClient({
      to: "srn:res:cloudflare/queue/rail-events",
      via: "queue:push",
    }),
    // @pragma-allow arch-ingest-must-queue: the board door is a read-through for a waiting caller, so the live snapshot cannot arrive by queue
    live: defineClient({
      to: "srn:door:open-gbr-live-ingest/live",
      via: "binding",
    }),
    // @pragma-allow arch-ingest-must-queue: rail-events queue consumer dispatches Delay Repay claims asynchronously after queue decoupling
    delayRepay: defineClient({
      to: "srn:door:open-gbr-tis/delay-repay",
      via: "binding",
      entrypoint: "TisDelayRepayEntrypoint",
    }),
  },
});
