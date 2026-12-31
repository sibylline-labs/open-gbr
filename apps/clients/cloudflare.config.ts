import { bindings, defineConfig } from "cf/config";
import { hostedOAuth, hostedSite, localOAuth, localSite } from "../accounts/passkey-site.ts";

/** A blank value turns off what needs it, with a 503. The site is set in `apps/accounts/passkey-site.ts`. */
const hosted = {
  EMAIL_FROM: "opengbr@sibylline.group",
  PASSKEY_ORIGIN: hostedSite.PASSKEY_ORIGIN,
  ...hostedOAuth,
  ACCOUNTS_ALLOW_DEV_OTP: "",
  CLIENTS_ALLOW_LOOPBACK: "",
};
const local = {
  EMAIL_FROM: "",
  PASSKEY_ORIGIN: localSite.PASSKEY_ORIGIN,
  ...localOAuth,
  ACCOUNTS_ALLOW_DEV_OTP: "true",
  CLIENTS_ALLOW_LOOPBACK: "true",
};

export default defineConfig(({ mode }) => {
  const vars = mode === "development" || mode === "test" ? local : hosted;
  return {
    worker: {
      name: "open-gbr-clients",
      compatibilityDate: "2026-07-01",
      entrypoint: "src/index.ts",
      workersDev: false,
      previewUrls: false,
      observability: { enabled: true },
      exports: {
        ClientRegistryDO: { type: "durable-object", storage: "sqlite" },
        OAuthGrantsDO: { type: "durable-object", storage: "sqlite" },
        CheckoutIntentDO: { type: "durable-object", storage: "sqlite" },
      },
      env: {
        REGISTRY: { type: "durable-object", worker: "open-gbr-clients", exportName: "ClientRegistryDO" },
        GRANTS: { type: "durable-object", worker: "open-gbr-clients", exportName: "OAuthGrantsDO" },
        INTENTS: { type: "durable-object", worker: "open-gbr-clients", exportName: "CheckoutIntentDO" },
        EMAIL: bindings.sendEmail(),
        EMAIL_FROM: bindings.text(vars.EMAIL_FROM),
        PASSKEY_ORIGIN: bindings.text(vars.PASSKEY_ORIGIN),
        OAUTH_ISSUER: bindings.text(vars.OAUTH_ISSUER),
        API_ORIGIN: bindings.text(vars.API_ORIGIN),
        ACCOUNTS_ALLOW_DEV_OTP: bindings.text(vars.ACCOUNTS_ALLOW_DEV_OTP),
        CLIENTS_ALLOW_LOOPBACK: bindings.text(vars.CLIENTS_ALLOW_LOOPBACK),
      },
    },
  };
});
