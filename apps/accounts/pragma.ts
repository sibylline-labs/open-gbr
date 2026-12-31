import {
  defineClient,
  defineDoor,
  defineDurableObject,
  defineKey,
  defineService,
  defineTenant,
} from "@sibylline-labs/pragma";
import { DomainWorker } from "@sibylline-labs/pragma/arch";
import { PassengerSession } from "../../pragma.ts";

/** One passenger is one tenant, and one vault. */
export const PassengerTenant = defineTenant("PassengerTenant", {
  keyPattern: "user:<ulid>",
  jurisdiction: "us",
  wrapper: "usNamespace",
});

export default defineService("open-gbr-accounts", {
  archetype: DomainWorker,
  tenant: PassengerTenant,
  owns: {
    objects: [PassengerSession],
    durableObjects: [
      defineDurableObject({ binding: "CEREMONY", className: "CeremonyDO", jurisdiction: "us" }),
      defineDurableObject({ binding: "IDENTITY", className: "IdentityDO", jurisdiction: "us" }),
      defineDurableObject({ binding: "VAULT", className: "PassengerVaultDO", jurisdiction: "us" }),
    ],
  },
  keys: [defineKey({ name: "OTP_PEPPER", category: "auth", custody: ["secret"] })],
  doors: {
    passenger: defineDoor({
      door: "srn:door:open-gbr-accounts/passenger",
      entrypoint: "AccountsEntrypoint",
      accepts: ["srn:obj:accounts/session#presented"],
      allowedCallers: ["open-gbr-gateway"],
    }),
  },
  clients: {
    mail: defineClient({ to: "srn:res:cloudflare/email", via: "https" }),
  },
});
