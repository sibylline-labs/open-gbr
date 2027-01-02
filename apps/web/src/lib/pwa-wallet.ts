/**
 * Offline-first PWA ticket wallet and Service Worker registration helpers.
 * Safe during SSR (guards all browser globals) with zero Node dependencies.
 */

import type { CouponType, Pence, RailcardCode, Rsps3030ItineraryLeg } from "@open-gbr/rail-core";
import type { SeatPreferences } from "./booking.ts";
import type { SignerKind } from "./mandate-signer.ts";

/** The journey a ticket was bought for. It stays on the device. */
export interface StoredTrip {
  readonly from: string;
  readonly to: string;
  readonly date: string;
  readonly departure: string;
  readonly arrival: string;
  readonly farePence: Pence;
  readonly ticketCode: string;
  readonly ticketName: string;
  readonly travelClass: "standard" | "first";
  readonly couponType: CouponType;
  readonly restrictionCode?: string;
  readonly routeDescription?: string;
  /** The trains, in order. Absent on a ticket saved before the wallet kept them. */
  readonly legs?: readonly Rsps3030ItineraryLeg[];
  readonly adults: number;
  readonly children: number;
  /** Zero-based slot when a multi-passenger purchase issues one ticket per passenger under one Mandate. */
  readonly passengerIndex?: number;
  readonly railcard?: RailcardCode;
  readonly passengerName: string;
  readonly seats: SeatPreferences;
  /** How the purchase was approved. A claim on the ticket is approved the same way. */
  readonly signer: SignerKind;
}

export interface WalletTicket {
  readonly utn: string;
  readonly corridorLabel: string;
  readonly fareDisplay: string;
  readonly watermark: string;
  /** The signed 233-character barcode (outward coupon on open returns). */
  readonly payloadHex: string;
  /** Signed 233-character `RET:` barcode sharing `utn` with swapped origin/destination on open returns. */
  readonly returnPayloadHex?: string;
  readonly savedAtIso: string;
  /** Shared by tickets bought together in one checkout so the wallet keeps them in travel order. */
  readonly basketId?: string;
  /** Absent on a specimen saved from the barcode inspector, which no ticketing system issued. */
  readonly trip?: StoredTrip;
  /** What the barcode of a specimen does not say about it. */
  readonly specimen?: Pick<StoredTrip, "ticketName" | "legs">;
  /** Set once the ticket is void. The gateway knows that it ended and not always how, so `ended` stands for either. */
  readonly ended?: {
    readonly how: "refunded" | "changed" | "ended";
    readonly paidBackPence?: Pence;
    /** The UTN of the ticket that took its place. */
    readonly replacedBy?: string;
  };
}

const STORAGE_KEY = "open-gbr:offline-tickets:v1";
const CACHE_NAME = "open-gbr-tickets-v1";

export function readOfflineTickets(): readonly WalletTicket[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is WalletTicket =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as Record<string, unknown>).utn === "string" &&
        typeof (item as Record<string, unknown>).corridorLabel === "string",
    );
  } catch {
    return [];
  }
}

/** Whether the device really kept it. Saving to a full one fails with nothing said. */
export const hasOfflineTicket = (utn: string): boolean => readOfflineTickets().some((ticket) => ticket.utn === utn);

export async function saveOfflineTicket(
  ticket: WalletTicket,
): Promise<readonly WalletTicket[]> {
  if (typeof window === "undefined") return [];
  const existing = readOfflineTickets();
  // A ticket saved again keeps its place, so that one marked as changed stays below the one that replaced it.
  const next = existing.some(({ utn }) => utn === ticket.utn)
    ? existing.map((held) => (held.utn === ticket.utn ? ticket : held))
    : [ticket, ...existing].slice(0, 12);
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

const WALLET_CACHE = "open-gbr-wallet-v1";

/** Stores the wallet page and every file it has loaded, for `sw.js` to serve when there is no signal. */
export async function keepWalletPageOffline(): Promise<void> {
  if (typeof caches === "undefined") return;
  const files = performance
    .getEntriesByType("resource")
    .map(({ name }) => new URL(name))
    .filter(({ origin, pathname }) => origin === window.location.origin && pathname.startsWith("/assets/"))
    .map(({ href }) => href);
  try {
    // Files from an earlier release would only take up room.
    await caches.delete(WALLET_CACHE);
    const cache = await caches.open(WALLET_CACHE);
    await cache.addAll(new Set(files));
    // Last, so the page is never offered without the files it needs.
    await cache.add("/tickets");
  } catch {
    // Already offline, or out of room: the plain offline page still lists the tickets.
  }
}

function register(): void {
  void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
}

export function registerPwaServiceWorker(): void {
  if (typeof window === "undefined" || typeof navigator === "undefined") return;
  if (!("serviceWorker" in navigator)) return;
  // Hydration can finish after the page has loaded, and then `load` never fires again.
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
