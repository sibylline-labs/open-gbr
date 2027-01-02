/**
 * What the person who runs this site can do to an app (stop it, let it work again, or erase it), and to an order that
 * recovery could not finish (try it again, or refund it).
 *
 * Invariants:
 *  - `OPERATOR_ADMIN_TOKEN` alone opens these. An app's access token, however good, is a wrong token here. A setting that is
 *    unset or shorter than 32 characters opens them to nobody.
 *  - No page of another site is answered to: no origin is looked up, so no reply names one.
 *  - What this isolate remembers of the app is dropped before the operator is answered.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError, HeraSchema } from "@sibylline-labs/hera";
import { constantTimeEqual } from "@sibylline-labs/hera/core";
import { verifier } from "@sibylline-labs/hera/v1";
import { setting } from "../../accounts/src/env.ts";
import { ClientId, type ClientStanding } from "../../clients/src/contract.ts";
import { attestTicketRequest } from "../../tis/src/attestation.ts";
import { OPEN_GBR_DEFAULT_ORG_ID, RECOVERY_ACTIONS, RECOVERY_NOTE_MAX } from "../../tis/src/contract.ts";
import { forgetApp } from "./access.ts";
import { readJsonBody, tisUnavailable } from "./booking.ts";
import type { GatewayClients } from "./clients.ts";
import { log } from "./log.ts";
import type { AccessDoor } from "./oauth.ts";
import { OrderKey } from "./orders.ts";

const MIN_TOKEN_LENGTH = 32;
const PATH = /^\/v1\/operator\/clients\/([^/]+)\/(suspend|reinstate|purge)$/;
const RECOVERY_PATH = "/v1/operator/recovery";
const RESOLVE = /^\/v1\/operator\/recovery\/([^/]+)\/resolve$/;
export const isOperatorPath = (pathname: string): boolean => pathname.startsWith("/v1/operator/");

export interface OperatorEnv {
  /**
   * What an operator sends as a bearer: 32 characters or more.
   * @pragma:key srn:secret:open-gbr-gateway/OPERATOR_ADMIN_TOKEN
   */
  readonly OPERATOR_ADMIN_TOKEN?: string;
  /**
   * Signs what an operator decides about an order, for `open-gbr-tis`, which holds the same value.
   * @pragma:key srn:secret:open-gbr-gateway/TIS_ATTESTATION_KEY
   */
  readonly TIS_ATTESTATION_KEY?: string;
}

const OperatorCodes = HeraError.codes("open_gbr", {
  operator_token_needed: { status: 401, publicMessage: "An operator's token is required" },
  operator_only: { status: 403, publicMessage: "Only an operator of this site can do this" },
  no_such_app: { status: 404, publicMessage: "No app has this id" },
  no_such_action: { status: 404, publicMessage: "An operator can do nothing here" },
});

/** @pragma:obj srn:obj:clients/operator#presented (entry) */
export type PresentedOperator = string;

/** @pragma:obj srn:obj:clients/operator#verified (minted: open-gbr-gateway) */
export interface VerifiedOperator {
  readonly operator: true;
}

export const verifyOperator = verifier(
  {
    name: "verify-operator",
    from: ["srn:obj:clients/operator#presented"],
    to: "srn:obj:clients/operator#verified",
    anchor: { srn: "srn:secret:open-gbr-gateway/OPERATOR_ADMIN_TOKEN" },
  },
  ({ token, held }: { readonly token: PresentedOperator; readonly held: string | undefined }) => {
    const known = setting(held);
    return known !== null && known.length >= MIN_TOKEN_LENGTH && constantTimeEqual(token, known)
      ? Effect.succeed<VerifiedOperator>({ operator: true })
      : Effect.fail(OperatorCodes.make("operator_only"));
  },
);

export interface OperatorDoor extends AccessDoor {
  readonly env: AccessDoor["env"] & OperatorEnv;
  readonly clients: AccessDoor["clients"] & Pick<GatewayClients, "recovery">;
}

/** An operator's decision, and the reason that is kept with it. */
const Decision = HeraSchema.closedStruct({
  action: Schema.Literals(RECOVERY_ACTIONS),
  note: Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(RECOVERY_NOTE_MAX)),
});

const recover = Hera.fn("Gateway.recover")(function* ({ env, clients: { recovery } }: OperatorDoor, request: Request) {
  if (recovery === undefined) return yield* tisUnavailable();
  const { pathname } = new URL(request.url);
  if (pathname === RECOVERY_PATH && request.method === "GET") return yield* recovery.recoveryQueue(OPEN_GBR_DEFAULT_ORG_ID);

  const reconcileKey = yield* Effect.try({
    try: () => decodeURIComponent(RESOLVE.exec(pathname)?.[1] ?? ""),
    catch: () => OperatorCodes.make("no_such_action"),
  });
  if (request.method !== "POST" || !Schema.is(OrderKey)(reconcileKey)) return yield* OperatorCodes.make("no_such_action");
  const { parsed } = yield* readJsonBody(request);
  const { action, note } = yield* HeraSchema.decode(Decision, parsed);
  const signed = yield* attestTicketRequest(env.TIS_ATTESTATION_KEY ?? "", "recovery", OPEN_GBR_DEFAULT_ORG_ID, { reconcileKey, action, note });
  const resolved = yield* recovery.resolveOrder(OPEN_GBR_DEFAULT_ORG_ID, signed);
  yield* log.info("gateway.order_resolved", { action, duplicate: resolved.duplicate });
  return resolved;
});

export const operate = Hera.fn("Gateway.operate")(function* (door: OperatorDoor, request: Request) {
  const token = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (token === undefined) return yield* OperatorCodes.make("operator_token_needed");
  yield* verifyOperator({ token, held: door.env.OPERATOR_ADMIN_TOKEN });

  const { pathname } = new URL(request.url);
  if (pathname === RECOVERY_PATH || pathname.startsWith(`${RECOVERY_PATH}/`)) return yield* recover(door, request);
  const [, id, action] = PATH.exec(pathname) ?? [];
  if (request.method !== "POST" || !Schema.is(ClientId)(id)) return yield* OperatorCodes.make("no_such_app");
  const { registry } = door.clients;
  const act = { suspend: registry.suspendApp, reinstate: registry.reinstateApp, purge: registry.purgeApp }[action as "suspend" | "reinstate" | "purge"];
  const standing: ClientStanding = yield* act({ clientId: id }).pipe(
    Effect.catch((error) => Effect.fail(error.code === "invalid_client" ? OperatorCodes.make("no_such_app") : error)),
    // Also after a refusal or a lost reply, when the app may have changed all the same.
    Effect.ensuring(forgetApp(door, id)),
  );
  return { clientId: standing.clientId, status: standing.status };
});
