import { defineEstate, defineObject } from "@sibylline-labs/pragma";
import { ArchPropertyPack } from "@sibylline-labs/pragma/arch";
import { FinancePropertyPack } from "@sibylline-labs/pragma/finance";

export const JourneyQuery = defineObject({
  id: "srn:obj:journey/query",
  domain: "journey",
  states: { raw: "entry", priced: "minted" },
});

export const RailTicket = defineObject({
  id: "srn:obj:tis/ticket",
  domain: "tis",
  states: { quoted: "entry", issued: "minted" },
});

export const SpendMandate = defineObject({
  id: "srn:obj:tis/mandate",
  domain: "tis",
  states: { presented: "entry", verified: "minted" },
});

export const DarwinEvent = defineObject({
  id: "srn:obj:darwin/event",
  domain: "darwin",
  states: { raw: "entry", recorded: "minted" },
});

export const PassengerSession = defineObject({
  id: "srn:obj:accounts/session",
  domain: "accounts",
  states: { presented: "entry", verified: "minted" },
});

export const ClientApp = defineObject({
  id: "srn:obj:clients/app",
  domain: "clients",
  states: { presented: "entry", active: "minted" },
});

/** What an app calls the public API with. Only the gateway makes one `verified`, by checking its signature. */
export const AccessToken = defineObject({
  id: "srn:obj:clients/access-token",
  domain: "clients",
  states: { presented: "entry", verified: "minted" },
});

/** Whoever runs the site, acting on an app. Only the gateway makes one `verified`, by comparing a secret. */
export const Operator = defineObject({
  id: "srn:obj:clients/operator",
  domain: "clients",
  states: { presented: "entry", verified: "minted" },
});

/** A purchase or claim an app asked for. It is spent once, by the passenger it was opened for. */
export const CheckoutIntent = defineObject({
  id: "srn:obj:clients/checkout-intent",
  domain: "clients",
  states: { presented: "entry", spent: "minted" },
});

/** A public signature on the Open GBR open letter, verified once by email code and stored by salted hash only. */
export const OpenLetterSignature = defineObject({
  id: "srn:obj:campaign/signature",
  domain: "campaign",
  states: { presented: "entry", verified: "minted" },
});

/** A UK postcode lookup against the official Parliament Members API. */
export const MpLookupQuery = defineObject({
  id: "srn:obj:campaign/mp-query",
  domain: "campaign",
  states: { raw: "entry", resolved: "minted" },
});

/** One question to the concierge, with what the gateway knows of who asks. */
export const ChatTurn = defineObject({
  id: "srn:obj:chat/turn",
  domain: "chat",
  states: { raw: "entry", reserved: "minted" },
});

/** An offer to buy or claim that the passenger may sign in their own browser. The concierge cannot act on one. */
export const MandateActionProposal = defineObject({
  id: "srn:obj:chat/action-proposal",
  domain: "chat",
  states: { drafted: "entry", proposed: "minted" },
});

export default defineEstate({
  name: "open-gbr",
  packs: [ArchPropertyPack, FinancePropertyPack],
});
