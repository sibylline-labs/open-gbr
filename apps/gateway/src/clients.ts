/** One client per `clients` entry in `pragma.ts`. An absent binding gives `undefined`, or a client that answers 503. */
import { Hera, type HeraRpcClient } from "@sibylline-labs/hera";
import { defineClient } from "@sibylline-labs/hera/v1/descriptors";
import type { DarwinBoardBinding } from "@open-gbr/darwin-ingest/contract";
import { type AccountsBinding, AccountsCodes } from "../../accounts/src/contract.ts";
import { type CampaignBinding, CampaignCodes } from "../../campaign/src/contract.ts";
import { type ClientsBinding, ClientsCodes } from "../../clients/src/contract.ts";
import { AssistCodes, OrderCodes, type TisBinding } from "../../tis/src/contract.ts";
import type { ChatBinding } from "./chat.ts";
import type { JourneyBinding } from "./journey.ts";
import type { LiveIngestBinding } from "./live.ts";

export const accountsClient = defineClient({
  to: "srn:door:open-gbr-accounts/passenger",
  in: ["srn:obj:accounts/session#presented", "srn:obj:clients/access-token#verified"],
});
export const registryClient = defineClient({
  to: "srn:door:open-gbr-clients/registry",
  in: ["srn:obj:clients/app#presented", "srn:obj:clients/checkout-intent#presented", "srn:obj:clients/operator#verified"],
});
export const darwinClient = defineClient({
  to: "srn:door:open-gbr-darwin-ingest/board",
  in: ["srn:obj:darwin/board-query#raw"],
});
export const journeyClient = defineClient({
  to: "srn:door:open-gbr-journey/search",
  in: ["srn:obj:journey/query#raw"],
});
export const tisClient = defineClient({
  to: "srn:door:open-gbr-tis/issue",
  in: ["srn:obj:tis/mandate#verified"],
});
export const changeClient = defineClient({
  to: "srn:door:open-gbr-tis/change",
  in: ["srn:obj:tis/mandate#verified"],
});
export const refundClient = defineClient({
  to: "srn:door:open-gbr-tis/refund",
  in: ["srn:obj:tis/mandate#verified"],
});
export const recoveryClient = defineClient({
  to: "srn:door:open-gbr-tis/recovery",
  in: ["srn:obj:clients/operator#verified"],
});
export const liveClient = defineClient({
  to: "srn:door:open-gbr-live-ingest/live",
  in: ["srn:obj:live/scope-query#raw"],
});
export const campaignClient = defineClient({
  to: "srn:door:open-gbr-campaign/campaign",
  in: ["srn:obj:campaign/mp-query#raw", "srn:obj:campaign/signature#presented"],
});

export const chatClient = defineClient({
  to: "srn:door:open-gbr-chat/concierge",
  in: ["srn:obj:chat/turn#raw"],
});

/** The service bindings the gateway calls through. */
export interface GatewayBindings {
  /** Account routes answer 503 without it; every other route is unaffected. */
  readonly ACCOUNTS?: AccountsBinding;
  /** Without it no other site may read a reply, and `/developers` and account deletion answer 503. */
  readonly CLIENTS?: ClientsBinding;
  readonly DARWIN?: DarwinBoardBinding;
  readonly JOURNEY?: JourneyBinding;
  readonly TIS?: TisBinding;
  /** Live routes answer 503 without it; every other route is unaffected. */
  readonly LIVE_INGEST?: LiveIngestBinding;
  /** Open letter & MP lookup routes answer 503 without it; every other route is unaffected. */
  readonly CAMPAIGN?: CampaignBinding;
  /** The concierge answers 503 without it; every other route is unaffected. */
  readonly CHAT?: ChatBinding;
}

/** `pragma lint` checks each factory against `pragma.ts`, and finds them by the name `clients`. */
export const clients = {
  accounts: (env: GatewayBindings): HeraRpcClient<AccountsBinding> =>
    Hera.rpcClient(
      () => {
        if (env.ACCOUNTS === undefined) throw new Error("ACCOUNTS is not bound");
        return env.ACCOUNTS;
      },
      { service: "accounts", codes: [AccountsCodes], propagate: true },
    ),
  registry: (env: GatewayBindings): HeraRpcClient<ClientsBinding> =>
    Hera.rpcClient(
      () => {
        if (env.CLIENTS === undefined) throw new Error("CLIENTS is not bound");
        return env.CLIENTS;
      },
      { service: "clients", codes: [ClientsCodes], propagate: true },
    ),
  darwin: (env: GatewayBindings): HeraRpcClient<DarwinBoardBinding> | undefined =>
    env.DARWIN && Hera.rpcClient(env.DARWIN, { service: "darwin" }),
  journey: (env: GatewayBindings) =>
    env.JOURNEY && Hera.httpRpcClient(env.JOURNEY, { service: "journey", propagate: true }),
  tis: (env: GatewayBindings): HeraRpcClient<TisBinding> | undefined =>
    env.TIS && Hera.rpcClient(env.TIS, { service: "tis", codes: [OrderCodes, AssistCodes] }),
  /** Aftercare money doors (like `tis.issue`, `tis.delayRepay`, `tis.exportNightlyLennon`, and `recovery.resolveOrder`, they accept only requests attested under `TIS_ATTESTATION_KEY`). */
  ticketChange: (env: GatewayBindings): HeraRpcClient<Pick<TisBinding, "change">> | undefined =>
    env.TIS && Hera.rpcClient(env.TIS, { service: "tis", codes: [OrderCodes] }),
  ticketRefund: (env: GatewayBindings): HeraRpcClient<Pick<TisBinding, "refund">> | undefined =>
    env.TIS && Hera.rpcClient(env.TIS, { service: "tis" }),
  /** The orders that wait for an operator. It settles only what this Worker has signed. */
  recovery: (env: GatewayBindings): HeraRpcClient<Pick<TisBinding, "recoveryQueue" | "resolveOrder">> | undefined =>
    env.TIS && Hera.rpcClient(env.TIS, { service: "tis", codes: [OrderCodes] }),
  /** The binding itself: the live stream is a WebSocket, which cannot travel over RPC. */
  live: (env: GatewayBindings) => env.LIVE_INGEST,
  campaign: (env: GatewayBindings): HeraRpcClient<CampaignBinding> =>
    Hera.rpcClient(
      () => {
        if (env.CAMPAIGN === undefined) throw new Error("CAMPAIGN is not bound");
        return env.CAMPAIGN;
      },
      { service: "campaign", codes: [CampaignCodes], propagate: true },
    ),
  /** The binding itself: its answer is a stream, which cannot travel over RPC. */
  chat: (env: GatewayBindings) => env.CHAT,
};

export type GatewayClients = {
  readonly [K in keyof typeof clients]: ReturnType<(typeof clients)[K]>;
};
