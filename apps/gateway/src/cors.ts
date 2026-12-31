/**
 * Which other sites may read the public door's replies.
 *
 * Invariants:
 *  - `Access-Control-Allow-Origin` names the caller's own origin, and only when an active app registered it.
 *  - It goes on last, after the edge cache and after every refusal, so no stored reply can hold one.
 *  - A network that is over its limit is refused before its origin is looked up, so that refusal names none.
 *  - A registry that is missing, failing or slow to know an origin counts as not registered. Its answer is held for a few
 *    seconds (`access.ts`), a failure not at all.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AppOrigin } from "../../clients/src/contract.ts";
import type { HeraCacheInstance } from "@sibylline-labs/hera/core";
import type { HeraError } from "@sibylline-labs/hera";

/** Not exported as a value: `registeredOrigin` is the one place that makes one. */
const RegisteredOrigin = AppOrigin.pipe(Schema.brand("RegisteredOrigin"));
export type RegisteredOrigin = typeof RegisteredOrigin.Type;

// lift-candidate: exact-origin-cors — reflect an origin only after a registry knows it, on every exit
export const registeredOrigin = (
  origins: HeraCacheInstance<string, boolean, HeraError>,
  request: Request,
): Effect.Effect<RegisteredOrigin | null> => {
  const origin = request.headers.get("origin");
  if (!Schema.is(AppOrigin)(origin)) return Effect.succeed(null);
  return origins.get(origin).pipe(
    Effect.map((registered) => (registered ? RegisteredOrigin.make(origin) : null)),
    Effect.catchCause(() => Effect.succeed(null)),
  );
};

function allow(headers: Headers, origin: RegisteredOrigin): void {
  headers.set("access-control-allow-origin", origin);
  // A page may not read this one unless it is told to.
  headers.set("access-control-expose-headers", "retry-after");
}

/** The reply as this caller may see it. Every reply says it depends on `Origin`, allowed or not. */
export function withCors(reply: Response, origin: RegisteredOrigin | null): Response {
  const headers = new Headers(reply.headers);
  headers.delete("access-control-allow-origin");
  headers.append("vary", "Origin");
  if (origin !== null) allow(headers, origin);
  return new Response(reply.body, { status: reply.status, headers });
}
