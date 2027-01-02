import { bindings, defineConfig } from "cf/config";
import { hostedSite, localSite } from "../accounts/passkey-site.ts";

/** A blank `EMAIL_FROM` turns off outbound email in production with a 503, and allows local dev codes only on loopback. */
const hosted = {
  EMAIL_FROM: "opengbr@sibylline.group",
  PASSKEY_ORIGIN: hostedSite.PASSKEY_ORIGIN,
  CAMPAIGN_ALLOW_DEV_OTP: "",
  PARLIAMENT_API_BASE: "https://members-api.parliament.uk",
};
const local = {
  EMAIL_FROM: "",
  PASSKEY_ORIGIN: localSite.PASSKEY_ORIGIN,
  CAMPAIGN_ALLOW_DEV_OTP: "true",
  PARLIAMENT_API_BASE: "https://members-api.parliament.uk",
};

export default defineConfig(({ mode }) => {
  const vars = mode === "development" || mode === "test" ? local : hosted;
  return {
    worker: {
      name: "open-gbr-campaign",
      compatibilityDate: "2026-07-01",
      entrypoint: "src/index.ts",
      workersDev: false,
      previewUrls: false,
      observability: { enabled: true },
      exports: {
        OpenLetterDO: { type: "durable-object", storage: "sqlite" },
      },
      env: {
        OPEN_LETTER: { type: "durable-object", worker: "open-gbr-campaign", exportName: "OpenLetterDO" },
        EMAIL: bindings.sendEmail(),
        EMAIL_FROM: bindings.text(vars.EMAIL_FROM),
        PASSKEY_ORIGIN: bindings.text(vars.PASSKEY_ORIGIN),
        CAMPAIGN_ALLOW_DEV_OTP: bindings.text(vars.CAMPAIGN_ALLOW_DEV_OTP),
        PARLIAMENT_API_BASE: bindings.text(vars.PARLIAMENT_API_BASE),
      },
    },
  };
});
