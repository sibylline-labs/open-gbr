import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { CheckoutView } from "../../../clients/src/contract.ts";
import { accountQuery } from "../lib/account.ts";
import { recoverCheckout } from "../lib/checkout.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { fetchOrder, forgetOrder, type OrderNews, type PendingOrder, toWalletTicket, usePendingOrders } from "../lib/orders.ts";
import { hasOfflineTicket } from "../lib/pwa-wallet.ts";
import { stationName } from "../lib/stations.ts";
import { useApp } from "./AppState.tsx";
import { longDate } from "./JourneySummary.tsx";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Status, type StatusTone } from "@/components/ui/status";

const ASK_AGAIN_MS = 5_000;
const ASK_IN_REVIEW_MS = 60_000;
/** How long an order may take to reach the ticketing system. After this, one it has never heard of was never placed. */
const ON_ITS_WAY_MS = 60_000;
/** Matches CheckoutIntentDO's 10m TTL plus 24h post-expiry retention before self-purge. */
const INTENT_RETENTION_MS = (24 * 60 + 10) * 60 * 1000;

const isTerminalCheckout = (view: CheckoutView): boolean =>
  view.kind === "closed" && (view.reason === "settled" || view.reason === "refunded");

const isIntentPastRetention = ({ savedAtIso }: PendingOrder): boolean => {
  const savedAt = Date.parse(savedAtIso);
  return Number.isFinite(savedAt) && Date.now() - savedAt > INTENT_RETENTION_MS;
};

type Standing = "checking" | "review" | "refunded" | "refused" | "issued";
const TONES = { checking: "busy", review: "ask", refunded: "quiet", refused: "quiet", issued: "good" } as const satisfies Record<Standing, StatusTone>;

function standingOf(news: OrderNews | undefined, { savedAtIso }: PendingOrder): Standing {
  switch (news?.status) {
    case "issued":
    case "resolved_retry":
      return "issued";
    case "needs_review":
      return "review";
    case "resolved_refund":
      return "refunded";
    case "refused":
      return "refused";
    case "unknown":
      return Date.now() - Date.parse(savedAtIso) > ON_ITS_WAY_MS ? "refused" : "checking";
    default:
      return "checking";
  }
}

function OrderCard({ locale, order, onIssued }: { readonly locale: Locale; readonly order: PendingOrder; readonly onIssued: () => void }) {
  const { passengerFor, saveTicket, tickets, ticketsComplete } = useApp();
  const { reconcileKey, trip, notBought, replaces, intentId, pickupSecret } = order;
  const { data: account, isError: accountFailed } = useQuery({ ...accountQuery, enabled: intentId !== undefined });
  const reportedIntent = useRef<string | null>(null);
  const settledIntent = useRef<string | null>(null);
  const { data: news } = useQuery({
    queryKey: ["order", reconcileKey],
    queryFn: () => fetchOrder(order),
    staleTime: 0,
    retry: false,
    refetchInterval: ({ state }) => {
      const now = standingOf(state.data, order);
      return now === "checking" ? ASK_AGAIN_MS : now === "review" ? ASK_IN_REVIEW_MS : false;
    },
  });
  const standing = standingOf(news, order);
  const ticket = news?.ticket ?? null;
  useEffect(() => {
    if (intentId === undefined || standing !== "refunded") return;
    if (account == null) {
      reportedIntent.current = null;
      return;
    }
    const attempt = `${account.userId}:${intentId}`;
    if (reportedIntent.current === attempt) return;
    reportedIntent.current = attempt;
    void recoverCheckout(passengerFor(account.userId), intentId, pickupSecret).catch(() => undefined);
  }, [intentId, account, standing, passengerFor, pickupSecret]);
  useEffect(() => {
    if (standing !== "issued") return;
    void (async () => {
      if (ticket !== null) {
        await saveTicket(toWalletTicket(order, ticket), { deviceOnly: true });
        onIssued();
        // A device with no room keeps the order, which is all that can fetch the ticket again.
        if (!hasOfflineTicket(ticket.utn)) return;
        const old = tickets?.find((held) => held.utn === replaces);
        // On the device alone, like the new one: whoever is signed in may not be the one who changed it.
        if (old) await saveTicket({ ...old, ended: { how: "changed", replacedBy: ticket.utn } }, { deviceOnly: true });
        // The old one may be among the account's tickets, which have yet to answer.
        else if (replaces !== undefined && !ticketsComplete) return;
      }
      if (intentId !== undefined && settledIntent.current !== intentId) {
        if (isIntentPastRetention(order)) {
          settledIntent.current = intentId;
        } else {
          if (account === undefined && !accountFailed) return;
          if (account == null) {
            reportedIntent.current = null;
            return;
          }
          const attempt = `${account.userId}:${intentId}`;
          if (reportedIntent.current === attempt) return;
          reportedIntent.current = attempt;
          let terminal = false;
          try {
            terminal = isTerminalCheckout(await recoverCheckout(passengerFor(account.userId), intentId, pickupSecret));
          } catch {
            terminal = false;
          }
          if (!terminal) return;
          settledIntent.current = intentId;
        }
      }
      forgetOrder(reconcileKey);
    })();
    // Once for each order, and again when the account's tickets or session arrive: saving the ticket changes `saveTicket`.
  }, [standing, reconcileKey, ticketsComplete, account, accountFailed]);

  const route = (from: string, to: string) => t(locale, "home.route", { from: stationName(from, locale), to: stationName(to, locale) });
  if (standing === "issued") return null;
  const closed = standing === "refunded" || standing === "refused";
  return (
    <Card render={<li />} className="grid list-none gap-3">
      <div>
        <h2 className="type-h3 wrap-anywhere text-ink">{route(trip.from, trip.to)}</h2>
        <p className="mt-1 text-row text-ink-2">
          {longDate(trip.date, locale)}, <span className="font-mono tabular-nums">{trip.departure}</span>
        </p>
      </div>
      <Status live tone={TONES[standing]}>
        {t(locale, `order.${standing}`)}
      </Status>
      <p className="max-w-copy text-row text-ink">{t(locale, `order.${standing}Note`)}</p>
      {notBought && (
        <p className="max-w-copy text-row text-ink-2">{t(locale, closed ? "order.notBoughtEither" : "order.notBought", { route: route(notBought.from, notBought.to) })}</p>
      )}
      {closed && (
        <Button size="sm" onClick={() => forgetOrder(reconcileKey)} className="justify-self-start">
          {t(locale, "order.dismiss")}
        </Button>
      )}
    </Card>
  );
}

/** The orders that this device is waiting on, above the tickets it has. */
export function PendingOrders({ locale }: { readonly locale: Locale }) {
  const orders = usePendingOrders();
  const [arrived, setArrived] = useState(false);
  return (
    <>
      <div role="status" className="mb-6 empty:hidden">
        {arrived && <Status tone="good">{t(locale, "order.arrived")}</Status>}
      </div>
      {orders.length > 0 && (
        <ul aria-label={t(locale, "order.list")} className="mb-6 grid list-none gap-5 p-0">
          {orders.map((order) => (
            <OrderCard key={order.reconcileKey} locale={locale} order={order} onIssued={() => setArrived(true)} />
          ))}
        </ul>
      )}
    </>
  );
}
