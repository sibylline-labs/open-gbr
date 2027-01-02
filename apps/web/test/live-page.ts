/** Opens the live page on a live service whose clock and faults the test controls. */
import { createWireEncoder, scopeDelta, snapBox, type LiveScope, type WireEncoder } from "@open-gbr/live-rail";
import type { Browser, BrowserContext, BrowserContextOptions, Page, WebSocketRoute } from "playwright-core";
import { DICTIONARIES } from "../src/lib/i18n.ts";
import { liveView, parseLiveSearch } from "../src/lib/live-search.ts";
import { dismissBackfill, listen, watched } from "./browser.ts";
import type { LiveService } from "./live-service.ts";

export const EN = DICTIONARIES["en-GB"];
export const T0 = Date.UTC(2026, 11, 30, 12);
export const DESKTOP = { width: 1280, height: 840 } as const;
export const PHONE = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true } as const;

function scopeOf(url: string): LiveScope {
  const { searchParams } = new URL(url);
  const area = searchParams.get("area");
  if (area !== null) return { kind: "area", area };
  const [west, south, east, north] = (searchParams.get("bbox") ?? "").split(",").map(Number);
  return north === undefined ? { kind: "gb" } : snapBox({ west: west!, south: south!, east: east!, north })!;
}

const lastOf = (url: string): string => decodeURIComponent(new URL(url).pathname.split("/").at(-1)!);

/** Puts `service` behind the page's `/api/live/*`. The result moves its clock on and streams what changed. */
export async function connect(page: Page, service: LiveService, onStream: (url: string) => void = () => {}): Promise<(ms: number, isFrozen?: boolean) => void> {
  const sockets = new Map<WebSocketRoute, { readonly scope: LiveScope; readonly encoder: WireEncoder | null }>();
  await page.route("**/api/live/snapshot*", (route) => route.fulfill({ json: service.snapshot(scopeOf(route.request().url())) }));
  await page.route("**/api/live/trains/*", (route) => {
    const train = service.train(lastOf(route.request().url()));
    return route.fulfill(train ? { json: train } : { status: 404, json: { code: "not_found", detail: "Not running" } });
  });
  await page.route("**/api/live/areas/*", (route) => {
    const schematic = service.schematic(lastOf(route.request().url()));
    const { at, feed } = service.snapshot();
    return route.fulfill(
      schematic.nodes.length > 0 ? { json: { at, feed, schematic } } : { status: 404, json: { code: "not_found", detail: "No train seen" } },
    );
  });
  await page.routeWebSocket("**/api/live/stream*", (socket) => {
    onStream(socket.url());
    const scope = scopeOf(socket.url());
    const isCompact = new URL(socket.url()).searchParams.get("frames") === "gzip-compact";
    const encoder = isCompact ? createWireEncoder() : null;
    sockets.set(socket, { scope, encoder });
    socket.onClose(() => void sockets.delete(socket));
    const snap = service.snapshot(scope);
    socket.send(JSON.stringify(encoder ? encoder.snapshot(snap) : snap));
  });
  return (ms, isFrozen) => {
    const delta = service.advance(ms, isFrozen);
    for (const [socket, { scope, encoder }] of sockets) {
      const scoped = scopeDelta(delta, scope);
      socket.send(JSON.stringify(encoder ? encoder.delta(scoped) : scoped));
    }
  };
}

export const main = (page: Page) => page.getByRole("main");
export const badge = (page: Page) => page.getByRole("tabpanel").locator("[data-feed]");
export const panel = (page: Page) => page.getByRole("dialog");
export const map = (page: Page) => page.getByRole("region", { name: EN["map.label"] });
export const mapReport = (page: Page) => page.locator("[data-map-report]");

export interface OpenLive {
  readonly context: BrowserContext;
  readonly page: Page;
  /** What the browser has complained of. */
  readonly noise: string[];
  readonly step: (ms: number, isFrozen?: boolean) => void;
}

/** `at` is where the site runs, and `device` a desktop unless it says otherwise. */
export async function openLivePage(
  browser: Browser,
  at: string,
  path: string,
  service: LiveService,
  device: BrowserContextOptions = { viewport: DESKTOP },
  onStream?: (url: string) => void,
): Promise<OpenLive> {
  const context = await browser.newContext({ reducedMotion: "reduce", ...device });
  await dismissBackfill(context);
  const page = await watched(context);
  const noise = listen(page);
  const step = await connect(page, service, onStream);
  await page.goto(`${at}${path}`);
  await page.evaluate(() => document.fonts.ready);
  // Wait for hydration and the first feed update on feed-backed views so clicks on SSR-rendered controls are not dropped.
  if (liveView(parseLiveSearch(Object.fromEntries(new URL(path, at).searchParams))) !== "board") {
    await badge(page).and(page.locator(':not([data-feed="connecting"])')).waitFor();
  }
  return { context, page, noise, step };
}
