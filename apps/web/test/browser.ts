/** What the browser tests share: a browser, the Workers behind the site, and the checks every page has to pass. */
import { expect } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { checkPage, watch, type Watched } from "@sibylline-labs/ui/testing";
import axe from "axe-core";
import { chromium, type Browser, type BrowserContext, type Page, type Request, type Route } from "playwright-core";
import { freePort, startTopology, type OutboundHandler, type TopologyHandle } from "../../../scripts/e2e/harness.ts";
import { newcomer } from "../../../tests/e2e/support/site.ts";
import { FILM_OFFERED_KEY } from "../src/lib/film.ts";
import { DICTIONARIES, t, type Locale } from "../src/lib/i18n.ts";
import { SKIN_NAMES, type SkinName } from "../src/lib/sibylline-skin-names.ts";

function cachedChromiumShell(): string | undefined {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    join(homedir(), ".cache", "ms-playwright"),
    join(homedir(), "Library", "Caches", "ms-playwright"),
  ].filter((dir): dir is string => typeof dir === "string" && dir.length > 0 && existsSync(dir));
  for (const root of roots) {
    const dirs = readdirSync(root).filter((name) => name.startsWith("chromium_headless_shell-")).toSorted().toReversed();
    for (const dir of dirs) {
      for (const sub of [
        "chrome-headless-shell-linux64/chrome-headless-shell",
        "chrome-headless-shell-mac-arm64/chrome-headless-shell",
        "chrome-headless-shell-mac-x64/chrome-headless-shell",
      ]) {
        const candidate = join(root, dir, sub);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

/** Google Chrome, else Playwright's own browser. `null` on a machine with neither, and an error in CI. */
export const launchBrowser = (): Promise<Browser | null> =>
  chromium
    .launch({ channel: "chrome" })
    .catch(() => chromium.launch())
    .catch((error: unknown) => {
      const executablePath = cachedChromiumShell();
      if (executablePath) return chromium.launch({ executablePath });
      if (process.env.CI) throw error;
      console.warn("Skipping browser layout checks: Google Chrome is not installed.");
      return null;
    });

const PEPPER = "open-gbr-ui-otp-pepper-0123456789abc";

/** `pinned` holds every Mandate to `localhost`, so the page must be opened there: an address given as an IP is not a site. */
export function startWebTopology({
  pinned = false,
  concierge = false,
  clientSecrets = {},
  darwinSecrets = {},
  outboundService,
}: {
  pinned?: boolean;
  /** Runs the chat Worker too, answering by rule with no model. */
  concierge?: boolean;
  clientSecrets?: Record<string, string>;
  darwinSecrets?: Record<string, string>;
  outboundService?: OutboundHandler;
} = {}): Promise<TopologyHandle> {
  const port = freePort();
  return startTopology({
    port,
    ...(outboundService === undefined ? {} : { outboundService }),
    workers: [
      { appDir: "apps/web" },
      {
        appDir: "apps/gateway",
        // The built Worker holds Mandates to the hosted site unless told otherwise.
        vars: pinned
          ? { PASSKEY_RP_ID: "localhost", PASSKEY_ORIGIN: `http://localhost:${port}` }
          : { PASSKEY_RP_ID: "", PASSKEY_ORIGIN: "" },
        secrets: {
          SESSION_SIGNING_KEY: "open-gbr-ui-session-signing-key-32b",
          TIS_ATTESTATION_KEY: "open-gbr-ui-tis-attestation-key-32b",
        },
      },
      { appDir: "apps/journey" },
      {
        appDir: "apps/darwin-ingest",
        secrets: { TIS_ATTESTATION_KEY: "open-gbr-ui-tis-attestation-key-32b", ...darwinSecrets },
      },
      {
        appDir: "apps/tis",
        vars: { HERA_LOCAL_WORKERD: "1" },
        secrets: { TIS_ATTESTATION_KEY: "open-gbr-ui-tis-attestation-key-32b" },
      },
      {
        appDir: "apps/accounts",
        // A passkey needs a host name, and an IP address is not one.
        vars: {
          HERA_LOCAL_WORKERD: "1",
          EMAIL_FROM: "",
          PASSKEY_RP_ID: "localhost",
          PASSKEY_ORIGIN: `http://localhost:${port}`,
          ACCOUNTS_ALLOW_DEV_OTP: "true",
        },
        secrets: { OTP_PEPPER: PEPPER },
      },
      {
        appDir: "apps/clients",
        vars: {
          HERA_LOCAL_WORKERD: "1",
          EMAIL_FROM: "",
          PASSKEY_ORIGIN: `http://localhost:${port}`,
          ACCOUNTS_ALLOW_DEV_OTP: "true",
        },
        secrets: { OTP_PEPPER: PEPPER, ...clientSecrets },
      },
      {
        appDir: "apps/campaign",
        vars: {
          HERA_LOCAL_WORKERD: "1",
          EMAIL_FROM: "",
          PASSKEY_ORIGIN: `http://localhost:${port}`,
          CAMPAIGN_ALLOW_DEV_OTP: "true",
        },
        secrets: { OTP_PEPPER: PEPPER },
      },
      ...(concierge ? [{ appDir: "apps/chat", vars: { HERA_LOCAL_WORKERD: "1", CHAT_MODE: "deterministic" } }] : []),
    ],
  });
}

/**
 * Chrome's own remarks: on drawing without a graphics card, on the live service, which these Workers do not have, and on
 * passkeys that take ES256 alone, as the accounts Worker and Mandate do.
 */
const EXPECTED = /GL Driver Message|\/api\/live\/|pubKeyCredParams is missing/;

/** Collects what the page logs as an error or a warning, and what it throws. */
export function listen(page: Page): string[] {
  const noise: string[] = [];
  page.on("console", (message) => {
    if (message.type() !== "error" && message.type() !== "warning") return;
    if (!EXPECTED.test(`${message.text()} ${message.location().url}`)) noise.push(message.text());
  });
  page.on("pageerror", (error) => noise.push(String(error)));
  return noise;
}

/** Opens the site as someone who has already been offered its film. */
export async function dismissBackfill(context: BrowserContext): Promise<void> {
  await context.addInitScript((key) => {
    localStorage.setItem(key, "1");
  }, FILM_OFFERED_KEY);
}

/** The largest radius any skin gives. `watch` reads `UI_FRAMES` itself and gives each page its own directory. */
const CORNERS = { maxRadius: 8 } as const;
const journeys = new WeakMap<BrowserContext, Watched[]>();

/** A page whose every state is checked, after each tap and key press. `leave` reads the verdict. */
export async function watched(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  journeys.set(context, [...(journeys.get(context) ?? []), await watch(page, CORNERS)]);
  return page;
}

/** Ends a journey. Every state it passed through has to stand clean, whatever the test was about. */
export async function leave(context: BrowserContext): Promise<void> {
  for (const journey of journeys.get(context) ?? []) expect(await journey.found()).toEqual([]);
  await context.close();
}

/**
 * Waits for a skin change to finish painting. Reduced motion shortens transitions to 0.01ms but does not
 * remove them, and an inherited colour starts a new one at each level of nesting. Transitions inside a
 * closed disclosure finish but stay listed. An animation tied to a scroll position never finishes.
 */
export async function settled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    for (let quiet = 0; quiet < 3; ) {
      await new Promise((painted) => requestAnimationFrame(painted));
      const moving = document.getAnimations().some(({ playState, timeline }) => playState !== "finished" && timeline === document.timeline);
      quiet = moving ? 0 : quiet + 1;
    }
  });
}

