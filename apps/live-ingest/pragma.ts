import { defineDoor, defineDurableObject, defineKey, defineObject, defineService } from "@sibylline-labs/pragma";
import { IngestWorker } from "@sibylline-labs/pragma/arch";

export const LiveScopeQuery = defineObject({
  id: "srn:obj:live/scope-query",
  domain: "live",
  states: { raw: "entry" },
});

// @pragma-allow arch-ingest-must-queue: live positions are held in memory and never stored; a queue would bill for about 150 million messages a month
export default defineService("open-gbr-live-ingest", { // @pragma-allow arch-vendor-limit-exceeded: both suppliers carry the same rail feeds, and one engine has to merge them into one picture
  archetype: IngestWorker,
  owns: {
    objects: [LiveScopeQuery],
    durableObjects: [defineDurableObject({ binding: "ENGINE", className: "LiveEngine", jurisdiction: "global" })],
  },
  keys: [
    defineKey({ name: "RDM_KAFKA_DARWIN", category: "vendor" }),
    defineKey({ name: "RDM_KAFKA_TD", category: "vendor" }),
    defineKey({ name: "RDM_KAFKA_TRUST", category: "vendor" }),
    defineKey({ name: "NROD_STOMP", category: "vendor" }),
  ],
  vendors: ["rail-data-marketplace/service/kafka", "network-rail/service/stomp", "network-rail/service/reference-files"],
  doors: {
    live: defineDoor({
      door: "srn:door:open-gbr-live-ingest/live",
      accepts: ["srn:obj:live/scope-query#raw"],
      allowedCallers: ["open-gbr-gateway", "open-gbr-darwin-ingest", "open-gbr-chat"],
    }),
  },
});
