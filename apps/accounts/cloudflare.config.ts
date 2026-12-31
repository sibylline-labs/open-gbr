import { bindings, defineConfig } from "cf/config";
import { hostedSite, localSite } from "./passkey-site.ts";

/** A blank value turns off what needs it, with a 503. The passkey site is set in `passkey-site.ts`. */
const hosted = {
  EMAIL_FROM: "opengbr@sibylline.group",
  ...hostedSite,
  ACCOUNTS_ALLOW_DEV_OTP: "",
};
const local = {
  EMAIL_FROM: "",
  ...localSite,
  ACCOUNTS_ALLOW_DEV_OTP: "true",
};

export default defineConfig(({ mode }) => {
  const vars = mode === "development" || mode === "test" ? local : hosted;
  return {
    worker: {
      name: "open-gbr-accounts",
      compatibilityDate: "2026-07-01",
      entrypoint: "src/index.ts",
      workersDev: false,
      previewUrls: false,
      observability: { enabled: true },
      exports: {
        CeremonyDO: { type: "durable-object", storage: "sqlite" },
        IdentityDO: { type: "durable-object", storage: "sqlite" },
        PassengerVaultDO: { type: "durable-object", storage: "sqlite" },
      },
      env: {
        CEREMONY: { type: "durable-object", worker: "open-gbr-accounts", exportName: "CeremonyDO" },
        IDENTITY: { type: "durable-object", worker: "open-gbr-accounts", exportName: "IdentityDO" },
        VAULT: { type: "durable-object", worker: "open-gbr-accounts", exportName: "PassengerVaultDO" },
        EMAIL: bindings.sendEmail(),
        EMAIL_FROM: bindings.text(vars.EMAIL_FROM),
        PASSKEY_RP_ID: bindings.text(vars.PASSKEY_RP_ID),
        PASSKEY_ORIGIN: bindings.text(vars.PASSKEY_ORIGIN),
        ACCOUNTS_ALLOW_DEV_OTP: bindings.text(vars.ACCOUNTS_ALLOW_DEV_OTP),
      },
    },
  };
});
