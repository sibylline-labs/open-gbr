import { defineDoor, defineDurableObject, defineService, defineTenant } from "@sibylline-labs/pragma";
import { DomainWorker } from "@sibylline-labs/pragma/arch";
import { ClientApp } from "../../pragma.ts";

/** One app that calls the public API is one tenant, kept in the EU as its builder's contact details will be. */
export const ClientTenant = defineTenant("ClientTenant", {
  keyPattern: "client:<ulid>",
  jurisdiction: "eu",
  wrapper: "withJurisdiction",
});

export default defineService("open-gbr-clients", {
  archetype: DomainWorker,
  tenant: ClientTenant,
  owns: {
    objects: [ClientApp],
    durableObjects: [
      defineDurableObject({ binding: "REGISTRY", className: "ClientRegistryDO", jurisdiction: "eu" }),
      defineDurableObject({ binding: "GRANTS", className: "OAuthGrantsDO", jurisdiction: "eu" }),
      defineDurableObject({ binding: "INTENTS", className: "CheckoutIntentDO", jurisdiction: "eu" }),
    ],
  },
  doors: {
    registry: defineDoor({
      door: "srn:door:open-gbr-clients/registry",
      exposure: "binding",
      entrypoint: "ClientsEntrypoint",
      accepts: ["srn:obj:clients/app#presented"],
      allowedCallers: ["open-gbr-gateway"],
      open: {
        because: "a browser's preflight carries no token, so the gateway asks whether an origin is registered before it knows the caller",
      },
    }),
  },
});
