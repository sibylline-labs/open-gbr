/** Reads the session a request presents. A bearer stops at the gateway: only its claim goes on. */
import * as Effect from "effect/Effect";
import { fn as heraFn } from "@sibylline-labs/hera/core";
import { AccountsCodes, presentBearer } from "../../accounts/src/contract.ts";

/** @pragma:obj srn:obj:accounts/session#presented (entry) */
export type PresentedBearer = string;

/** The claim in a request's bearer, for the accounts Worker to check. */
export const presentedSession = heraFn("Gateway.presentedSession")(function* (request: Request) {
  const bearer: PresentedBearer = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
  const claim = yield* Effect.promise(() => presentBearer(bearer));
  return claim ?? (yield* AccountsCodes.make("unauthenticated"));
});
