import { defineClient, defineDoor, defineKey, defineService } from "@sibylline-labs/pragma";
import { IngestWorker } from "@sibylline-labs/pragma/arch";
import { DarwinEvent } from "../../pragma.ts";

export default defineService("open-gbr-darwin-ingest", {
  archetype: IngestWorker,
  owns: { objects: [DarwinEvent] },
  keys: [defineKey({ name: "RDM_DARWIN_API_KEY", category: "vendor" })],
  vendors: ["national-rail/service/darwin"],
  doors: {
    webhook: defineDoor({
      door: "srn:door:open-gbr-darwin-ingest/feed",
      exposure: "webhook",
      accepts: ["srn:obj:darwin/event#raw"],
    }),
  },
  clients: {
    events: defineClient({
      to: "srn:res:cloudflare/queue/rail-events",
      via: "queue:push",
    }),
  },
});
