/**
 * The only place this Worker names a Durable Object, each pinned to EU jurisdiction.
 *
 *   client:<ulid>          one app
 *   origin:<sha256 hex>    one origin, and the active apps that registered it
 *   builder:<ulid>         one builder: their apps, GitHub account and allowance of codes
 *   github:<number>        one GitHub account, and the builder it belongs to
 *   user:<ulid>            what one passenger has let apps do
 *   client:<ulid>          the assertions one server app has used, in the grants class
 *   intent:<ulid>          one checkout an app asked for
 *
 * The first four are one class, and the next two another. Each name is given only the methods that are for its kind.
 */
import { sha256Hex } from "@sibylline-labs/hera/core";
import { withJurisdiction } from "@sibylline-labs/hera/durable-object";
import { Option } from "effect";
import type { UserId } from "../../accounts/src/contract.ts";
import type { AppMethods, BuilderMethods, GithubMethods, OriginMethods } from "./client-registry-do.ts";
import type { IntentMethods } from "./checkout-intent-do.ts";
import type { ClientId, IntentId } from "./contract.ts";
import type { ClientsEnv } from "./env.ts";
import type { AssertionMethods, PassengerGrantMethods } from "./oauth-grants-do.ts";
import { objectClient } from "./rpc.ts";

const ULID = "[0-7][0-9A-HJKMNP-TV-Z]{25}";

const registry = <Methods extends object>(env: ClientsEnv, name: string) => {
  const eu = withJurisdiction(env.REGISTRY, { jurisdiction: "eu", env });
  return objectClient(eu.get(eu.idFromName(name)) as unknown as Methods);
};
export const registeredClient = (env: ClientsEnv, clientId: ClientId) =>
  registry<AppMethods>(env, `client:${clientId}`);
export const registeredOrigin = async (env: ClientsEnv, origin: string) =>
  registry<OriginMethods>(env, `origin:${await sha256Hex(origin)}`);
export const builderOf = (env: ClientsEnv, userId: UserId) => registry<BuilderMethods>(env, `builder:${userId}`);
export const githubAccount = (env: ClientsEnv, id: number) => registry<GithubMethods>(env, `github:${id}`);

const grants = <Methods extends object>(env: ClientsEnv, name: string) => {
  const eu = withJurisdiction(env.GRANTS, { jurisdiction: "eu", env });
  return objectClient(eu.get(eu.idFromName(name)) as unknown as Methods);
};
export const grantsOf = (env: ClientsEnv, passenger: UserId) => grants<PassengerGrantMethods>(env, `user:${passenger}`);
export const assertionsOf = (env: ClientsEnv, clientId: ClientId) => grants<AssertionMethods>(env, `client:${clientId}`);

export const checkoutIntent = (env: ClientsEnv, id: IntentId) => {
  const eu = withJurisdiction(env.INTENTS, { jurisdiction: "eu", env });
  return objectClient(eu.get(eu.idFromName(`intent:${id}`)) as unknown as IntentMethods);
};

const matching = (pattern: RegExp) => (name: string | undefined) =>
  name !== undefined && pattern.test(name) ? Option.some(name) : Option.none();
export const registryKey = matching(new RegExp(`^(client:${ULID}|origin:[0-9a-f]{64}|builder:${ULID}|github:[1-9][0-9]{0,15})$`));
export const grantsKey = matching(new RegExp(`^(?:user|client):${ULID}$`));
export const intentKey = matching(new RegExp(`^intent:${ULID}$`));
