import type { CheckoutIntentDO } from "./checkout-intent-do.ts";
import type { ClientRegistryDO } from "./client-registry-do.ts";
import type { OAuthGrantsDO } from "./oauth-grants-do.ts";

export const SERVICE = "open-gbr-clients";

export interface ClientsEnv extends Record<string, unknown> {
  readonly REGISTRY: DurableObjectNamespace<ClientRegistryDO>;
  readonly GRANTS: DurableObjectNamespace<OAuthGrantsDO>;
  readonly INTENTS: DurableObjectNamespace<CheckoutIntentDO>;
  /** `"1"` only in local workerd, which has no jurisdictions. */
  readonly HERA_LOCAL_WORKERD?: string;
}
