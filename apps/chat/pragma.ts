import {
  defineClient,
  defineDoor,
  defineDurableObject,
  defineKey,
  defineService,
  defineTenant,
} from "@sibylline-labs/pragma";
import { DomainWorker } from "@sibylline-labs/pragma/arch";
import { ChatTurn, MandateActionProposal } from "../../pragma.ts";

/** One ledger of what the concierge has spent, kept in the EU under UK GDPR. */
export const ChatTenant = defineTenant("ChatTenant", {
  keyPattern: "chat-budget:<scope>",
  jurisdiction: "eu",
  wrapper: "euNamespace",
});

export default defineService("open-gbr-chat", {
  archetype: DomainWorker,
  tenant: ChatTenant,
  owns: {
    objects: [ChatTurn, MandateActionProposal],
    durableObjects: [
      defineDurableObject({ binding: "CHAT_BUDGET", className: "ChatBudgetDO", jurisdiction: "eu" }),
    ],
  },
  keys: [defineKey({ name: "CHAT_LLM_API_KEY", category: "vendor", custody: ["secret"] })],
  doors: {
    concierge: defineDoor({
      door: "srn:door:open-gbr-chat/concierge",
      exposure: "binding",
      entrypoint: "ChatEntrypoint",
      accepts: ["srn:obj:chat/turn#raw"],
      allowedCallers: ["open-gbr-gateway"],
      open: {
        because: "anyone planning a journey may ask the concierge without an account, and it can only read public rail data",
      },
    }),
  },
  clients: {
    journey: defineClient({
      to: "srn:door:open-gbr-journey/search",
      via: "binding",
      entrypoint: "JourneyEntrypoint",
    }),
    darwin: defineClient({
      to: "srn:door:open-gbr-darwin-ingest/board",
      via: "binding",
      entrypoint: "DarwinEntrypoint",
    }),
    live: defineClient({ to: "srn:door:open-gbr-live-ingest/live", via: "binding" }),
    aiGateway: defineClient({ to: "srn:res:cloudflare/ai-gateway", via: "https" }),
  },
});
