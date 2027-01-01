import { defineClient, defineDoor, defineService } from "@sibylline-labs/pragma";
import { Bff } from "@sibylline-labs/pragma/arch";

export default defineService("open-gbr-web", {
  archetype: Bff,
  doors: {
    app: defineDoor({
      door: "srn:door:open-gbr-web/app",
      exposure: "public",
      accepts: [
        "srn:obj:journey/query#raw",
        "srn:obj:accounts/session#presented",
        "srn:obj:campaign/mp-query#raw",
        "srn:obj:campaign/signature#presented",
        "srn:obj:chat/turn#raw",
      ],
    }),
  },
  clients: {
    gateway: defineClient({
      to: "srn:door:open-gbr-gateway/internal",
      via: "binding",
      entrypoint: "InternalGatewayEntrypoint",
    }),
  },
});
