/**
 * The only place this Worker names its Durable Object, pinned to EU jurisdiction.
 */
import { withJurisdiction } from "@sibylline-labs/hera/durable-object";
import { Option } from "effect";
import type { CampaignEnv } from "./env.ts";
import { objectClient } from "./rpc.ts";

export const CAMPAIGN_LEDGER_NAME = "campaign:open-letter-dfto-069-25";
const CAMPAIGN_KEY_RE = /^campaign:[a-z0-9-]{3,64}$/;

/** A deployed Worker never stores signatories outside the EU: only local workerd, marked by `HERA_LOCAL_WORKERD`, has no jurisdictions. */
export const euNamespace = <T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
  env: Readonly<Record<string, unknown>>,
): DurableObjectNamespace<T> => withJurisdiction(namespace, { jurisdiction: "eu", env });

export function openLetterLedger(env: CampaignEnv) {
  const eu = euNamespace(env.OPEN_LETTER, env);
  return objectClient(eu.get(eu.idFromName(CAMPAIGN_LEDGER_NAME)));
}

export const campaignKey = (name: string | undefined): Option.Option<string> =>
  name !== undefined && CAMPAIGN_KEY_RE.test(name) ? Option.some(name) : Option.none();
