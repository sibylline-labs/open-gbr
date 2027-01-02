/** The account page in real Chrome over the built Workers. See `ui-layout.test.ts` for what it needs to run. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import type { TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { newcomer } from "../../../tests/e2e/support/site.ts";
import { DICTIONARIES, type Locale } from "../src/lib/i18n.ts";
import { ALL_CLEAN, addDevice, defectsByWidth, dismissBackfill, handOver, holdDevice, holdReply, holdRequest, launchBrowser, leave, listen, listenForActs, SESSION_OVER, signInElsewhere, startWebTopology, waitForQuiet, watched } from "./browser.ts";

const EN = DICTIONARIES["en-GB"];
const TIMEOUT_MS = 60_000;
const SESSION = "__Host-open-gbr-session";

const browser = await launchBrowser();
let topology: TopologyHandle;

const url = () => `http://localhost:${new URL(topology.url).port}/account`;
const main = (page: Page) => page.getByRole("main");
const press = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true }).click();
const heading = (page: Page, name: string) => main(page).getByRole("heading", { name, exact: true });
const passkey = (page: Page, name: string) => main(page).getByRole("listitem").filter({ hasText: name });
const focused = (page: Page) => page.evaluate(() => document.activeElement?.textContent);
const measureGaps = (page: Page) =>
  page.evaluate(() => {
    const cards: Array<{ heading: string; gap: number }> = [];
    for (const h2 of document.querySelectorAll("main h2")) {
      const headingRect = h2.getBoundingClientRect();
      if (headingRect.width === 0 || headingRect.height === 0) continue;
      const scope = h2.closest("section, form, [class*='border-hairline-strong']") ?? h2.parentElement;
      if (!scope) continue;
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT);
      walker.currentNode = h2;
      let next = walker.nextNode() as Element | null;
      while (next) {
        if (next.matches("section, ul, ol, fieldset, [role=alert], [role=status], button, input, label, a")) break;
        if (next.tagName === "P") {
          const noteRect = next.getBoundingClientRect();
          cards.push({
            heading: h2.textContent?.trim() ?? "",
            gap: Math.round((noteRect.top - headingRect.bottom) * 10) / 10,
          });
          break;
        }
        next = walker.nextNode() as Element | null;
      }
    }
    return cards;
  });

async function open(locale: Locale = "en-GB") {
  const context = await browser!.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce", extraHTTPHeaders: newcomer() });
  await dismissBackfill(context);
  await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
  context.setDefaultTimeout(8_000);
  const page = await watched(context);
  const noise = listen(page);
  await page.goto(url(), { waitUntil: "networkidle" });
  return { context, page, noise };
}

describe.skipIf(browser === null)("the account page in Chrome", () => {
  beforeAll(async () => {
    topology = await startWebTopology();
  }, TIMEOUT_MS);
  afterAll(async () => {
    await browser?.close();
    await topology?.dispose();
  }, TIMEOUT_MS);

  // admits: integration: only a browser makes a passkey, keeps a cookie its scripts cannot read, and shares it with a second tab.
  test(
    "a passenger signs up with a passkey, stays signed in, adds another and signs out",
    async () => {
      const { context, page, noise } = await open();
      const device = await addDevice(context, page);
      await press(page, EN["account.create"]);
      await heading(page, EN["account.signedIn"]).waitFor();
      expect(await focused(page)).toBe(EN["account.signedIn"]);
      const session = (await context.cookies()).find(({ name }) => name === SESSION)!;
      expect(session).toMatchObject({ domain: "localhost", path: "/", httpOnly: true, secure: true, sameSite: "Lax" });
      expect(await page.evaluate(() => document.cookie)).not.toContain("open-gbr-session");

      const tab = await context.newPage();
      await tab.goto(url());
      await heading(tab, EN["account.signedIn"]).waitFor();

      // This device holds one already, so it refuses to make a second.
      await page.bringToFront();
      await press(page, EN["account.add"]);
      await main(page).getByRole("alert").filter({ hasText: EN["refusal.passkey_held"] }).waitFor();
      await device.swap();
      await page.getByLabel(EN["account.label"]).fill("Work laptop");
      await press(page, EN["account.add"]);
      await passkey(page, "Work laptop").waitFor();
      expect(await main(page).getByRole("listitem").count()).toBe(2);
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);

      await press(page, EN["account.signOut"]);
      await heading(page, EN["account.signIn"]).waitFor();
      expect(await focused(page)).toBe(EN["account.signIn"]);
      expect((await context.cookies()).map(({ name }) => name)).not.toContain(SESSION);
      await tab.reload();
      await heading(tab, EN["account.signIn"]).waitFor();
      // A copy of the cookie opens nothing once its session has ended.
      await context.addCookies([session]);
      await tab.reload();
      await heading(tab, EN["account.signIn"]).waitFor();

      await page.bringToFront();
      await press(page, EN["account.signInPasskey"]);
      await passkey(page, "Work laptop").waitFor();
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: which controls a row offers, where the focus goes when one closes, and the longer Welsh text in every skin show only in a browser.
  test.each(["en-GB", "cy-GB"] as const)(
    "a passenger renames a passkey, then removes it, but not the only way in (%s)",
    async (locale) => {
      const copy = DICTIONARIES[locale];
      const named = (key: "account.passkeyRenameNamed" | "saved.removeNamed", name: string) => copy[key].replace("{name}", name);
      const { context, page, noise } = await open(locale);
      const device = await addDevice(context, page);
      await press(page, copy["account.create"]);
      await main(page).getByText(copy["account.passkeyOnly"]).waitFor();
      expect(await main(page).getByRole("button", { name: named("saved.removeNamed", copy["account.passkeyDefault"]) }).count()).toBe(0);
      if (locale === "cy-GB") {
        const text = await main(page).innerText();
        expect(text).toContain("Cod pas");
        expect(text).not.toContain("Passkey");
        expect(text).not.toMatch(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/);
      }
      await device.swap();
      await page.getByLabel(copy["account.label"]).fill("Phone");
      await press(page, copy["account.add"]);
      await passkey(page, "Phone").waitFor();
      expect(await main(page).getByText(copy["account.passkeyOnly"]).count()).toBe(0);

      await press(page, named("account.passkeyRenameNamed", "Phone"));
      const field = passkey(page, "Phone").getByLabel(copy["account.label"]);
      expect(await field.inputValue()).toBe("Phone");
      await field.fill(" ");
      await press(page, copy["account.passkeySave"]);
      await main(page).getByText(copy["account.passkeyNameNeeded"]).waitFor();
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      const long = "Theoldphonethatwasleftonthe0742fromPaddingtontoCardiffCentral";
      await field.fill(long);
      await field.press("Enter");
      await main(page).getByText(copy["account.passkeyRenamed"]).waitFor();
      expect(await focused(page)).toBe(copy["account.passkeyRename"]);
      expect(await main(page).getByText(copy["account.passkeyAdded"], { exact: true }).count()).toBe(0);

      await press(page, named("saved.removeNamed", long));
      const asked = copy["account.passkeyRemoveHeading"].replace("{name}", long);
      expect(await focused(page)).toBe(asked);
      await page.route("**/api/account/passkeys/*", (route) => route.fulfill({ status: 403, json: { code: "reauth_required" } }));
      await press(page, copy["account.passkeyRemoveConfirm"]);
      await main(page).getByRole("button", { name: copy["account.signInAgain"], exact: true }).waitFor();
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await page.unroute("**/api/account/passkeys/*");
      await press(page, copy["account.passkeyRemoveConfirm"]);
      await main(page).getByText(copy["account.passkeyRemoved"].replace("{name}", long)).waitFor();
      expect(await main(page).getByRole("listitem").filter({ hasText: long }).count()).toBe(0);
      expect(await focused(page)).toBe(copy["account.passkeys"]);
      await main(page).getByText(copy["account.passkeyOnly"]).waitFor();
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);

      // A reply that comes after the passenger has signed out must not put their account back on the page.
      const [answered, held] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      await page.route("**/api/account/passkeys/*", async (route) => {
        const response = await route.fetch();
        answered.resolve();
        await held.promise;
        await route.fulfill({ response });
      });
      await press(page, named("account.passkeyRenameNamed", copy["account.passkeyDefault"]));
      const late = page.waitForResponse("**/api/account/passkeys/*");
      await press(page, copy["account.passkeySave"]);
      await answered.promise;
      await press(page, copy["account.signOut"]);
      await heading(page, copy["account.signIn"]).waitFor();
      await main(page).getByText(copy["account.signedOut"]).waitFor();
      held.resolve();
      await (await late).finished();
      await page.waitForTimeout(200);
      expect(await heading(page, copy["account.signedIn"]).count()).toBe(0);
      await page.unroute("**/api/account/passkeys/*");

      // The device still holds the key it was removed from, and signing in with it opens nothing.
      await press(page, copy["account.signInPasskey"]);
      await main(page).getByText(copy["refusal.sign_in_refused"]).waitFor();
      expect(await main(page).getByText(copy["account.signedOut"]).count()).toBe(0);
      expect(noise.filter((line) => !/status of 40[13]/.test(line))).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the emailed code, its refusal and the forms that ask for it join up only on the page, and Welsh runs longer.
  test(
    "a passenger signs in with an emailed code, and is told what went wrong, in Welsh",
    async () => {
      const cy = DICTIONARIES["cy-GB"];
      const { context, page } = await open("cy-GB");
      await press(page, cy["account.sendCode"]);
      await main(page).getByText(cy["account.emailNeeded"]).waitFor();
      await page.getByLabel(cy["account.email"]).fill("Ada@Example.com");
      const started = page.waitForResponse((reply) => reply.url().endsWith("/api/auth/email/start") && reply.request().method() === "POST");
      await press(page, cy["account.sendCode"]);
      const { attempt } = (await (await started).json()) as { attempt: string };
      expect(attempt).toMatch(/^[0-9a-f-]{36}$/);
      const note = main(page).getByText(cy["account.codeNoteDev"].split("{code}")[0]!);
      const code = /\d{6}/.exec(await note.innerText())![0];
      const field = page.getByLabel(cy["account.code"]);
      await field.fill(code === "000000" ? "111111" : "000000");
      await press(page, cy["account.useCode"]);
      await main(page).getByText(cy["refusal.code_refused"]).waitFor();
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await field.fill(code);
      expect(await main(page).getByText(cy["refusal.code_refused"]).count()).toBe(0);
      // Every request here shares one loopback address, so only the attempt itself reaches the code that was sent.
      const verifying = page.waitForRequest((request) => request.url().endsWith("/api/auth/email/verify") && request.method() === "POST");
      await field.press("Enter");
      expect((await verifying).postDataJSON()).toMatchObject({ code, attempt });
      await main(page).getByText("ada@example.com").waitFor();
      await main(page).getByText(cy["account.noPasskeys"]).waitFor();
      expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a reply that was slow or lost arrives after the session has changed, and only a browser holds both the cookie and the page to it.
  test(
    "the page and the cookie agree when a read is slow, fails, or finds the session gone",
    async () => {
      const { context, page } = await open();
      const signIn = async () => {
        await page.getByLabel(EN["account.email"]).fill("slow@example.com");
        await press(page, EN["account.sendCode"]);
        const code = /\d{6}/.exec(await main(page).getByText(EN["account.codeNoteDev"].split("{code}")[0]!).innerText())![0];
        await page.getByLabel(EN["account.code"]).fill(code);
        await press(page, EN["account.useCode"]);
      };
      const held = async () => (await context.cookies()).some(({ name }) => name === SESSION);

      // The sign-in works and the read after it does not. The page must not call that a failed sign-in.
      await page.route("**/api/account", (route) => route.fulfill({ status: 401, json: { code: "accounts_unavailable" } }));
      await signIn();
      await main(page).getByRole("alert").filter({ hasText: EN["refusal.accounts_unavailable"] }).waitFor();
      expect(await held()).toBe(true);
      await page.unroute("**/api/account");
      await press(page, EN["account.retry"]);
      await heading(page, EN["account.signedIn"]).waitFor();

      // A read sent before the sign-out answers after it.
      const { promise: sent, resolve: onSent } = Promise.withResolvers<void>();
      let reads = 0;
      await page.route("**/api/account", async (route) => {
        const reply = await route.fetch();
        reads += 1;
        if (reads === 1) {
          onSent();
          await Bun.sleep(1_000);
        }
        await route.fulfill({ response: reply }).catch(() => {});
      });
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
      await sent;
      await press(page, EN["account.signOut"]);
      await main(page).getByText(EN["account.signedOut"]).waitFor();
      await Bun.sleep(1_200);
      expect(await heading(page, EN["account.signIn"]).count()).toBe(1);
      expect(await held()).toBe(false);
      await page.unroute("**/api/account");

      // The session ends somewhere else while this page still shows it.
      await signIn();
      await heading(page, EN["account.signedIn"]).waitFor();
      await context.clearCookies({ name: SESSION });
      await press(page, EN["account.add"]);
      await main(page).getByText(EN["refusal.unauthenticated"]).waitFor();
      await heading(page, EN["account.signIn"]).waitFor();
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the refusals are about a session the browser no longer holds, and what they would cost is typed on the page.
  test(
    "refusals that arrive after a passenger signed out do not empty the next one's form",
    async () => {
      const { context, page } = await open();
      await addDevice(context, page);
      await press(page, EN["account.create"]);
      await heading(page, EN["account.signedIn"]).waitFor();
      const adding = await holdReply(page, "**/api/account/passkeys/start", "POST", SESSION_OVER);
      const renaming = await holdReply(page, "**/api/account/passkeys/*", "PATCH", SESSION_OVER);
      await press(page, EN["account.add"]);
      await adding.asked;
      await press(page, EN["account.passkeyRenameNamed"].replace("{name}", "Passkey"));
      await press(page, EN["account.passkeySave"]);
      await renaming.asked;

      await handOver(page);
      await heading(page, EN["account.signedIn"]).waitFor();
      const label = page.getByLabel(EN["account.label"]);
      await label.fill("My phone");
      for (const [refusal, reply] of Object.entries({ adding, renaming })) {
        await reply.release();
        expect({ refusal, typed: await label.inputValue() }).toEqual({ refusal, typed: "My phone" });
      }
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the session, the device's prompt and the next passenger's half-typed form meet only in a browser.
  test.each(["start", "prompt", "finish"] as const)(
    "a new passkey whose passenger signs out at its %s asks nothing more of the next one",
    async (step) => {
      const { context, page } = await open();
      const device = await addDevice(context, page);
      await press(page, EN["account.create"]);
      await heading(page, EN["account.signedIn"]).waitFor();
      await device.swap();
      const held = step === "prompt" ? await holdDevice(page, "create") : await holdReply(page, `**/api/account/passkeys/${step}`, "POST");
      await press(page, EN["account.add"]);
      await held.asked;

      await handOver(page);
      await heading(page, EN["account.signedIn"]).waitFor();
      const label = page.getByLabel(EN["account.label"]);
      await label.fill("My phone");
      const acts = await listenForActs(page);
      await held.release();
      expect({ acts, typed: await label.inputValue() }).toEqual({ acts: [], typed: "My phone" });
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: the BroadcastChannel session bump, unmounted sign-out view and WebAuthn prompt meet only in a browser over the built Workers.
  test.each([
    ["sign in", "/api/auth/passkey/start", EN["account.signInPasskey"], "start"],
    ["sign up", "/api/auth/passkey/register/start", EN["account.create"], "start"],
    ["sign in", "get", EN["account.signInPasskey"], "prompt"],
    ["sign up", "create", EN["account.create"], "prompt"],
  ] as const)(
    "a %s whose passenger signs in elsewhere at its %s sends nothing more to the new session",
    async (kind, target, button, step) => {
      const { context, page } = await open();
      await addDevice(context, page);
      if (kind === "sign in" && step === "prompt") {
        // Give the device an account passkey to assert so the prompt resolves and hits the post-prompt guard.
        await press(page, EN["account.create"]);
        await heading(page, EN["account.signedIn"]).waitFor();
        await press(page, EN["account.signOut"]);
        await heading(page, EN["account.signIn"]).waitFor();
      }
      const held = step === "prompt" ? await holdDevice(page, target as "get" | "create") : await holdReply(page, `**${target}`, "POST");
      await press(page, button);
      await held.asked;

      await signInElsewhere(page);
      await heading(page, EN["account.signedIn"]).waitFor();
      const acts = await listenForActs(page);
      await held.release();
      expect(acts).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: a finish or verify that already replaced the cookie must refresh this tab even when another tab changed the session while it was in flight.
  test.each([
    ["sign up", "/api/auth/passkey/register/finish", EN["account.create"], "bob-signup@example.com"],
    ["sign in", "/api/auth/passkey/verify", EN["account.signInPasskey"], "bob-signin@example.com"],
  ] as const)(
    "an in-flight %s completion that replaces the cookie refreshes this tab even after another tab signed in",
    async (kind, path, button, otherEmail) => {
      const { context, page } = await open();
      await addDevice(context, page);
      if (kind === "sign in") {
        await press(page, EN["account.create"]);
        await heading(page, EN["account.signedIn"]).waitFor();
        await press(page, EN["account.signOut"]);
        await heading(page, EN["account.signIn"]).waitFor();
      }
      const held = await holdRequest(page, `**${path}`, "POST");
      await press(page, button);
      await held.asked;

      await signInElsewhere(page, { email: otherEmail });
      await main(page).getByText(otherEmail).waitFor();
      await held.release();
      await waitForQuiet(page);
      // The server replaced the cookie with the passkey account, so the page must not stay showing the email account.
      expect(await main(page).getByText(otherEmail).count()).toBe(0);
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: BroadcastChannel state across two tabs and a deleted-account banner live only in a real browser.
  test(
    "signing in from another tab clears a deleted-account notice before a later sign-out",
    async () => {
      const { context, page, noise } = await open();
      await addDevice(context, page);
      await press(page, EN["account.create"]);
      await heading(page, EN["account.signedIn"]).waitFor();

      await press(page, EN["saved.data.delete"]);
      await press(page, EN["saved.data.confirm"]);
      await heading(page, EN["account.signIn"]).waitFor();
      await main(page).getByText(EN["account.deleted"]).waitFor();

      const tab = await context.newPage();
      await addDevice(context, tab);
      await tab.goto(url(), { waitUntil: "networkidle" });
      await press(tab, EN["account.create"]);
      await heading(tab, EN["account.signedIn"]).waitFor();
      await heading(page, EN["account.signedIn"]).waitFor();

      await press(tab, EN["account.signOut"]);
      await heading(tab, EN["account.signIn"]).waitFor();
      await heading(page, EN["account.signIn"]).waitFor();
      expect(await main(page).getByText(EN["account.deleted"]).count()).toBe(0);
      expect(await main(page).getByText(EN["account.signedOut"]).count()).toBe(0);
      expect(await main(page).getByText(EN["refusal.unauthenticated"]).count()).toBe(0);
      expect(noise).toEqual([]);
      await tab.close();
      await leave(context);
    },
    TIMEOUT_MS,
  );

  // admits: integration: computed vertical gaps between card headings and their introductory notes depend on real CSS grid layout, tokens and font metrics in both English and Welsh at desktop and mobile widths.
  test.each(["en-GB", "cy-GB"] as const)(
    "every card on /account keeps the same gap between its heading and first line (%s)",
    async (locale) => {
      const copy = DICTIONARIES[locale];
      const travelDate = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      const origin = `http://localhost:${new URL(topology.url).port}`;

      const context = await browser!.newContext({ viewport: { width: 1280, height: 840 }, reducedMotion: "reduce" });
      await dismissBackfill(context);
      await context.addInitScript((saved) => localStorage.setItem("open-gbr:locale:v1", saved), locale);
      context.setDefaultTimeout(10_000);
      const page = await watched(context);
      const noise = listen(page);

      // Buy one guest ticket so SaveTickets appears on /account once signed in.
      await page.goto(`${origin}/results?from=PAD&to=PNZ&date=${travelDate}&time=10:00&adults=1&children=0&type=single`, { waitUntil: "networkidle" });
      await main(page).getByRole("link", { name: copy["results.continue"] }).click();
      await main(page).getByRole("button", { name: copy["checkout.test"] }).click();
      await page.getByRole("dialog", { name: copy["demo.modalTitle"] }).getByRole("button", { name: copy["demo.confirm"] }).click();
      await page.waitForURL("**/tickets");
      await main(page).getByRole("article").first().waitFor();

      await page.goto(url(), { waitUntil: "networkidle" });
      await heading(page, copy["account.new"]).waitFor();
      await page.evaluate(() => document.fonts.ready);

      const signedOutGaps: Record<string, Array<{ heading: string; gap: number }>> = {};
      for (const viewport of [
        { width: 1280, height: 840 },
        { width: 375, height: 812 },
      ]) {
        await page.setViewportSize(viewport);
        await page.evaluate(() => window.scrollTo(0, 0));
        const measured = await measureGaps(page);
        expect(measured.map(({ heading: text }) => text)).toEqual([copy["account.new"]]);
        signedOutGaps[String(viewport.width)] = measured;
      }

      // Sign in by email so "You are signed in" shows its address note alongside SaveTickets and all saved-data cards.
      await page.setViewportSize({ width: 1280, height: 840 });
      await page.getByLabel(copy["account.email"]).fill(`gap-${locale}@example.com`);
      await press(page, copy["account.sendCode"]);
      const note = main(page).getByText(copy["account.codeNoteDev"].split("{code}")[0]!);
      const code = /\d{6}/.exec(await note.innerText())![0];
      await page.getByLabel(copy["account.code"]).fill(code);
      await press(page, copy["account.useCode"]);
      await heading(page, copy["account.signedIn"]).waitFor();
      await heading(page, copy["wallet.saveHeading"]).waitFor();
      await page.getByText(`gap-${locale}@example.com`).waitFor();
      await main(page).getByText(copy["saved.railcards.none"]).waitFor();
      await main(page).getByText(copy["saved.commutes.none"]).waitFor();
      await main(page).getByText(copy["saved.apps.none"]).waitFor();
      await page.evaluate(() => document.fonts.ready);

      const mismatches: Array<{ viewport: number; heading: string; gap: number; expected: number }> = [];
      for (const viewport of [
        { width: 1280, height: 840 },
        { width: 375, height: 812 },
      ]) {
        await page.setViewportSize(viewport);
        await page.evaluate(() => window.scrollTo(0, 0));
        const signedIn = await measureGaps(page);
        expect(signedIn.length).toBe(9);
        const all = [...(signedOutGaps[String(viewport.width)] ?? []), ...signedIn];
        const expected = signedIn.find(({ heading: text }) => text === copy["account.signedIn"])!.gap;
        for (const card of all) {
          if (Math.abs(card.gap - expected) > 0.5) {
            mismatches.push({ viewport: viewport.width, heading: card.heading, gap: card.gap, expected });
          }
        }
      }
      expect(mismatches).toEqual([]);

      if (!process.env.UI_FRAMES) {
        expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
      }
      expect(noise).toEqual([]);
      await leave(context);
    },
    TIMEOUT_MS,
  );
});
