/** The only place this Worker names its Durable Object, pinned to EU jurisdiction. */
import { withJurisdiction } from "@sibylline-labs/hera/durable-object";
import { Option } from "effect";
import type { ChatEnv } from "./env.ts";
import { objectClient } from "./rpc.ts";

/** One object, so that the three caps are read and written in one transaction. */
export const CHAT_BUDGET_NAME = "chat-budget:global";

/** A deployed Worker never counts passengers outside the EU: only local workerd, marked by `HERA_LOCAL_WORKERD`, has no jurisdictions. */
export const euNamespace = <T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
  env: Readonly<Record<string, unknown>>,
): DurableObjectNamespace<T> => withJurisdiction(namespace, { jurisdiction: "eu", env });

export function chatBudget(env: ChatEnv) {
  const eu = euNamespace(env.CHAT_BUDGET, env);
  return objectClient(eu.get(eu.idFromName(CHAT_BUDGET_NAME)));
}
export type ChatBudget = ReturnType<typeof chatBudget>;

export const chatBudgetKey = (name: string | undefined): Option.Option<string> =>
  name === CHAT_BUDGET_NAME ? Option.some(name) : Option.none();
