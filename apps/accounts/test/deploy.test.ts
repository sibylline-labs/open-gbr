import { describe, expect, test } from "bun:test";
import {
  DEPLOY_ORDER,
  checkApiOrigin,
  checkDeployOrder,
  checkPasskeySite,
  checkSecretLengths,
  checkStaticFiles,
  formatOptionalSecretStatus,
  newSharedSecrets,
  newSigningKeys,
  sharedSecretsToClear,
} from "../../../scripts/deploy.ts";

const has = (...names: string[]) => new Set(names);

describe("what a deploy refuses", () => {
  // admits: algorithmic: a passkey is bound to its domain for good, so a wrong pair of settings strands everyone who signs up.
  test("a site its passkeys would not work on, or that hands out codes", () => {
    const site = {
      rpId: "rail.example",
      origin: "https://tickets.rail.example",
      devCodes: "",
      domains: ["rail.example", "tickets.rail.example"],
    };
    expect(() => checkPasskeySite(site)).not.toThrow();
    expect(() => checkPasskeySite({ ...site, origin: "https://opengbr.example" })).toThrow("not where the web Worker is served");
    expect(() => checkPasskeySite({ ...site, origin: "http://tickets.rail.example" })).toThrow("not where");
    expect(() => checkPasskeySite({ ...site, rpId: "ail.example" })).toThrow("does not cover");
    expect(() => checkPasskeySite({ ...site, rpId: "" })).toThrow("does not cover");
    expect(() => checkPasskeySite({ ...site, devCodes: "true" })).toThrow("must be blank");
  });

  // admits: algorithmic: a caller uploaded before the Worker it binds is refused by Cloudflare, half way through a deploy.
  test("an order that uploads a caller first", () => {
    const accounts = { name: "accounts", env: { VAULT: { worker: "accounts" } } };
    const gateway = { name: "gateway", env: { ACCOUNTS: { worker: "accounts" }, LIMIT: {} } };
    expect(() => checkDeployOrder([accounts, gateway])).not.toThrow();
    expect(() => checkDeployOrder([gateway, accounts])).toThrow("gateway binds accounts");
  });

  // admits: boundary-io: the accounts Worker treats a short pepper as none, so email would be off with nothing said.
  test("a pepper its Worker would ignore", () => {
    expect(() => checkSecretLengths({})).not.toThrow();
    expect(() => checkSecretLengths({ OTP_PEPPER: "x".repeat(32) })).not.toThrow();
    expect(() => checkSecretLengths({ OTP_PEPPER: "x".repeat(31) })).toThrow("OTP_PEPPER must be at least 32");
  });

  // admits: algorithmic: either Worker's entry alone would hide another's lost floor from a length check.
  test("a shared key with no floor on one of its Workers", () => {
    const floors = DEPLOY_ORDER.flatMap(({ secrets }) => secrets).flatMap((secret) => (secret.shared ? [secret.minLength] : []));
    expect(floors).toEqual([16, 16, 16]);
    expect(() => checkSecretLengths({ TIS_ATTESTATION_KEY: "x".repeat(15) })).toThrow("at least 16");
  });

  // admits: boundary-io: Node writes the key and WebCrypto reads it, and a value of another shape turns all sign-in off.
  test("a signing key its Worker could not read", async () => {
    const made = newSigningKeys();
    expect(() => checkSecretLengths({ OAUTH_JWT_SIGNING_KEY: `${made},v2:${made.slice(3)}` })).not.toThrow();
    for (const wrong of [made.slice(3), '{"kty":"EC"}', `${made},`]) {
      expect(() => checkSecretLengths({ OAUTH_JWT_SIGNING_KEY: wrong })).toThrow("not in the form its Worker reads");
    }
    const key = await crypto.subtle.importKey("pkcs8", Buffer.from(made.slice(3), "hex"), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    expect(key.type).toBe("private");
  });

  // admits: algorithmic: tokens made out to one address and checked against another are all refused, with nothing said at deploy.
  test("an API address the gateway is not served at", () => {
    const api = "https://api.rail.example";
    expect(() => checkApiOrigin([api, api], ["api.rail.example"])).not.toThrow();
    expect(() => checkApiOrigin([api, api], ["api.other.example"])).toThrow("not where the gateway is served");
    expect(() => checkApiOrigin([api, "https://api.other.example"], ["api.rail.example"])).toThrow("not where");
    expect(() => checkApiOrigin([undefined, undefined], ["api.rail.example"])).toThrow("not where");
  });

  // admits: algorithmic: two Workers with a key each look healthy, and every refund between them is refused.
  test("a shared key that only some of its Workers would get", () => {
    const key = { name: "SHARED", shared: true as const };
    const targets = ["signer", "checker"].map((workerName) => ({ workerName, appDir: workerName, secrets: [key, { name: "OWN" }] }));
    let made = 0;
    const fresh = (signer: ReadonlySet<string> | null, checker: ReadonlySet<string> | null, rotate = false) =>
      Object.fromEntries(newSharedSecrets(targets, new Map([["signer", signer], ["checker", checker]]), rotate, () => `value-${++made}`));
    expect(fresh(has("SHARED"), has("SHARED"))).toEqual({});
    expect(fresh(has("OWN"), has("SHARED", "OWN"))).toEqual({ SHARED: "value-1" });
    expect(fresh(has("SHARED"), null)).toEqual({ SHARED: "value-2" });
    expect(fresh(has("SHARED"), has("SHARED"), true)).toEqual({ SHARED: "value-3" });
  });

  // admits: algorithmic: a rotation may stop after any write, and what it leaves must never look finished with two different values.
  test("a shared key whose rotation stopped half way", () => {
    const key = { name: "SHARED", shared: true as const };
    const targets = ["signer", "other", "checker"].map((workerName) => ({ workerName, appDir: workerName, secrets: [key] }));
    for (let stopAfter = 0; stopAfter <= 4; stopAfter += 1) {
      const values = new Map(targets.map(({ workerName }) => [workerName, "old" as string | undefined]));
      const held = () => new Map([...values].map(([name, value]) => [name, value === undefined ? has() : has("SHARED")]));
      const renewed = newSharedSecrets(targets, held(), true, () => "new");
      const writes = [
        ...sharedSecretsToClear(targets, held(), new Set(renewed.keys())).map(({ workerName }) => () => values.set(workerName, undefined)),
        ...targets.map(({ workerName }) => () => values.set(workerName, renewed.get("SHARED"))),
      ];
      expect(writes).toHaveLength(4);
      for (const write of writes.slice(0, stopAfter)) write();
      const settled = new Set(values.values()).size === 1;
      expect([stopAfter, newSharedSecrets(targets, held(), false).size]).toEqual([stopAfter, settled ? 0 : 1]);
    }
    expect(sharedSecretsToClear(targets, new Map([["checker", null]]), new Set(["SHARED"]))).toEqual([]);
  });

  // admits: algorithmic: a deploy without OPERATOR_ADMIN_TOKEN must warn that orders in review cannot be settled.
  test("warns when OPERATOR_ADMIN_TOKEN is missing that orders in review cannot be settled", () => {
    const gateway = DEPLOY_ORDER.find(({ workerName }) => workerName === "open-gbr-gateway")!;
    const operatorToken = gateway.secrets.find(({ name }) => name === "OPERATOR_ADMIN_TOKEN")!;
    expect(formatOptionalSecretStatus(operatorToken, gateway.workerName, false)).toBe(
      "  WARN: optional secret OPERATOR_ADMIN_TOKEN on open-gbr-gateway is unset — orders in review cannot be settled",
    );
    expect(formatOptionalSecretStatus(operatorToken, gateway.workerName, true)).toBe(
      "  OK: optional secret OPERATOR_ADMIN_TOKEN on open-gbr-gateway (kept existing)",
    );
    expect(formatOptionalSecretStatus({ name: "RDM_DARWIN_API_KEY" }, "open-gbr-darwin-ingest", false)).toBe(
      "  OK: optional secret RDM_DARWIN_API_KEY on open-gbr-darwin-ingest (unset; fixture mode)",
    );
    const tis = DEPLOY_ORDER.find(({ workerName }) => workerName === "open-gbr-tis")!;
    const alertEmail = tis.secrets.find(({ name }) => name === "OPERATOR_ALERT_EMAIL")!;
    expect(formatOptionalSecretStatus(alertEmail, tis.workerName, false)).toBe(
      "  OK: optional secret OPERATOR_ALERT_EMAIL on open-gbr-tis (unset; log-only alerts)",
    );
  });
});

const file = (type: string, status = 200, body = "x") =>
  new Response(body, { status, headers: { "content-type": type } });
const missing = () => file("text/html; charset=utf-8", 404);
const page = (asset: string) => file("text/html", 200, `<link href="${asset}">`);
const png = () => file("image/png");
const named = () => page("/assets/app-a.css");
const fast = { attempts: 3, delayMs: 0 };

describe("what a deploy's smoke asks of static files", () => {
  // admits: algorithmic: a retry that kept the first page would ask for a removed asset until it gave up.
  test("passes once late files arrive, following the page as it changes", async () => {
    let pages = 0;
    let images = 0;
    await checkStaticFiles(async (path) => {
      if (path === "/og-image.png") return ++images === 1 ? missing() : file("image/png");
      if (path === "/") return page(++pages === 1 ? "/assets/app-old.css" : "/assets/app-new.js");
      return path === "/assets/app-new.js" ? file("text/javascript") : missing();
    }, fast);
    expect(pages).toBe(2);
  });

  // admits: algorithmic: a smoke that gave up quietly, or took an HTML fallback for a file, would pass a broken deploy.
  test("fails within its attempts when a file is never served as itself", async () => {
    let asked = 0;
    const run = (image: () => Response, html: () => Response, asset: () => Response) =>
      checkStaticFiles(async (path) => {
        if (path === "/og-image.png") return (asked++, image());
        return path === "/" ? html() : asset();
      }, fast);
    await expect(run(missing, named, () => file("text/css"))).rejects.toThrow("/og-image.png expected 200 image/png, got 404");
    expect(asked).toBe(3);
    await expect(run(png, named, () => file("text/html"))).rejects.toThrow("/assets/app-a.css expected 200 text/css");
    await expect(run(png, () => file("text/html"), png)).rejects.toThrow("names no /assets/*");
  });
});
