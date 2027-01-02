/** The consent page in real Chrome over the built Workers. See `ui-layout.test.ts` for what it needs to run. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { namedIn } from "../../../tests/e2e/support/site.ts";
import { makeKey, s256 } from "../../clients/test/support/keys.ts";
import { DICTIONARIES, t, type Locale } from "../src/lib/i18n.ts";
import { ALL_CLEAN, cookiesOf, defectsByWidth, dismissBackfill, handOver, holdReply, launchBrowser, leave, listen, saysReplaced, SESSION_OVER, shownCode, signInUnseen, startWebTopology, watched } from "./browser.ts";

const TIMEOUT_MS = 60_000;
const APP = "https://cheap-trains.example";
const EVERY_SCOPE = "rail:read live:read account:read tickets:read checkout:intent";

const browser = await launchBrowser();
let topology: TopologyHandle;
const main = (page: Page) => page.getByRole("main");
const button = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true });
const said = (page: Page, words: string) => main(page).getByText(words, { exact: true }).first().waitFor();

const open = async (locale: Locale) => {
  const context = await browser!.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce" });
  await dismissBackfill(context);
  await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
  context.setDefaultTimeout(8_000);
  await context.route(`${APP}/**`, (route) => route.fulfill({ contentType: "text/html", body: "<title>Cheap Trains</title>" }));
  const page = await watched(context);
  return { context, page, noise: listen(page) };
};

const signIn = async (page: Page, email: string, locale: Locale) => {
  const words = DICTIONARIES[locale];
  await main(page).getByRole("textbox", { name: words["account.email"], exact: true }).fill(email);
  await button(page, words["account.sendCode"]).click();
  await main(page).getByRole("textbox", { name: words["account.code"], exact: true }).fill(await shownCode(page, locale));
  await button(page, words["account.useCode"]).click();
};

const arrival = async (page: Page) => {
  await page.waitForURL(`${APP}/**`);
  return new URL(page.url()).searchParams;
};

describe.skipIf(browser === null)("the consent page in Chrome", () => {
  let site: string;
  beforeAll(async () => {
    const signing = await makeKey("v1");
    topology = await startWebTopology({ clientSecrets: { OAUTH_JWT_SIGNING_KEY: `v1:${signing.pkcs8}` } });
    site = `http://localhost:${new URL(topology.url).port}`;
  }, TIMEOUT_MS);
  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  /** Registers an app over the site's own routes, with the page's session. */
  const register = async (page: Page, name: string): Promise<string> => {
    const shown = namedIn(await cookiesOf(page));
    const post = async (path: string, data: object) =>
      ((await (await page.request.post(`${site}${path}`, { data, headers: { origin: site, ...shown } })).json()) as { data: any }).data;
    const { clientId } = await post("/api/developers/apps", { mode: "spa", name, contactEmail: "ops@app.example", origins: [APP], redirectUris: [`${APP}/signed-in`] });
    const contact = `/api/developers/apps/${clientId}/contact`;
    await post(`${contact}/verify`, { code: (await post(`${contact}/start`, {})).devCode });
    return clientId;
  };
  const authorize = (page: Page, client_id: string, over: Readonly<Record<string, string>> = {}) => {
    const query = { response_type: "code", client_id, redirect_uri: `${APP}/signed-in`, code_challenge: "c".repeat(43), code_challenge_method: "S256", scope: EVERY_SCOPE, state: "s1", ...over };
    return page.goto(`${site}/oauth/authorize?${new URLSearchParams(query)}`, { waitUntil: "networkidle" });
  };
  // admits: integration: the sign-in, the question and the way back join up only on the page, with the focus between them.
  test(
    "a passenger signs in, sees who asks for what, and allows it or does not",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page, noise } = await open("en-GB");
      await page.goto(`${site}/developers`, { waitUntil: "networkidle" });
      await signIn(page, "ada@example.com", "en-GB");
      await said(page, en["developers.none"]);
      const clientId = await register(page, "Cheap Trains");
      await page.request.post(`${site}/api/auth/sign-out`, { data: {}, headers: { origin: site } });

      await authorize(page, clientId);
      await said(page, en["consent.signInFirst"]);
      expect(await main(page).getByText("Cheap Trains").count()).toBe(0);
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await signIn(page, "ada@example.com", "en-GB");
      const heading = t("en-GB", "consent.asks", { name: "Cheap Trains" });
      await said(page, heading);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe(heading);
      for (const words of [APP, en["consent.scope.tickets:read"], t("en-GB", "consent.signedInAs", { email: "ada@example.com" })]) await said(page, words);
      expect(await main(page).getByRole("listitem").count()).toBe(5);
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);

      await button(page, en["consent.deny"]).click();
      expect(Object.fromEntries(await arrival(page))).toMatchObject({ error: "access_denied", state: "s1" });
      await authorize(page, clientId);
      await button(page, en["consent.allow"]).click();
      const allowed = await arrival(page);
      expect([allowed.get("state"), allowed.get("code")?.slice(0, 5), allowed.get("error")]).toEqual(["s1", "gbrc_", null]);
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a refusal is another view, a link out of it may go only where the app is established, and Welsh and a long name run wide.
  test(
    "a request that cannot be met says why, and leads back only to a known app",
    async () => {
      const cy = DICTIONARIES["cy-GB"];
      const { context, page } = await open("cy-GB");
      await page.goto(`${site}/oauth/consent`, { waitUntil: "networkidle" });
      await signIn(page, "bob@example.com", "cy-GB");
      await said(page, cy["consent.refused.malformed"]);
      const back = main(page).getByRole("link", { name: cy["consent.back"], exact: true });
      const long = "W".repeat(64);
      const clientId = await register(page, long);
      for (const [reason, over] of [
        ["unknown_app", { client_id: "01JGBR0000000000000000000A" }],
        ["unknown_redirect", { redirect_uri: "https://evil.example/" }],
      ] as const) {
        await authorize(page, clientId, over);
        await said(page, cy[`consent.refused.${reason}`]);
        expect(await back.count()).toBe(0);
      }
      await authorize(page, clientId, { code_challenge_method: "plain" });
      await said(page, cy["consent.refused.not_supported"]);
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      expect(new URL((await back.getAttribute("href"))!).origin).toBe(APP);

      await authorize(page, clientId);
      await said(page, t("cy-GB", "consent.asks", { name: long }));
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await context.clearCookies();
      await button(page, cy["consent.allow"]).click();
      await said(page, cy["refusal.unauthenticated"]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: whom the page shows and whose cookie it sends part only in a browser, and an app let in for the wrong passenger reads their tickets.
  test(
    "an answer from a page that still shows the last passenger is refused, and the page then shows who is signed in",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      await page.goto(`${site}/developers`, { waitUntil: "networkidle" });
      await signIn(page, "leaver-consent@example.com", "en-GB");
      await said(page, en["developers.none"]);
      const clientId = await register(page, "Cheap Trains");
      await authorize(page, clientId);
      await said(page, t("en-GB", "consent.signedInAs", { email: "leaver-consent@example.com" }));

      await signInUnseen(page, "arrival-consent@example.com");
      await button(page, en["consent.allow"]).click();
      await saysReplaced(page, "arrival-consent@example.com");
      expect(new URL(page.url()).origin).toBe(site);

      // The next answer is the new passenger's own.
      await button(page, en["consent.deny"]).click();
      expect(Object.fromEntries(await arrival(page))).toMatchObject({ error: "access_denied", state: "s1" });
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: an answer or a refusal that outlives its session acts on the tab, which the next passenger has by then.
  test.each([
    ["an answer", undefined],
    ["a refusal", SESSION_OVER],
  ] as const)(
    "%s that arrives after its passenger signed out leaves the next one on their own question",
    async (kind, instead) => {
      const en = DICTIONARIES["en-GB"];
      const { context, page } = await open("en-GB");
      const [first, next] = [`first-${kind.slice(-6)}@example.com`, `next-${kind.slice(-6)}@example.com`];
      await page.goto(`${site}/developers`, { waitUntil: "networkidle" });
      await signIn(page, first, "en-GB");
      await said(page, en["developers.none"]);
      await authorize(page, await register(page, "Cheap Trains"));
      const decision = await holdReply(page, "**/api/oauth/decision", "POST", instead);
      await button(page, en["consent.allow"]).click();
      await decision.asked;

      await handOver(page, next);
      await said(page, t("en-GB", "consent.signedInAs", { email: next }));
      const asked: string[] = [];
      page.on("request", (request) => asked.push(new URL(request.url()).pathname));
      await decision.release();
      expect(new URL(page.url()).origin).toBe(site);
      expect(asked).not.toContain("/api/account");
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: only a browser renders the connected app in every skin and width, and the button's request is the page's own.
  test(
    "a passenger sees the app they let in and revokes it",
    async () => {
      const en = DICTIONARIES["en-GB"];
      const { context, page, noise } = await open("en-GB");
      await page.goto(`${site}/account`, { waitUntil: "networkidle" });
      await signIn(page, "cleo@example.com", "en-GB");
      await said(page, en["saved.apps.none"]);
      const name = "W".repeat(64);
      const clientId = await register(page, name);
      const verifier = "a-verifier-long-enough-for-rfc-7636-0123456789";
      await authorize(page, clientId, { code_challenge: await s256(verifier) });
      await button(page, en["consent.allow"]).click();
      const code = (await arrival(page)).get("code")!;
      // A grant exists once the app has redeemed its code.
      const redeemed = await topology.route("open-gbr-gateway", "/oauth/token", {
        method: "POST",
        headers: { "cf-connecting-ip": "198.18.0.1", "content-type": "application/x-www-form-urlencoded", origin: APP },
        body: new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier }).toString(),
      });
      expect(redeemed.status).toBe(200);

      await page.goto(`${site}/account`, { waitUntil: "networkidle" });
      for (const words of [name, APP, en["consent.scope.tickets:read"]]) await said(page, words);
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await button(page, t("en-GB", "saved.apps.revokeNamed", { name })).click();
      await said(page, en["saved.apps.none"]);
      await said(page, t("en-GB", "saved.apps.revoked", { name }));
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );
});
