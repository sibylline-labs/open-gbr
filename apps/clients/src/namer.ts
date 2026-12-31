/**
 * The only place this Worker names a Durable Object, each pinned to EU jurisdiction.
 *
 *   client:<ulid>          one app
 *   origin:<sha256 hex>    one origin, and the app that registered it
 *   user:<ulid>            what one passenger has let apps do
 *   intent:<ulid>          one checkout an app asked for
 */
import { sha256Hex } from "@sibylline-labs/hera/core";
import { withJurisdiction } from "@sibylline-labs/hera/durable-object";
import { Option } from "effect";
import type { ClientId } from "./contract.ts";
import type { ClientsEnv } from "./env.ts";
import { objectClient } from "./rpc.ts";

const ULID = "[0-7][0-9A-HJKMNP-TV-Z]{25}";

const registry = (env: ClientsEnv, name: string) => {
  const eu = withJurisdiction(env.REGISTRY, { jurisdiction: "eu", env });
  return objectClient(eu.get(eu.idFromName(name)));
};
export const registeredClient = (env: ClientsEnv, clientId: ClientId) => registry(env, `client:${clientId}`);
export const registeredOrigin = async (env: ClientsEnv, origin: string) =>
  registry(env, `origin:${await sha256Hex(origin)}`);

const matching = (pattern: RegExp) => (name: string | undefined) =>
  name !== undefined && pattern.test(name) ? Option.some(name) : Option.none();
export const registryKey = matching(new RegExp(`^(client:${ULID}|origin:[0-9a-f]{64})$`));
export const grantsKey = matching(new RegExp(`^user:${ULID}$`));
export const intentKey = matching(new RegExp(`^intent:${ULID}$`));
