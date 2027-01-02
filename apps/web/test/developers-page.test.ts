/** The developers page in real Chrome over the built Workers. See `ui-layout.test.ts` for what it needs to run. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserContext, Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { newcomer } from "../../../tests/e2e/support/site.ts";
import { EMPTY_DRAFT, readDraft, readKey } from "../src/lib/developers.ts";
import { DICTIONARIES, t, type Locale } from "../src/lib/i18n.ts";
import { addDevice, ALL_CLEAN, defectsByWidth, dismissBackfill, handOver, holdReply, launchBrowser, leave, listen, saysReplaced, SESSION_OVER, shownCode, signInUnseen, signOutElsewhere, startWebTopology, watched } from "./browser.ts";

const EN = DICTIONARIES["en-GB"];
const TIMEOUT_MS = 60_000;
const X = "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU";
const Y = "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0";
const KEY = { kty: "EC", crv: "P-256", x: X, y: Y, kid: "first" };

const browser = await launchBrowser();
let topology: TopologyHandle;

const url = () => `http://localhost:${new URL(topology.url).port}/developers`;
const main = (page: Page) => page.getByRole("main");
const button = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true });
const press = (page: Page, name: string) => button(page, name).click();
const said = (page: Page, words: string) => main(page).getByText(words, { exact: true }).first().waitFor();
const field = (page: Page, name: string) => main(page).getByRole("textbox", { name, exact: true });

const fillApp = async (page: Page, name: string) => {
  await field(page, EN["developers.name"]).fill(name);
  await field(page, EN["developers.origins"]).fill("https://cheap-trains.example");
  await field(page, EN["developers.redirects"]).fill("https://cheap-trains.example/signed-in");
};

/** The page, signed in by the emailed code it offers itself. */
async function open(email: string, locale: Locale = "en-GB"): Promise<{ context: BrowserContext; page: Page; noise: string[] }> {
  const words = DICTIONARIES[locale];
  const context = await browser!.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce", extraHTTPHeaders: newcomer() });
  await dismissBackfill(context);
  await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
  context.setDefaultTimeout(8_000);
  const page = await watched(context);
  const noise = listen(page);
  await page.goto(url(), { waitUntil: "networkidle" });
  await field(page, words["account.email"]).fill(email);
  await press(page, words["account.sendCode"]);
  await field(page, words["account.code"]).fill(await shownCode(page, locale));
  await press(page, words["account.useCode"]);
  await said(page, words["developers.none"]);
  return { context, page, noise };
}

// admits: algorithmic: a pasted key is parsed on the page, and a private one has to stop here and not on a server.
test("a form with a private key, or a wrong address, says so and yields nothing to send", () => {
  expect(readKey(JSON.stringify({ ...KEY, d: "secret", key_ops: ["sign"] }))).toBe("private");
  expect(readKey(JSON.stringify({ ...KEY, key_ops: ["verify"], ext: true }))).toEqual(KEY as never);
  for (const text of ["", "null", "[]", "{", JSON.stringify({ ...KEY, crv: "P-384" }), JSON.stringify({ kty: "RSA" })]) expect(readKey(text)).toBeNull();
  const draft = { ...EMPTY_DRAFT, name: "A", contactEmail: "a@app.example" };
  const list = (origins: string, redirectUris: string) => readDraft({ ...draft, origins, redirectUris });
  expect(list(" https://a.example \n\nhttps://b.example:8443\n", "https://a.example/cb")).toMatchObject({
    details: { origins: ["https://a.example", "https://b.example:8443"], redirectUris: ["https://a.example/cb"] },
  });
  for (const bad of ["", "https://a.example/", "https://*.example", "http://a.example", "a.example", "https://a.example\nhttps://a.example"]) {
    expect({ bad, read: list(bad, "https://a.example/cb") }).toEqual({ bad, read: { errors: { origins: "developers.originsNeeded" } } });
  }
  for (const bad of ["https://a.example/#x", "https://a.example/*", "http://a.example/cb", "javascript:alert(1)"]) {
    expect({ bad, read: list("https://a.example", bad) }).toEqual({ bad, read: { errors: { redirectUris: "developers.redirectsNeeded" } } });
  }
  const platform = { ...draft, mode: "bff", proof: "oidc", jwksUri: "https://idp.example/keys", issuer: "https://idp.example", subject: "app" } as const;
  expect(readDraft(platform)).toMatchObject({ details: { auth: expect.not.objectContaining({ audience: expect.anything() }) } });
  expect(readDraft({ ...platform, audience: " https://vercel.com/team " })).toMatchObject({ details: { auth: { audience: "https://vercel.com/team" } } });
  expect(readDraft({ ...platform, audience: "two words" })).toEqual({ errors: { audience: "developers.audienceNeeded" } });
  expect(readDraft({ ...draft, mode: "bff", key: JSON.stringify({ ...KEY, d: "secret" }) })).toEqual({ errors: { key: "developers.keyPrivate" } });
});

