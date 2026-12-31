/**
 * The only place this Worker names a Durable Object, each pinned to EU jurisdiction.
 *
 *   user:<ulid>            one passenger's vault
 *   <kind>:<sha256 hex>    one email address or passkey, hashed so that no name holds an address
 *   ceremony:<challenge>   one single-use challenge
 */
import { sha256Hex } from "@sibylline-labs/hera/core";
import { Option } from "effect";
import { UserId } from "./contract.ts";
import type { AccountsEnv } from "./env.ts";
import { objectClient } from "./rpc.ts";

export type IdentityKind = "email" | "passkey";

/**
 * How long after an identity is claimed, or a vault made, each asks whether the other knows it. The two are written one
 * after the other, so a call that dies in between leaves one half, and this is what clears it.
 */
export const CONFIRM_AFTER_MS = 60 * 1000;

const USER = "user:";
const IDENTITY = /^(email|passkey):[0-9a-f]{64}$/;
const CEREMONY = /^ceremony:[A-Za-z0-9_-]{43}$/;
const UNIMPLEMENTED = "Jurisdiction restrictions are not implemented";

/**
 * Local workerd implements no jurisdiction and throws. The bare namespace is used only when it threw that error and
 * the `HERA_LOCAL_WORKERD` test binding is `"1"`, so a deployed Worker never stores an account outside the EU.
 */
// lift-candidate: do-namespace-jurisdiction — Hera has this as `withJurisdiction` but does not export it
export function euNamespace<T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
  env: Readonly<Record<string, unknown>>,
): DurableObjectNamespace<T> {
  try {
    return namespace.jurisdiction("eu");
  } catch (error) {
    if (error instanceof Error && error.message.includes(UNIMPLEMENTED) && env.HERA_LOCAL_WORKERD === "1") {
      return namespace;
    }
    throw error;
  }
}

function named<T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
  env: AccountsEnv,
  name: string,
): DurableObjectStub<T> {
  const eu = euNamespace(namespace, env);
  return eu.get(eu.idFromName(name));
}

export const vault = (env: AccountsEnv, userId: UserId) =>
  objectClient(named(env.VAULT, env, USER + userId));

export const identityName = async (kind: IdentityKind, subject: string): Promise<string> =>
  `${kind}:${await sha256Hex(subject)}`;

export const identity = async (env: AccountsEnv, kind: IdentityKind, subject: string) =>
  objectClient(named(env.IDENTITY, env, await identityName(kind, subject)));

export const ceremony = (env: AccountsEnv, challenge: string) =>
  objectClient(named(env.CEREMONY, env, `ceremony:${challenge}`));

/** The passenger a vault belongs to, from the vault's own name. */
export function vaultKey(name: string | undefined): Option.Option<UserId> {
  const userId = name?.startsWith(USER) ? name.slice(USER.length) : undefined;
  return UserId.is(userId) ? Option.some(userId) : Option.none();
}

const matching = (pattern: RegExp) => (name: string | undefined) =>
  name !== undefined && pattern.test(name) ? Option.some(name) : Option.none();
export const identityKey = matching(IDENTITY);
export const ceremonyKey = matching(CEREMONY);
