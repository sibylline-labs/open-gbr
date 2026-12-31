/**
 * What the person who runs this site can do to an app: stop it, let it work again, or erase it.
 *
 * Invariants:
 *  - `OPERATOR_ADMIN_TOKEN` alone opens these. An app's access token, however good, is a wrong token here. A setting that is
 *    unset or shorter than 32 characters opens them to nobody.
 *  - No page of another site is answered to: no origin is looked up, so no reply names one.
 *  - What this isolate remembers of the app is dropped before the operator is answered.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError } from "@sibylline-labs/hera";
import { constantTimeEqual } from "@sibylline-labs/hera/core";
import { verifier } from "@sibylline-labs/hera/v1";
import { setting } from "../../accounts/src/env.ts";
import { ClientId, type ClientStanding } from "../../clients/src/contract.ts";
import { forgetApp } from "./access.ts";
import type { AccessDoor } from "./oauth.ts";

const MIN_TOKEN_LENGTH = 32;
const PATH = /^\/v1\/operator\/clients\/([^/]+)\/(suspend|reinstate|purge)$/;
export const isOperatorPath = (pathname: string): boolean => pathname.startsWith("/v1/operator/");

export interface OperatorEnv {
  /**
   * What an operator sends as a bearer: 32 characters or more.
   * @pragma:key srn:secret:open-gbr-gateway/OPERATOR_ADMIN_TOKEN
   */
  readonly OPERATOR_ADMIN_TOKEN?: string;
}

const OperatorCodes = HeraError.codes("open_gbr", {
  operator_token_needed: { status: 401, publicMessage: "An operator's token is required" },
  operator_only: { status: 403, publicMessage: "Only an operator of this site can do this" },
  no_such_app: { status: 404, publicMessage: "No app has this id" },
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
}

export const operate = Hera.fn("Gateway.operate")(function* (door: OperatorDoor, request: Request) {
  const token = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (token === undefined) return yield* OperatorCodes.make("operator_token_needed");
  yield* verifyOperator({ token, held: door.env.OPERATOR_ADMIN_TOKEN });

  const [, id, action] = PATH.exec(new URL(request.url).pathname) ?? [];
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