describe.skipIf(browser === null)("the developers page in Chrome", () => {
  beforeAll(async () => {
    topology = await startWebTopology();
  }, TIMEOUT_MS);
  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  // admits: integration: the forms, the code, the cards and the focus between them join up only on the page.
  test(
    "a builder registers a browser app, confirms it, changes it and deletes it",
    async () => {
      const { context, page, noise } = await open("ada@example.com");
      await press(page, EN["developers.register"]);
      for (const words of [EN["developers.nameNeeded"], EN["developers.originsNeeded"], EN["developers.redirectsNeeded"]]) await said(page, words);
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);

      await field(page, EN["developers.name"]).fill("Cheap Trains");
      expect(await field(page, EN["developers.contact"]).inputValue()).toBe("ada@example.com");
      await field(page, EN["developers.origins"]).fill("https://cheap-trains.example");
      await field(page, EN["developers.redirects"]).fill("https://cheap-trains.example/signed-in");
      await press(page, EN["developers.register"]);
      await said(page, EN["developers.registered"]);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Cheap Trains");
      expect(await field(page, EN["developers.name"]).inputValue()).toBe("");

      await press(page, EN["developers.sendCode"]);
      const code = await shownCode(page, "en-GB");
      await field(page, EN["account.code"]).fill(code === "000000" ? "111111" : "000000");
      await press(page, EN["developers.useCode"]);
      await said(page, EN["refusal.contact_refused"]);
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await field(page, EN["account.code"]).fill(code);
      await press(page, EN["developers.useCode"]);
      await said(page, EN["developers.active"]);

      await press(page, "Change Cheap Trains");
      await field(page, EN["developers.name"]).first().fill("Cheaper Trains");
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await press(page, EN["developers.save"]);
      await said(page, EN["developers.saved"]);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Cheaper Trains");
      await press(page, "Delete Cheaper Trains");
      await said(page, "Delete Cheaper Trains for good?");
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await press(page, EN["developers.deleteYes"]);
      await said(page, EN["developers.deleted"]);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Your apps");
      await page.reload();
      await said(page, EN["developers.none"]);
      // The browser's own note of the wrong code.
      expect(noise.filter((line) => !line.includes("422"))).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: Welsh runs longer, and the server app's fields and the GitHub card are states of their own.
  test(
    "a builder registers a server app in Welsh, and is asked for GitHub where it is needed",
    async () => {
      const cy = DICTIONARIES["cy-GB"];
      const { context, page } = await open("bob@example.com", "cy-GB");
      await main(page).getByRole("radio", { name: cy["developers.bff"], exact: true }).click();
      await field(page, cy["developers.name"]).fill("Gweinydd");
      await field(page, cy["developers.key"]).fill(JSON.stringify({ ...KEY, d: "secret" }));
      await press(page, cy["developers.register"]);
      await said(page, cy["developers.keyPrivate"]);
      await field(page, cy["developers.key"]).fill(JSON.stringify(KEY));
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await press(page, cy["developers.register"]);
      await said(page, cy["developers.pending_contact"]);
      await main(page).getByRole("radio", { name: cy["developers.bff"], exact: true }).click();
      await main(page).getByRole("radio", { name: cy["developers.proofOidc"], exact: true }).click();
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);

      const portal = (await (await page.request.get(`${url().replace("/developers", "/api/developers")}`)).json()) as { data: object };
      for (const linked of [null, { login: "octocat", createdAt: "2011-01-25T18:44:36Z" }]) {
        await page.unroute("**/api/developers");
        await page.route("**/api/developers", (route) => route.fulfill({ json: { data: { ...portal.data, github: { required: true, linked } } } }));
        await page.goto(`${url()}?github=${linked === null ? "refused" : "linked"}`, { waitUntil: "networkidle" });
        await said(page, cy[linked === null ? "developers.back.refused" : "developers.back.linked"]);
        expect(await button(page, cy["developers.register"]).count()).toBe(linked === null ? 0 : 1);
        expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      }
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: whom the page shows and whose cookie it sends part only in a browser, where an app would be registered to the wrong builder.
  test(
    "an app registered on a page that still shows the last builder is refused, and the page then shows who is signed in",
    async () => {
      const { context, page } = await open("leaver-builder@example.com");
      const fill = async () => {
        await field(page, EN["developers.name"]).fill("Cheap Trains");
        await field(page, EN["developers.origins"]).fill("https://cheap-trains.example");
        await field(page, EN["developers.redirects"]).fill("https://cheap-trains.example/signed-in");
        await press(page, EN["developers.register"]);
      };
      await signInUnseen(page, "arrival-builder@example.com");
      await fill();
      await saysReplaced(page, "arrival-builder@example.com");
      await said(page, EN["developers.none"]);
      expect(await field(page, EN["developers.contact"]).inputValue()).toBe("arrival-builder@example.com");

      // The next app is the new builder's own, and the page does not go on saying that it was refused.
      await fill();
      await said(page, EN["developers.registered"]);
      expect(await main(page).getByText(EN["refusal.passenger_changed"]).count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: BroadcastChannel sign-out in another tab clears a 409 passenger_changed banner only when real tabs share a session cookie and channel.
  test(
    "signing out in another tab clears the passenger_changed refusal banner",
    async () => {
      const { context, page } = await open("replaced-leaver@example.com");
      await signInUnseen(page, "replaced-arrival@example.com");
      await fillApp(page, "Cheap Trains");
      await press(page, EN["developers.register"]);
      await saysReplaced(page, "replaced-arrival@example.com");

      await signOutElsewhere(page);
      await said(page, EN["developers.signInFirst"]);
      expect(await main(page).getByText(EN["refusal.passenger_changed"]).count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the reply crosses a held request and a change of builder in the same browser, which only a page can stage.
  test(
    "an app reply that arrives after its builder signed out is not shown to the next builder",
    async () => {
      const en = EN;
      const { context, page } = await open("first-builder@example.com");
      await addDevice(context, page);
      await field(page, en["developers.name"]).fill("First Builders App");
      await field(page, en["developers.origins"]).fill("https://first.example");
      await field(page, en["developers.redirects"]).fill("https://first.example/signed-in");
      await press(page, en["developers.register"]);
      await said(page, en["developers.registered"]);

      const save = await holdReply(page, "**/api/developers/apps/*", "PUT");
      await press(page, "Change First Builders App");
      await field(page, en["developers.name"]).first().fill("First Builders Renamed");
      await press(page, en["developers.save"]);
      await save.asked;
      await handOver(page);
      await said(page, en["developers.none"]);
      await save.release();
      expect(await main(page).getByText("First Builders Renamed").count()).toBe(0);
      expect(await main(page).getByText("First Builders App").count()).toBe(0);
      await said(page, en["developers.none"]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: where the focus is when a held reply lands, after a change of builder, exists only on the page.
  test(
    "a deletion that is answered after its builder signed out leaves the next builder's focus alone",
    async () => {
      const { context, page } = await open("deleting-builder@example.com");
      await addDevice(context, page);
      await fillApp(page, "Old App");
      await press(page, EN["developers.register"]);
      await said(page, EN["developers.registered"]);
      const deletion = await holdReply(page, "**/api/developers/apps/*", "DELETE");
      await press(page, "Delete Old App");
      await press(page, EN["developers.deleteYes"]);
      await deletion.asked;

      await handOver(page);
      await said(page, EN["developers.none"]);
      const name = field(page, EN["developers.name"]);
      await name.fill("New App");
      await name.focus();
      await deletion.release();
      expect(await name.evaluate((input) => input === document.activeElement)).toBe(true);
      expect(await main(page).getByText(EN["developers.deleted"]).count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the refusal is about a session the browser no longer holds, and what it would cost is typed on the page.
  test(
    "a refusal that arrives after its builder signed out does not empty the next builder's form",
    async () => {
      const { context, page } = await open("refused-builder@example.com");
      await addDevice(context, page);
      const registration = await holdReply(page, "**/api/developers/apps", "POST", SESSION_OVER);
      await fillApp(page, "Old App");
      await press(page, EN["developers.register"]);
      await registration.asked;

      await handOver(page);
      await said(page, EN["developers.none"]);
      await field(page, EN["developers.name"]).fill("New App");
      await registration.release();
      expect(await field(page, EN["developers.name"]).inputValue()).toBe("New App");
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a late 409 passenger_changed arrives after the next builder signed in on the same tab; only a real browser shows whether onReplaced empties their draft and displays the wrong passenger's refusal.
  test(
    "a late passenger_changed refusal released after the next builder signed in leaves their draft untouched",
    async () => {
      const { context, page } = await open("late-409-builder@example.com");
      await addDevice(context, page);
      const refusal = { status: 409, json: { code: "passenger_changed", status: 409 } };
      const registration = await holdReply(page, "**/api/developers/apps", "POST", refusal);
      await fillApp(page, "Old App");
      await press(page, EN["developers.register"]);
      await registration.asked;

      await handOver(page);
      await said(page, EN["developers.none"]);
      const name = field(page, EN["developers.name"]);
      await name.fill("New App");
      await registration.release();
      expect(await name.inputValue()).toBe("New App");
      expect(await main(page).getByText(EN["refusal.passenger_changed"]).count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: only a browser has a tab to take away, and it would go to GitHub to link the wrong builder's account.
  test(
    "a trip to GitHub that is answered after its builder signed out does not take the next builder there",
    async () => {
      const { context, page } = await open("linking-builder@example.com");
      await addDevice(context, page);
      await context.route("https://github.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>GitHub</title>" }));
      await page.route("**/api/developers", (route) => route.fulfill({ json: { data: { github: { required: true, linked: null }, apps: [] } } }));
      const start = { json: { data: { authorizeUrl: "https://github.com/login/oauth/authorize?state=s1" } } };
      const trip = await holdReply(page, "**/api/developers/github/start", "POST", start);
      await page.reload({ waitUntil: "networkidle" });
      await press(page, EN["developers.githubLink"]);
      await trip.asked;

      await handOver(page);
      await button(page, EN["developers.githubLink"]).waitFor();
      await trip.release();
      expect(page.url()).toBe(url());
      // The next builder's own trip still goes.
      await press(page, EN["developers.githubLink"]);
      await page.waitForURL("https://github.com/**");
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: two passkey-only accounts with the same default label must render distinct identities on /developers across English and Welsh.
  test(
    "tells two passkey-only accounts apart on the developers page in English and Welsh",
    async () => {
      const cy = DICTIONARIES["cy-GB"];
      const origin = url().replace("/developers", "");
      const accountOf = async (page: Page) =>
        ((await (await page.request.get(`${origin}/api/account`)).json()) as { account: { userId: string; passkeys: { id: string; label: string }[] } }).account;

      const first = await browser!.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce", extraHTTPHeaders: newcomer() });
      await dismissBackfill(first);
      await first.addInitScript(() => localStorage.setItem("open-gbr:locale:v1", "en-GB"));
      first.setDefaultTimeout(8_000);
      const pageA = await watched(first);
      await addDevice(first, pageA);
      const noiseA = listen(pageA);
      await pageA.goto(`${origin}/account`, { waitUntil: "networkidle" });
      await press(pageA, EN["account.create"]);
      await main(pageA).getByRole("heading", { name: EN["account.signedIn"], exact: true }).waitFor();
      const alice = await accountOf(pageA);
      await pageA.goto(url(), { waitUntil: "networkidle" });
      await said(pageA, t("en-GB", "ceremony.signedInPasskey", { label: alice.passkeys[0]!.label, id: alice.userId.slice(-6) }));
      expect(await defectsByWidth(pageA)).toEqual(ALL_CLEAN);
      expect(noiseA).toEqual([]);
      await leave(first);

      const second = await browser!.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce", extraHTTPHeaders: newcomer() });
      await dismissBackfill(second);
      await second.addInitScript(() => localStorage.setItem("open-gbr:locale:v1", "cy-GB"));
      second.setDefaultTimeout(8_000);
      const pageB = await watched(second);
      await addDevice(second, pageB);
      const noiseB = listen(pageB);
      await pageB.goto(`${origin}/account`, { waitUntil: "networkidle" });
      await press(pageB, cy["account.create"]);
      await main(pageB).getByRole("heading", { name: cy["account.signedIn"], exact: true }).waitFor();
      const bob = await accountOf(pageB);
      expect(bob.passkeys[0]!.label).toBe(alice.passkeys[0]!.label);
      expect(bob.userId.slice(-6)).not.toBe(alice.userId.slice(-6));
      await pageB.goto(url(), { waitUntil: "networkidle" });
      await said(pageB, t("cy-GB", "ceremony.signedInPasskey", { label: bob.passkeys[0]!.label, id: bob.userId.slice(-6) }));
      expect(await defectsByWidth(pageB)).toEqual(ALL_CLEAN);
      expect(noiseB).toEqual([]);
      await leave(second);
    },
    TIMEOUT_MS,
  );

  // admits: integration: cross-tab BroadcastChannel sign-in resets accountQuery without calling change(false), so only a real multi-tab browser proves over clears before a later sign-out.
  test(
    "clears the stale signed-out banner after another tab signs in and signs out",
    async () => {
      const origin = url().replace("/developers", "");
      const context = await browser!.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce" });
      await dismissBackfill(context);
      await context.addInitScript(() => localStorage.setItem("open-gbr:locale:v1", "en-GB"));
      context.setDefaultTimeout(8_000);
      const page = await watched(context);
      await addDevice(context, page);
      await page.goto(`${origin}/account`, { waitUntil: "networkidle" });
      await press(page, EN["account.create"]);
      await main(page).getByRole("heading", { name: EN["account.signedIn"], exact: true }).waitFor();
      await page.goto(url(), { waitUntil: "networkidle" });
      await said(page, EN["developers.none"]);

      await context.clearCookies();
      await fillApp(page, "Expired Session App");
      await field(page, EN["developers.contact"]).fill("expired@example.com");
      await press(page, EN["developers.register"]);
      await said(page, EN["refusal.unauthenticated"]);

      const other = await context.newPage();
      await addDevice(context, other);
      await other.goto(`${origin}/account`, { waitUntil: "networkidle" });
      await press(other, EN["account.create"]);
      await main(other).getByRole("heading", { name: EN["account.signedIn"], exact: true }).waitFor();
      await said(page, EN["developers.none"]);

      await press(other, EN["account.signOut"]);
      await main(other).getByRole("heading", { name: EN["account.signIn"], exact: true }).waitFor();
      await other.close();
      await page.bringToFront();

      await said(page, EN["developers.signInFirst"]);
      expect(await main(page).getByText(EN["refusal.unauthenticated"], { exact: true }).count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );
});
