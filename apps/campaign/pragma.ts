import {
  defineClient,
  defineDoor,
  defineDurableObject,
  defineKey,
  defineService,
  defineTenant,
} from "@sibylline-labs/pragma";
import { DomainWorker } from "@sibylline-labs/pragma/arch";
import { MpLookupQuery, OpenLetterSignature } from "../../pragma.ts";

/** One public campaign ledger, kept in the EU under UK GDPR. */
export const CampaignTenant = defineTenant("CampaignTenant", {
  keyPattern: "campaign:<slug>",
  jurisdiction: "eu",
  wrapper: "euNamespace",
});

export default defineService("open-gbr-campaign", {
  archetype: DomainWorker,
  tenant: CampaignTenant,
  owns: {
    objects: [OpenLetterSignature, MpLookupQuery],
    durableObjects: [
      defineDurableObject({ binding: "OPEN_LETTER", className: "OpenLetterDO", jurisdiction: "eu" }),
    ],
  },
  keys: [defineKey({ name: "OTP_PEPPER", category: "auth", custody: ["secret"] })],
  doors: {
    campaign: defineDoor({
      door: "srn:door:open-gbr-campaign/campaign",
      exposure: "binding",
      entrypoint: "CampaignEntrypoint",
      accepts: ["srn:obj:campaign/mp-query#raw", "srn:obj:campaign/signature#presented"],
      allowedCallers: ["open-gbr-gateway"],
      open: {
        because: "any UK resident may look up their MP, read public signatories, or verify an email code to sign or write to their MP",
      },
    }),
  },
  clients: {
    mail: defineClient({ to: "srn:res:cloudflare/email", via: "https" }),
    parliament: defineClient({ to: "srn:res:uk-parliament/members-api", via: "https" }),
  },
});
