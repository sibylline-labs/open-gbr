import type { CheckoutIntentDO } from "./checkout-intent-do.ts";
import type { ClientRegistryDO } from "./client-registry-do.ts";
import type { OAuthGrantsDO } from "./oauth-grants-do.ts";

export const SERVICE = "open-gbr-clients";

/** A blank or missing value turns off what needs it, with a 503. */
export interface ClientsEnv extends Record<string, unknown> {
  readonly REGISTRY: DurableObjectNamespace<ClientRegistryDO>;
  readonly GRANTS: DurableObjectNamespace<OAuthGrantsDO>;
  readonly INTENTS: DurableObjectNamespace<CheckoutIntentDO>;
  readonly EMAIL?: SendEmail;
  /**
   * Keys the stored hash of an emailed code: 32 characters or more.
   * @pragma:key srn:secret:open-gbr-clients/OTP_PEPPER
   */
  readonly OTP_PEPPER?: string;
  /**
   * The ES256 keys access tokens are signed with: `v1:<hex>`, or `v1:<hex>,v2:<hex>` while one replaces another. Each is
   * a PKCS#8 private key. The highest version signs, and every version is published.
   * @pragma:key srn:secret:open-gbr-clients/OAUTH_JWT_SIGNING_KEY
   */
  readonly OAUTH_JWT_SIGNING_KEY?: string;
  /** Who access tokens say they are from: the site's own origin. */
  readonly OAUTH_ISSUER?: string;
  /** The API access tokens are good for. */
  readonly API_ORIGIN?: string;
  /** The address codes are sent from. */
  readonly EMAIL_FROM?: string;
  /** Where the site is served, and so where GitHub sends a builder back to. */
  readonly PASSKEY_ORIGIN?: string;
  /** `true` answers an emailed code to its caller. It works only with no `EMAIL_FROM` and a loopback `PASSKEY_ORIGIN`. */
  readonly ACCOUNTS_ALLOW_DEV_OTP?: string;
  /** `true` lets an app run at `http://localhost`. */
  readonly CLIENTS_ALLOW_LOOPBACK?: string;
  /**
   * When set, a builder has to link a GitHub account before registering an app.
   * @pragma:key srn:secret:open-gbr-clients/GITHUB_OAUTH_CLIENT_ID
   */
  readonly GITHUB_OAUTH_CLIENT_ID?: string;
  /** @pragma:key srn:secret:open-gbr-clients/GITHUB_OAUTH_CLIENT_SECRET */
  readonly GITHUB_OAUTH_CLIENT_SECRET?: string;
  /** `"1"` only in local workerd, which has no jurisdictions. */
  readonly HERA_LOCAL_WORKERD?: string;
}