/** Everything wrong with the page as it is currently rendered; an empty list is a pass. */
export async function defects(page: Page): Promise<string[]> {
  // From the top, so the sticky masthead is not covering part of a control when axe measures it.
  await page.evaluate(() => window.scrollTo(0, 0));

  const layout = await checkPage(page, CORNERS);
  await page.evaluate(axe.source);
  const violations = await page.evaluate(async () => {
    const results = await (window as unknown as { axe: typeof axe }).axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    });
    return results.violations.map(
      (v) => `axe ${v.id}: ${v.nodes.map((node) => node.target.join(" ")).join(" | ")}`,
    );
  });

  return [...layout, ...violations];
}

async function wear(page: Page, skin: SkinName): Promise<void> {
  await page.evaluate((id) => {
    document.documentElement.dataset.skin = id;
  }, skin);
  await settled(page);
}

/** Audits the page in every skin and leaves it in the one it came in, keyed so one assertion reports them all. */
export async function defectsBySkin(page: Page): Promise<Record<SkinName, string[]>> {
  const found: Record<SkinName, string[]> = { sibylline: [], gbr: [], govuk: [] };
  const worn = await page.evaluate(() => document.documentElement.dataset.skin as SkinName);
  for (const skin of SKIN_NAMES) {
    await wear(page, skin);
    found[skin] = await defects(page);
  }
  await wear(page, worn);
  return found;
}

export const CLEAN: Record<SkinName, string[]> = { sibylline: [], gbr: [], govuk: [] };

const WIDTHS = { 375: 812, 768: 1024, 1280: 840 } as const;
export const ALL_CLEAN = { 375: CLEAN, 768: CLEAN, 1280: CLEAN };

/** The same at a phone's, a tablet's and a desk's width. It ends on the phone's. */
export async function defectsByWidth(page: Page): Promise<Record<string, Record<SkinName, string[]>>> {
  const found: Record<string, Record<SkinName, string[]>> = {};
  for (const [width, height] of Object.entries(WIDTHS)) {
    await page.setViewportSize({ width: Number(width), height });
    found[width] = await defectsBySkin(page);
  }
  await page.setViewportSize({ width: 375, height: 812 });
  return found;
}

