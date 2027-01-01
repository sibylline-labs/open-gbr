import { defineDoor, defineDurableObject, defineService } from "@sibylline-labs/pragma";
import { DomainWorker, OrgTenant } from "@sibylline-labs/pragma/arch";
import { JourneyQuery } from "../../pragma.ts";

export default defineService("open-gbr-journey", {
  archetype: DomainWorker,
  tenant: OrgTenant,
  owns: {
    objects: [JourneyQuery],
    durableObjects: [
      defineDurableObject({ binding: "JourneyStore", className: "JourneyStore", jurisdiction: "us" }),
    ],
  },
  doors: {
    search: defineDoor({
      door: "srn:door:open-gbr-journey/search",
      entrypoint: "JourneyEntrypoint",
      accepts: ["srn:obj:journey/query#raw"],
      allowedCallers: ["open-gbr-gateway", "open-gbr-chat"],
    }),
  },
});
