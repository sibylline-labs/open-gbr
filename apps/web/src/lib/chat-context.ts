/** What the concierge is told of the page a question is asked on, and the questions it offers there. */
import type { RouteContext } from "../../../chat/src/contract.ts";
import { isStationGroupId } from "@open-gbr/rail-core";
import { t, type Locale } from "./i18n.ts";
import { parseJourneySearch } from "./journey-search.ts";
import { parseLiveSearch } from "./live-search.ts";
import type { PendingOrder } from "./orders.ts";
import type { WalletTicket } from "./pwa-wallet.ts";
import { stationName } from "./stations.ts";

/** What `/support` is opened with. A ticket number is never part of it, because an address is logged. */
export interface SupportSearch {
  readonly from?: string;
  readonly to?: string;
  readonly date?: string;
}

export function parseSupportSearch(raw: Record<string, unknown>): SupportSearch {
  const { from, to, date } = parseJourneySearch(raw);
  return { ...(from ? { from } : {}), ...(to ? { to } : {}), ...(date ? { date } : {}) };
}

const PAGES: Readonly<Record<string, RouteContext["page"]>> = {
  "/": "home",
  "/results": "results",
  "/checkout": "checkout",
  "/tickets": "tickets",
  "/live": "live",
  "/support": "support",
};

const UTN = /^[A-Z0-9]{11}$/;
const ORDER_KEY = /^[A-Za-z0-9:_-]{16,256}$/;

/** A city search holds a group id. The concierge reads station codes only, and refuses a request that has anything else. */
const stationsOnly = ({ from, to, ...rest }: RouteContext): RouteContext => ({
  ...rest,
  ...(from !== undefined && !isStationGroupId(from) ? { from } : {}),
  ...(to !== undefined && !isStationGroupId(to) ? { to } : {}),
});

/** `tickets` and `pendingOrders` are newest first. Only an order's reconcileKey is ever passed, never its pickupSecret. */
export function routeContext(
  pathname: string,
  search: Record<string, unknown>,
  tickets: readonly WalletTicket[] | null,
  pendingOrders: readonly Pick<PendingOrder, "reconcileKey">[] = [],
): RouteContext {
  const page = PAGES[pathname] ?? "other";
  const key = pendingOrders.find(({ reconcileKey }) => ORDER_KEY.test(reconcileKey))?.reconcileKey;
  const pending = key === undefined ? {} : { orderKey: key };
  if (page === "tickets") {
    const newest = tickets?.find(({ trip, utn, ended }) => ended === undefined && trip !== undefined && UTN.test(utn));
    if (newest?.trip === undefined) return { page, ...pending };
    const { from, to, date } = newest.trip;
    return { page, from, to, date, utn: newest.utn, ...pending };
  }
  if (page === "live") {
    const { station, to } = parseLiveSearch(search);
    return { page, ...(station ? { from: station } : {}), ...(to ? { to } : {}), ...pending };
  }
  return page === "home" || page === "other"
    ? { page, ...pending }
    : stationsOnly({ page, ...parseSupportSearch(search), ...pending });
}

/** Where someone starts who has not said where from. */
const EXAMPLE = { from: "PAD", to: "CDF" } as const;

export interface QuickQuestion {
  readonly text: string;
  /** The page, with the stations the question names: their Welsh names are this site's own, and the codes are not in the words. */
  readonly route: RouteContext;
}

/** Questions worth one press on this page, in the passenger's language. */
export function quickQuestions(route: RouteContext, signedIn: boolean, locale: Locale): readonly QuickQuestion[] {
  const { from: start, to: end, ...page } = route;
  const isTrip = start !== undefined && end !== undefined && start !== end;
  const { from, to } = isTrip ? { from: start, to: end } : { from: start ?? EXAMPLE.from, to: start === EXAMPLE.to ? EXAMPLE.from : EXAMPLE.to };
  const names = { from: stationName(from, locale), to: stationName(to, locale) };
  const trip = { ...page, from, to };
  const split = { text: t(locale, "chat.askSplit", names), route: trip };
  const late = { text: t(locale, "chat.askLate", names), route: trip };
  const next = { text: t(locale, "chat.askNext", names), route: { ...page, from } };
  const assist = { text: t(locale, "chat.askAssist"), route };
  const order = route.orderKey !== undefined ? [{ text: t(locale, "chat.askOrder"), route }] : [];
  switch (route.page) {
    case "results":
    case "checkout":
      return isTrip ? [split, { text: t(locale, "chat.askBuy", names), route: trip }, late] : [split, next, assist];
    case "tickets":
      return [
        ...order,
        ...(signedIn && route.utn !== undefined
          ? [
              { text: t(locale, "chat.askClaim"), route },
              { text: t(locale, "chat.askAssistStatus"), route },
              { text: t(locale, "chat.askRefund"), route },
              { text: t(locale, "chat.askChange"), route },
            ]
          : [isTrip ? late : next, assist]),
      ];
    case "live":
      return [next, ...(isTrip ? [late] : []), assist];
    case "support":
      return [...order, split, next, assist];
    default:
      return [split, next, assist];
  }
}