/** A device that can make passkeys and says yes to every request. */
export async function addDevice(context: BrowserContext, page: Page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const plug = async () =>
    (
      await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      })
    ).authenticatorId;
  let current = await plug();
  return {
    /** Puts it down and picks up another, which has none of its passkeys. */
    swap: async () => {
      await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: current });
      current = await plug();
    },
  };
}

/** Reads the 6-digit code that a development server shows beside the field. */
export async function shownCode(page: Page, locale: Locale): Promise<string> {
  const note = page.getByRole("main").getByText(DICTIONARIES[locale]["account.codeNoteDev"].split("{code}")[0]!);
  return /\d{6}/.exec(await note.innerText())![0];
}

/** The cookies a page's own requests carry, scripts' eyes or not. */
export const cookiesOf = async (page: Page): Promise<string> =>
  (await page.context().cookies()).map(({ name, value }) => `${name}=${value}`).join("; ");

/** Signs someone else in to the same browser, as another tab would, without the page being told. */
export async function signInUnseen(page: Page, email: string): Promise<void> {
  const origin = new URL(page.url()).origin;
  const ip = newcomer();
  const post = async (path: string, data: object) => {
    const reply = await page.request.post(`${origin}${path}`, { data, headers: { origin, ...ip } });
    expect(reply.ok()).toBe(true);
    return (await reply.json()) as { readonly data?: { readonly devCode: string } };
  };
  await post("/api/auth/sign-out", {});
  const { data } = await post("/api/auth/email/start", { email });
  await post("/api/auth/email/verify", { email, code: data!.devCode });
}

/** Signs the passenger out in another tab, which tells this one. */
export async function signOutElsewhere(page: Page): Promise<void> {
  const words = DICTIONARIES["en-GB"];
  const other = await page.context().newPage();
  await other.goto(`${new URL(page.url()).origin}/account`, { waitUntil: "networkidle" });
  await other.getByRole("main").getByRole("button", { name: words["account.signOut"], exact: true }).click();
  await other.getByRole("main").getByRole("heading", { name: words["account.signIn"], exact: true }).waitFor();
  await other.close();
  await page.bringToFront();
}

/** Waits until the page starts no new request and keeps none open for `idleMs`. */
export async function waitForQuiet(page: Page, idleMs = 400, maxMs = 5_000): Promise<void> {
  const inflight = new Set<Request>();
  let lastActivity = Date.now();
  const start = (req: Request) => {
    inflight.add(req);
    lastActivity = Date.now();
  };
  const done = (req: Request) => {
    inflight.delete(req);
    lastActivity = Date.now();
  };
  page.on("request", start);
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  const deadline = Date.now() + maxMs;
  try {
    while (Date.now() < deadline) {
      if (inflight.size === 0 && Date.now() - lastActivity >= idleMs) return;
      await page.waitForTimeout(50);
    }
  } finally {
    page.off("request", start);
    page.off("requestfinished", done);
    page.off("requestfailed", done);
  }
}

/** Signs a new passenger in on another tab (signing out first when asked), and waits for this tab to hear it and settle. */
export async function signInElsewhere(page: Page, { signOutFirst = false, email }: { signOutFirst?: boolean; email?: string } = {}): Promise<void> {
  const words = DICTIONARIES["en-GB"];
  const context = page.context();
  const other = await context.newPage();
  await other.goto(`${new URL(page.url()).origin}/account`, { waitUntil: "networkidle" });
  if (signOutFirst) {
    await other.getByRole("main").getByRole("button", { name: words["account.signOut"], exact: true }).click();
    await other.getByRole("main").getByRole("heading", { name: words["account.signIn"], exact: true }).waitFor();
  }
  const heard = page.waitForResponse(async (reply) => {
    if (new URL(reply.url()).pathname !== "/api/account" || reply.request().method() !== "GET" || !reply.ok()) return false;
    const body = (await reply.json().catch(() => null)) as { readonly account?: unknown } | null;
    return body?.account !== null && body?.account !== undefined;
  });
  if (email !== undefined) {
    await other.getByLabel(words["account.email"]).fill(email);
    await other.getByRole("main").getByRole("button", { name: words["account.sendCode"], exact: true }).click();
    const code = await shownCode(other, "en-GB");
    await other.getByLabel(words["account.code"]).fill(code);
    await other.getByRole("main").getByRole("button", { name: words["account.useCode"], exact: true }).click();
  } else {
    await addDevice(context, other);
    await other.getByRole("main").getByRole("button", { name: words["account.create"], exact: true }).click();
  }
  await other.getByRole("main").getByRole("heading", { name: words["account.signedIn"], exact: true }).waitFor();
  await other.close();
  await page.bringToFront();
  await heard;
  await page.waitForLoadState("networkidle");
  await waitForQuiet(page);
}

