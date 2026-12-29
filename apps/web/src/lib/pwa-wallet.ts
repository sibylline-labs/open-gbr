/**
 * Offline-first PWA ticket wallet and Service Worker registration helpers.
 * Safe during SSR (guards all browser globals) with zero Node dependencies.
 */

export interface CachedOfflineTicket {
  readonly utn: string;
  readonly corridorLabel: string;
  readonly fareDisplay: string;
  readonly watermark: string;
  readonly payloadHex: string;
  readonly savedAtIso: string;
}

const STORAGE_KEY = "open-gbr:offline-tickets:v1";
const CACHE_NAME = "open-gbr-tickets-v1";

export function readOfflineTickets(): readonly CachedOfflineTicket[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CachedOfflineTicket =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as Record<string, unknown>).utn === "string" &&
        typeof (item as Record<string, unknown>).corridorLabel === "string",
    );
  } catch {
    return [];
  }
}

export async function saveOfflineTicket(
  ticket: CachedOfflineTicket,
): Promise<readonly CachedOfflineTicket[]> {
  if (typeof window === "undefined") return [];
  const existing = readOfflineTickets().filter((t) => t.utn !== ticket.utn);
  const next = [ticket, ...existing].slice(0, 12);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage quota or private mode: ignore gracefully
  }
  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(
        `/offline-wallet/${encodeURIComponent(ticket.utn)}.json`,
        new Response(JSON.stringify(ticket), {
          headers: { "content-type": "application/json; charset=utf-8" },
        }),
      );
    } catch {
      // Cache API unavailable in insecure context
    }
  }
  return next;
}

export async function clearOfflineTickets(): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  if (typeof caches !== "undefined") {
    try {
      await caches.delete(CACHE_NAME);
    } catch {
      // ignore
    }
  }
}

export function registerPwaServiceWorker(): void {
  if (typeof window === "undefined" || typeof navigator === "undefined") return;
  if (!("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
  });
}
