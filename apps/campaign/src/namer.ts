/**
 * The only place this Worker names its Durable Object, pinned to EU jurisdiction.
 */
import { Option } from "effect";
import type { CampaignEnv } from "./env.ts";
import { objectClient } from "./rpc.ts";

export const CAMPAIGN_LEDGER_NAME = "campaign:open-letter-dfto-069-25";
const CAMPAIGN_KEY_RE = /^campaign:[a-z0-9-]{3,64}$/;
const UNIMPLEMENTED = "Jurisdiction restrictions are not implemented";

/**
 * Local workerd implements no jurisdiction and throws. The bare namespace is used only when it threw that error and
 * the `HERA_LOCAL_WORKERD` test binding is `"1"`, so a deployed Worker never stores signatories outside the EU.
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

export function openLetterLedger(env: CampaignEnv) {
  const eu = euNamespace(env.OPEN_LETTER, env);
  return objectClient(eu.get(eu.idFromName(CAMPAIGN_LEDGER_NAME)));
}

export const campaignKey = (name: string | undefined): Option.Option<string> =>
  name !== undefined && CAMPAIGN_KEY_RE.test(name) ? Option.some(name) : Option.none();