/**
 * Signs the passenger out in another tab, then signs the next one up on the page. That takes a passkey, so the page needs
 * a device: the gateway sends one network ten codes a minute, and the tests share one.
 */
export async function handOver(page: Page): Promise<void> {
  await signOutElsewhere(page);
  await page.getByRole("main").getByRole("button", { name: DICTIONARIES["en-GB"]["account.create"], exact: true }).click();
}

/** What the service says once a session is over. */
export const SESSION_OVER = { status: 401, json: { code: "unauthenticated" } } as const;

/**
 * Holds the reply to the page's next such request until it is let go, and lets later ones through. It is the service's own
 * unless another is given, which then answers the later ones too.
 */
export async function holdReply(page: Page, path: string, method: string, instead?: { readonly status?: number; readonly json: unknown }) {
  const [asked, letGo] = [Promise.withResolvers<Request>(), Promise.withResolvers<void>()];
  let taken = false;
  await page.route(path, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    if (taken) return instead ? route.fulfill(instead) : route.fallback();
    taken = true;
    const reply = instead ?? { response: await route.fetch() };
    asked.resolve(route.request());
    await letGo.promise;
    await route.fulfill(reply);
  });
  return {
    asked: asked.promise,
    /** Lets the reply go, and gives the page time to act on it. */
    release: async () => {
      const held = await asked.promise;
      const arrived = page.waitForResponse((reply) => reply.request() === held);
      letGo.resolve();
      await arrived;
      await page.waitForTimeout(500);
    },
  };
}

/** Holds the page's next such request on its way out, so that the service answers it for whoever is signed in by then. */
export async function holdRequest(page: Page, path: string, method: string) {
  const asked = Promise.withResolvers<Route>();
  let taken = false;
  await page.route(path, (route) => {
    if (taken || route.request().method() !== method) return route.fallback();
    taken = true;
    asked.resolve(route);
  });
  return {
    asked: asked.promise,
    /** Lets the request go, and gives the page time to act on its reply. */
    release: async () => {
      const held = await asked.promise;
      const arrived = page.waitForResponse((reply) => reply.request() === held.request());
      await held.continue();
      await arrived;
      await page.waitForTimeout(500);
    },
  };
}

/** Holds what the device answers to the page's next request to make a passkey or to use one, as a slow passenger would. */
export async function holdDevice(page: Page, kind: "create" | "get") {
  const asked = Promise.withResolvers<void>();
  await page.exposeFunction("deviceAnswered", () => asked.resolve());
  await page.evaluate((held) => {
    const site = window as unknown as { deviceAnswered: () => void; passAnswerOn: () => void };
    const ask = navigator.credentials[held].bind(navigator.credentials);
    navigator.credentials[held] = async (options?: object) => {
      navigator.credentials[held] = ask;
      const credential = await ask(options);
      const passedOn = new Promise<void>((resolve) => (site.passAnswerOn = resolve));
      site.deviceAnswered();
      await passedOn;
      return credential;
    };
  }, kind);
  return {
    asked: asked.promise,
    /** Gives the page the device's answer, and time to act on it. */
    release: async () => {
      await page.evaluate(() => (window as unknown as { passAnswerOn: () => void }).passAnswerOn());
      await page.waitForTimeout(500);
    },
  };
}

/** What the page does from now on that a passenger would notice or the service would: device prompts and requests, in order. */
export async function listenForActs(page: Page): Promise<string[]> {
  const acts: string[] = [];
  page.on("request", (request) => acts.push(`${request.method()} ${new URL(request.url()).pathname}`));
  await page.exposeFunction("prompted", (kind: string) => acts.push(`prompt ${kind}`));
  await page.evaluate(() => {
    const { prompted } = window as unknown as { prompted: (kind: string) => void };
    for (const kind of ["create", "get"] as const) {
      const ask = navigator.credentials[kind].bind(navigator.credentials);
      navigator.credentials[kind] = (options?: object) => {
        prompted(kind);
        return ask(options);
      };
    }
  });
  return acts;
}

/** The page says once, at its top, that it showed somebody else, and then shows who is signed in. */
export async function saysReplaced(page: Page, email: string): Promise<void> {
  const main = page.getByRole("main");
  const refusal = main.getByText(DICTIONARIES["en-GB"]["refusal.passenger_changed"], { exact: true });
  await refusal.waitFor();
  await main.getByText(t("en-GB", "consent.signedInAs", { email }), { exact: true }).waitFor();
  expect([await refusal.count(), await page.evaluate(() => window.scrollY)]).toEqual([1, 0]);
  expect(await defectsByWidth(page)).toEqual(ALL_CLEAN);
}
