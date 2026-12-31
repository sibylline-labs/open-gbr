/**
 * `open-gbr-clients`: which apps may call the public API, and from which origins. It has one entrypoint, which only the
 * gateway's service binding reaches, and answers 404 to any HTTP request.
 *
 * Every prototype method of an entrypoint is callable over its binding, so helpers are module functions.
 */
import { Hera, type HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { WorkerEntrypoint } from "cloudflare:workers";
import { Effect } from "effect";
import { ClientRef, type ClientsBinding, ClientsCodes, OriginQuery, type OriginStanding } from "./contract.ts";
import { type ClientsEnv, SERVICE } from "./env.ts";
import { registeredClient, registeredOrigin } from "./namer.ts";
import { answer } from "./rpc.ts";

export { CheckoutIntentDO } from "./checkout-intent-do.ts";
export { ClientRegistryDO } from "./client-registry-do.ts";
export { OAuthGrantsDO } from "./oauth-grants-do.ts";

const findClient = Hera.fn("Clients.client")(function* (env: ClientsEnv, { clientId }: ClientRef) {
  return (yield* registeredClient(env, clientId).standing({})) ?? (yield* ClientsCodes.make("invalid_client"));
});

const findOrigin = Hera.fn("Clients.originStanding")(function* (env: ClientsEnv, { origin }: OriginQuery) {
  const held = yield* Effect.promise(() => registeredOrigin(env, origin));
  const app = yield* held.standing({});
  const standing: OriginStanding = { registered: app?.status === "active" && app.origins.includes(origin) };
  return standing;
});

/** `srn:door:open-gbr-clients/registry`. */
export class ClientsEntrypoint extends WorkerEntrypoint<ClientsEnv> implements ClientsBinding {
  client(input: typeof ClientRef.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("client", ClientRef, input, (ref) => findClient(this.env, ref), meta);
  }
  originStanding(input: typeof OriginQuery.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("originStanding", OriginQuery, input, (query) => findOrigin(this.env, query), meta);
  }
}

export default Hera.worker({ fetch: () => new Response(null, { status: 404 }) }, { service: SERVICE });
