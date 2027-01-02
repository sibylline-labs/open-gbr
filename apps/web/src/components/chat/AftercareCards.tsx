/**
 * Inline Aftercare cards for the Help drawer and `/support`:
 *  - Passenger Assist confirmation / timeout state (with NRCoT 21.1/21.2 Turn-Up-and-Go rights)
 *  - Slide 11 indeterminate order status (with out-of-band ticket collection using browser-only pickupSecret)
 *  - Exact integer-pence refund and booking-change quote breakdowns
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { formatGbp } from "@open-gbr/rail-core";
import type {
  AssistStatusResult,
  ChangeQuoteResult,
  OrderStatusResult,
  RefundQuoteResult,
} from "../../../../chat/src/aftercare-tools.ts";
import { UNKNOWN_OPERATOR } from "../../../../tis/src/contract.ts";
import { accountQuery } from "../../lib/account.ts";
import { t, type Locale } from "../../lib/i18n.ts";
import { operatorName } from "../../lib/operators.ts";
import { reportRefundedIntent, settleIssuedOrder } from "../../lib/order-recovery.ts";
import { fetchOrder, usePendingOrders } from "../../lib/orders.ts";
import { QuoteLines } from "../AftercareParts.tsx";
import { useApp } from "../AppState.tsx";
import { longDate } from "../JourneySummary.tsx";
import { Problem } from "../Problem.tsx";
import { ChatCard } from "./ToolCards.tsx";
import { Button, buttonVariants } from "@/components/ui/button";
import { Status, type StatusTone } from "@/components/ui/status";

const ASSIST_TONES = {
  submitted: "busy",
  amended: "busy",
  confirmed: "good",
  pending_timeout: "bad",
  cancelled: "quiet",
} as const satisfies Record<AssistStatusResult["requests"][number]["status"], StatusTone>;

const answerTime = (at: string, locale: Locale): string => {
  const parsed = new Date(at);
  if (Number.isNaN(parsed.getTime())) return at;
  return new Intl.DateTimeFormat(locale, {
    timeZone: "Europe/London",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(parsed);
};

export function AssistStatusCard({ locale, result }: { readonly locale: Locale; readonly result: AssistStatusResult }) {
  const baseTurnUpId = useId();
  const requests = result.requests.slice(0, 3);
  return (
    <ChatCard title={t(locale, "chat.tool.rail_get_assist_status")}>
      {requests.length === 0 ? (
        <p className="text-ink">{t(locale, "chat.assist.none")}</p>
      ) : (
        <ul className="grid list-none gap-4 p-0">
          {requests.map((request) => {
            const turnUpHeadingId = `${baseTurnUpId}-${request.requestId}`;
            return (
              <li key={request.requestId} data-assist-status={request.status} className="grid gap-2.5 border-t border-hairline pt-3 first:border-t-0 first:pt-0">
                <p className="text-ui text-ink-2">
                  {t(locale, request.leg === "outward" ? "results.outward" : "results.inward")} &middot; {longDate(request.date, locale)}
                </p>
                <Status tone={ASSIST_TONES[request.status]}>
                  {t(locale, `assist.${request.status}`, { time: answerTime(request.answerBy, locale) })}
                </Status>
                {request.trains.length > 1 && request.status !== "confirmed" && request.status !== "cancelled" && (
                  <ul className="grid list-none gap-1 p-0 text-ui text-ink-2">
                    {request.trains.map(({ from, operator, departs, acknowledged }) => (
                      <li key={`${from}${departs}`}>
                        <span className="font-mono tabular-nums">{departs}</span>{" "}
                        {t(locale, acknowledged ? "assist.trainAnswered" : "assist.trainWaiting", {
                          operator: operator === UNKNOWN_OPERATOR ? t(locale, "assist.unknownOperator") : operatorName(operator),
                        })}
                      </li>
                    ))}
                  </ul>
                )}
                {request.status === "pending_timeout" && (
                  <section
                    aria-labelledby={turnUpHeadingId}
                    className="grid gap-1.5 rounded-sm border border-warn bg-sunken p-3 text-ui text-ink"
                  >
                    <p id={turnUpHeadingId} className="font-semibold">
                      {t(locale, "assist.turnUpHeading")}
                    </p>
                    <p>{t(locale, "assist.turnUp")}</p>
                    <p className="text-ink-2">{t(locale, "assist.turnUpOpen")}</p>
                  </section>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Link to="/tickets" className={buttonVariants({ className: "justify-self-start" })}>
        {t(locale, "chat.assist.manage")}
      </Link>
    </ChatCard>
  );
}

type OrderStanding = "checking" | "review" | "issued" | "refunded" | "refused" | "unknown";

const ORDER_TONES = {
  checking: "busy",
  review: "ask",
  issued: "good",
  refunded: "quiet",
  refused: "quiet",
  unknown: "quiet",
} as const satisfies Record<OrderStanding, StatusTone>;

function standingFor(status: OrderStatusResult["status"]): OrderStanding {
  switch (status) {
    case "pending":
    case "reconciling":
      return "checking";
    case "needs_review":
      return "review";
    case "issued":
    case "resolved_retry":
      return "issued";
    case "resolved_refund":
      return "refunded";
    case "refused":
      return "refused";
    case "unknown":
      return "unknown";
  }
}

type OrderNoticeKey = "chat.order.storageFull" | "chat.order.pendingRecovery" | "chat.order.unavailable";

export function OrderStatusCard({ locale, result }: { readonly locale: Locale; readonly result: OrderStatusResult }) {
  const { passengerFor, saveTicket, tickets, ticketsComplete, isOffline } = useApp();
  const pendingOrders = usePendingOrders();
  const localOrder = pendingOrders.find((order) => order.reconcileKey === result.reconcileKey);
  const { data: account, isError: accountFailed } = useQuery({
    ...accountQuery,
    enabled: localOrder?.intentId !== undefined,
  });
  const [liveStatus, setLiveStatus] = useState<OrderStatusResult["status"]>(result.status);
  const [collecting, setCollecting] = useState(false);
  const [collectedUtn, setCollectedUtn] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ readonly key: OrderNoticeKey; readonly tone: StatusTone } | null>(null);
  const [error, setError] = useState<unknown>(null);

  const standing = standingFor(liveStatus);
  const statusLabel =
    standing === "issued"
      ? t(locale, "chat.order.ready")
      : standing === "unknown"
        ? t(locale, "chat.order.unknown")
        : t(locale, `order.${standing}`);
  const noteText =
    standing === "issued"
      ? t(locale, "chat.order.readyNote")
      : standing === "unknown"
        ? t(locale, "chat.order.unknownNote")
        : t(locale, `order.${standing}Note`);

  const collect = async () => {
    if (localOrder === undefined || collecting) return;
    setCollecting(true);
    setError(null);
    setNotice(null);
    try {
      const news = await fetchOrder(localOrder);
      setLiveStatus(news.status);
      if (news.status === "resolved_refund") {
        await reportRefundedIntent(localOrder, { account, passengerFor });
        return;
      }
      if (news.status !== "issued" && news.status !== "resolved_retry") {
        return;
      }
      const res = await settleIssuedOrder(localOrder, news.ticket, {
        saveTicket,
        tickets,
        ticketsComplete,
        passengerFor,
        account,
        accountFailed,
      });
      if (res.outcome === "storage_full") {
        setNotice({ key: "chat.order.storageFull", tone: "bad" });
        return;
      }
      if (res.utn === null) {
        setNotice({ key: "chat.order.unavailable", tone: "ask" });
        return;
      }
      setCollectedUtn(res.utn);
      if (res.outcome !== "settled") {
        setNotice({ key: "chat.order.pendingRecovery", tone: "ask" });
      }
    } catch (reason) {
      setError(reason);
    } finally {
      setCollecting(false);
    }
  };

  return (
    <div data-order-status={liveStatus}>
      <ChatCard title={t(locale, "chat.tool.rail_check_order_status")}>
        <Status tone={ORDER_TONES[standing]}>{statusLabel}</Status>
        <p className="text-ink">{noteText}</p>
        {collectedUtn !== null && <Status tone="good">{t(locale, "chat.order.collected", { utn: collectedUtn })}</Status>}
        {notice !== null && <Status tone={notice.tone}>{t(locale, notice.key)}</Status>}
        {error !== null && <Problem locale={locale} error={error} />}
        <div className="flex flex-wrap gap-2">
          {standing === "issued" && collectedUtn === null && localOrder !== undefined && (
            <Button variant="primary" disabled={isOffline || collecting} onClick={() => void collect()}>
              {t(locale, collecting ? "chat.order.collecting" : "chat.order.collect")}
            </Button>
          )}
          <Link to="/tickets" className={buttonVariants({ className: "justify-self-start" })}>
            {t(locale, "order.heldLink")}
          </Link>
        </div>
      </ChatCard>
    </div>
  );
}

export function RefundQuoteCard({ locale, quote }: { readonly locale: Locale; readonly quote: RefundQuoteResult }) {
  return (
    <ChatCard title={t(locale, "chat.tool.rail_quote_refund")}>
      <QuoteLines
        className="max-w-none"
        lines={[
          [t(locale, "aftercare.paid"), quote.farePence],
          ...(quote.usedOutwardPence > 0 ? [[t(locale, "refund.usedPart"), quote.usedOutwardPence, "minus"] as const] : []),
          ...(quote.alreadyPaidPence > 0 ? [[t(locale, "refund.alreadyPaid"), quote.alreadyPaidPence, "minus"] as const] : []),
          [t(locale, "aftercare.fee"), quote.adminFeePence, "minus"],
          [t(locale, "refund.youGet"), quote.netPence],
        ]}
      />
      {quote.circumstance === "disruption" && <p className="text-ui text-ink">{t(locale, "aftercare.noFee")}</p>}
    </ChatCard>
  );
}

export function ChangeQuoteCard({ locale, quote }: { readonly locale: Locale; readonly quote: ChangeQuoteResult }) {
  return (
    <ChatCard title={t(locale, "chat.tool.rail_quote_change")}>
      <p className="text-ink">
        {longDate(quote.date, locale)},{" "}
        <span className="font-mono tabular-nums">
          {quote.departs} {"\u2013"} {quote.arrives}
        </span>{" "}
        &middot; {quote.ticketName} ({formatGbp(quote.newFarePence)})
      </p>
      <QuoteLines
        className="max-w-none"
        lines={[
          [t(locale, "change.newFare"), quote.newFarePence],
          [t(locale, "aftercare.paid"), quote.oldFarePence],
          [t(locale, "change.difference"), quote.fareDifferencePence],
          [t(locale, "aftercare.fee"), quote.adminFeePence],
          [t(locale, "change.youPay"), quote.totalDuePence],
        ]}
      />
      {quote.circumstance === "disruption" && <p className="text-ui text-ink">{t(locale, "aftercare.noFee")}</p>}
      {quote.newFarePence < quote.oldFarePence && <p className="text-ui text-ink-2">{t(locale, "change.cheaper")}</p>}
    </ChatCard>
  );
}
