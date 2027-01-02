/**
 * Open letter, signatory wall, MP lookup, and verified direct MP email routes over `open-gbr-campaign`.
 *
 * Invariants:
 *  - Every POST and MP lookup is rate-limited against the caller's network before the campaign Worker hears of it.
 *  - Direct MP sends and verification code sends use the strict `EMAIL_LIMIT` binding.
 *  - A verification code is asked for and redeemed in the name of the caller's network, which comes from the runtime's header
 *    and never from the body.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, type HeraRateLimitBinding } from "@sibylline-labs/hera";
import {
  RecordMailto,
  SendMpEmail,
  SignOpenLetter,
  StartVerification,
  UkPostcode,
  VerifyCode,
  WithdrawSignature,
} from "../../campaign/src/contract.ts";
import { count, networkOf } from "./accounts.ts";
import type { GatewayClients } from "./clients.ts";
import { serveAtEdge } from "./edge.ts";

const SERVICE = "open-gbr-gateway";
const MAX_BODY_BYTES = 16_384;

export interface CampaignGatewayEnv {
  readonly EMAIL_LIMIT?: HeraRateLimitBinding;
  readonly CAMPAIGN_LIMIT?: HeraRateLimitBinding;
}

export const isCampaignPath = (pathname: string): boolean =>
  pathname === "/v1/open-letter" || pathname.startsWith("/v1/open-letter/");

const MpLookupQuery = Schema.Struct({
  postcode: UkPostcode,
});

const SummaryQuery = Schema.Struct({
  q: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(80))),
  limit: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^(?:[1-9]|[1-4]\d|50)$/))),
  offset: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^(?:0|[1-9]\d{0,3}|10000)$/))),
});

export function makeCampaignRoutes({
  env,
  clients: { campaign },
}: {
  readonly env: CampaignGatewayEnv;
  readonly clients: Pick<GatewayClients, "campaign">;
}) {
  const post = { method: "POST", service: SERVICE, maxBodyBytes: MAX_BODY_BYTES } as const;
  const get = { method: "GET", service: SERVICE } as const;

  const router = Hera.router([
    Hera.publicRoute({
      ...get,
      name: "Gateway.openLetterSummary",
      path: "/v1/open-letter",
      query: SummaryQuery,
      handler: ({ query }) =>
        campaign.summary({
          ...(query.q !== undefined && query.q.trim() !== "" ? { search: query.q.trim() } : {}),
          ...(query.limit !== undefined ? { limit: Number(query.limit) } : {}),
          ...(query.offset !== undefined ? { offset: Number(query.offset) } : {}),
        }),
    }),
    Hera.publicRoute({
      ...get,
      name: "Gateway.openLetterLookupMp",
      path: "/v1/open-letter/mp",
      query: MpLookupQuery,
      handler: ({ request, query }) =>
        Effect.andThen(count(request, env.CAMPAIGN_LIMIT), campaign.lookupMp({ postcode: query.postcode })),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.openLetterStartVerification",
      path: "/v1/open-letter/verify/start",
      body: StartVerification,
      handler: ({ request, body }) =>
        Effect.andThen(count(request, env.EMAIL_LIMIT), campaign.startVerification({ ...body, network: networkOf(request) })),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.openLetterVerifyCode",
      path: "/v1/open-letter/verify/confirm",
      body: VerifyCode,
      handler: ({ request, body }) =>
        Effect.andThen(count(request, env.CAMPAIGN_LIMIT), campaign.verifyCode({ ...body, network: networkOf(request) })),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.openLetterSign",
      path: "/v1/open-letter/sign",
      body: SignOpenLetter,
      handler: ({ request, body }) =>
        Effect.andThen(count(request, env.CAMPAIGN_LIMIT), campaign.signLetter(body)),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.openLetterSendMpEmail",
      path: "/v1/open-letter/mp-email",
      body: SendMpEmail,
      handler: ({ request, body }) =>
        Effect.andThen(count(request, env.EMAIL_LIMIT), campaign.sendMpEmail(body)),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.openLetterRecordMailto",
      path: "/v1/open-letter/mailto",
      body: RecordMailto,
      handler: ({ request, body }) =>
        Effect.andThen(count(request, env.CAMPAIGN_LIMIT), campaign.recordMailto(body)),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.openLetterWithdraw",
      path: "/v1/open-letter/withdraw",
      body: WithdrawSignature,
      handler: ({ request, body }) =>
        Effect.andThen(count(request, env.CAMPAIGN_LIMIT), campaign.withdrawSignature(body)),
    }),
  ]);
  return serveAtEdge(router);
}
