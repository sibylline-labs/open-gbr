/** The only place this Worker names its Durable Object, pinned to EU jurisdiction. */
import { Option } from "effect";
import type { ChatEnv } from "./env.ts";
import { objectClient } from "./rpc.ts";

/** One object, so that the three caps are read and written in one transaction. */
export const CHAT_BUDGET_NAME = "chat-budget:global";
const UNIMPLEMENTED = "Jurisdiction restrictions are not implemented";

/**
 * Local workerd implements no jurisdiction and throws. The bare namespace is used only when it threw that error and
 * the `HERA_LOCAL_WORKERD` test binding is `"1"`, so a deployed Worker never counts passengers outside the EU.
 */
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

export function chatBudget(env: ChatEnv) {
  const eu = euNamespace(env.CHAT_BUDGET, env);
  return objectClient(eu.get(eu.idFromName(CHAT_BUDGET_NAME)));
}
export type ChatBudget = ReturnType<typeof chatBudget>;

export const chatBudgetKey = (name: string | undefined): Option.Option<string> =>
  name === CHAT_BUDGET_NAME ? Option.some(name) : Option.none();
