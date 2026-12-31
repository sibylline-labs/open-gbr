import {
  defineClient,
  defineDoor,
  defineDurableObject,
  defineKey,
  defineService,
  defineTenant,
} from "@sibylline-labs/pragma";
import { DomainWorker } from "@sibylline-labs/pragma/arch";
import { CheckoutIntent, ClientApp } from "../../pragma.ts";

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
    objects: [ClientApp, CheckoutIntent],
    durableObjects: [
      defineDurableObject({ binding: "REGISTRY", className: "ClientRegistryDO", jurisdiction: "eu" }),
      defineDurableObject({ binding: "GRANTS", className: "OAuthGrantsDO", jurisdiction: "eu" }),
      defineDurableObject({ binding: "INTENTS", className: "CheckoutIntentDO", jurisdiction: "eu" }),
    ],
  },
  keys: [
    defineKey({ name: "OTP_PEPPER", category: "auth", custody: ["secret"] }),
    defineKey({ name: "OAUTH_JWT_SIGNING_KEY", category: "signing", custody: ["secret"] }),
    defineKey({ name: "GITHUB_OAUTH_CLIENT_ID", category: "auth" }),
    defineKey({ name: "GITHUB_OAUTH_CLIENT_SECRET", category: "auth", custody: ["secret"] }),
  ],
  doors: {
    registry: defineDoor({
      door: "srn:door:open-gbr-clients/registry",
      exposure: "binding",
      entrypoint: "ClientsEntrypoint",
      accepts: ["srn:obj:clients/app#presented", "srn:obj:clients/checkout-intent#presented", "srn:obj:clients/operator#verified"],
      allowedCallers: ["open-gbr-gateway"],
      open: {
        because: "a browser's preflight carries no token, so the gateway asks whether an origin is registered before it knows the caller",
      },
    }),
  },
  clients: {
    mail: defineClient({ to: "srn:res:cloudflare/email", via: "https" }),
    github: defineClient({ to: "srn:res:github/oauth", via: "https" }),
    keySets: defineClient({ to: "srn:res:workload-oidc/jwks", via: "https" }),
  },
});
