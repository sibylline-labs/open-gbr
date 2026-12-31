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

/** One passenger is one tenant, and one vault, kept in the EU. */
export const PassengerTenant = defineTenant("PassengerTenant", {
  keyPattern: "user:<ulid>",
  jurisdiction: "eu",
  wrapper: "euNamespace",
});

export default defineService("open-gbr-accounts", {
  archetype: DomainWorker,
  tenant: PassengerTenant,
  owns: {
    objects: [PassengerSession],
    durableObjects: [
      defineDurableObject({ binding: "CEREMONY", className: "CeremonyDO", jurisdiction: "eu" }),
      defineDurableObject({ binding: "IDENTITY", className: "IdentityDO", jurisdiction: "eu" }),
      defineDurableObject({ binding: "VAULT", className: "PassengerVaultDO", jurisdiction: "eu" }),
    ],
  },
  keys: [defineKey({ name: "OTP_PEPPER", category: "auth", custody: ["secret"] })],
  doors: {
    passenger: defineDoor({
      door: "srn:door:open-gbr-accounts/passenger",
      exposure: "binding",
      entrypoint: "AccountsEntrypoint",
      accepts: ["srn:obj:accounts/session#presented", "srn:obj:clients/access-token#verified"],
      allowedCallers: ["open-gbr-gateway"],
      open: {
        because: "a passenger who is signing in has no session yet, and every other call carries a credential the vault checks, or an access token the gateway has checked",
      },
    }),
  },
  clients: {
    mail: defineClient({ to: "srn:res:cloudflare/email", via: "https" }),
  },
});
