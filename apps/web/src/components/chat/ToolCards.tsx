/** What the concierge looked up, drawn from the tool's own answer and never from its words. */
import { Link } from "@tanstack/react-router";
import { BadgePercent } from "lucide-react";
import type { ReactNode } from "react";
import { formatGbp, type PolicyResult } from "@open-gbr/rail-core";
import type { DelayRepayBoard, ReadOnlyToolResults, SplitSearchResult } from "@open-gbr/rail-tools";
import type { Provenance } from "../../../../chat/src/contract.ts";
import { foundBy, type FoundResult, type Item } from "../../lib/chat.ts";
import { DICTIONARIES, t, type Locale, type TranslationKey } from "../../lib/i18n.ts";
import { localiseStationName, stationName } from "../../lib/stations.ts";
import { longDate } from "../JourneySummary.tsx";
import { AssistStatusCard, ChangeQuoteCard, OrderStatusCard, RefundQuoteCard } from "./AftercareCards.tsx";
import { PolicyAnswer } from "./Policy.tsx";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";

type Board = ReadOnlyToolResults["rail_live_departures"];
type Service = Board["services"][number];

const MOST_ROWS = 5;
const TRUST: Readonly<Record<Provenance, BadgeProps["tone"]>> = {
  live: "ok",
  timetable: "neutral",
  estimate: "warn",
  sample: "warn",
  unstated: "neutral",
};

const toolName = (tool: string, locale: Locale): string => {
  const key = `chat.tool.${tool}`;
  return t(locale, Object.hasOwn(DICTIONARIES[locale], key) ? (key as TranslationKey) : "chat.tool.other");
};

export function ChatCard({ title, badge, children }: { readonly title: string; readonly badge?: ReactNode; readonly children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="grid min-w-0 gap-3 rounded-sm border border-hairline-strong bg-panel p-4 text-row text-ink-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold text-ink">{title}</p>
        {badge}
      </div>
      {children}
    </div>
  );
}

const ProvenanceBadge = ({ locale, provenance }: { readonly locale: Locale; readonly provenance: Provenance }) => (
  <Badge tone={TRUST[provenance]} data-provenance={provenance}>
    {t(locale, `chat.from.${provenance}`)}
  </Badge>
);

const Row = ({ name, children }: { readonly name: ReactNode; readonly children: ReactNode }) => (
  <li className="flex items-baseline justify-between gap-3 py-2 text-ink">
    <span className="min-w-0">{name}</span>
    <span className="max-w-[45%] text-right text-balance">{children}</span>
  </li>
);
const Rows = ({ children }: { readonly children: ReactNode }) => (
  <ul className="grid list-none divide-y divide-hairline border-t border-hairline p-0">{children}</ul>
);

function SplitCard({ locale, quote }: { readonly locale: Locale; readonly quote: SplitSearchResult }) {
  const nameOf = (crs: string) => stationName(crs, locale);
  return (
    <>
      <p>
        {longDate(quote.date, locale)}
        {quote.departureTime !== null && quote.arrivalTime !== null && (
          <span className="font-mono tabular-nums">{`, ${quote.departureTime} \u2013 ${quote.arrivalTime}`}</span>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-h3 font-semibold tabular-nums text-ink">{formatGbp(quote.totalPence)}</span>
        {quote.savingsPence > 0 && (
          <Badge tone="ok">
            <BadgePercent aria-hidden="true" />
            {t(locale, "chat.split.saves", { amount: formatGbp(quote.savingsPence) })}
          </Badge>
        )}
        {quote.bookingFeePence === 0 && <Badge>{t(locale, "chat.split.noFee")}</Badge>}
      </div>
      <p>
        {quote.isSplit
          ? t(locale, "chat.split.at", { stations: quote.splitStations.map(nameOf).join(", ") })
          : t(locale, "chat.split.through")}
      </p>
      {quote.isSplit && (
        <Rows>
          {quote.legs.map((leg) => (
            <Row key={leg.from + leg.to} name={t(locale, "home.route", { from: nameOf(leg.from), to: nameOf(leg.to) })}>
              <span className="font-mono tabular-nums">{formatGbp(leg.farePence)}</span>
            </Row>
          ))}
        </Rows>
      )}
      <Link
        to="/results"
        search={{ from: quote.from, to: quote.to, date: quote.date, ...(quote.departureTime === null ? {} : { time: quote.departureTime }) }}
        className={buttonVariants({ className: "justify-self-start" })}
      >
        {t(locale, "chat.split.see")}
      </Link>
    </>
  );
}

function running({ cancelled, delay, expectedDeparture }: Service, locale: Locale): string {
  if (cancelled) return t(locale, "darwin.cancelled");
  if (delay !== null) {
    if (delay.minutes === 0) return t(locale, "darwin.onTime");
    return t(locale, delay.basis === "arrival" ? "chat.board.arrives" : "darwin.late", { minutes: delay.minutes });
  }
  return expectedDeparture === "Delayed" ? t(locale, "darwin.delayed") : t(locale, "chat.board.noEstimate");
}

/** When it is due to leave, and the new time when that has moved. How late it arrives is another figure. */
function ServiceName({ locale, service, children }: { readonly locale: Locale; readonly service: Service; readonly children?: ReactNode }) {
  const { scheduledDeparture, expectedDeparture } = service;
  const moved = expectedDeparture !== null && /^\d\d:\d\d$/.test(expectedDeparture) && expectedDeparture !== scheduledDeparture;
  return (
    <>
      <span className="font-mono tabular-nums">{scheduledDeparture}</span>{" "}
      {service.destination === null ? null : localiseStationName(service.destination, locale)}
      {moved && <span className="block text-ui text-ink-2">{t(locale, "chat.board.expected", { time: expectedDeparture })}</span>}
      {children}
    </>
  );
}

function BoardCard({ locale, board }: { readonly locale: Locale; readonly board: Board }) {
  if (board.services.length === 0) return <p>{t(locale, "live.none")}</p>;
  return (
    <Rows>
      {board.services.slice(0, MOST_ROWS).map((service) => (
        <Row
          key={service.serviceId}
          name={
            <ServiceName locale={locale} service={service}>
              {service.platform !== null && (
                <span className="block text-ui text-ink-2">{t(locale, "chat.board.platform", { platform: service.platform })}</span>
              )}
            </ServiceName>
          }
        >
          {running(service, locale)}
        </Row>
      ))}
    </Rows>
  );
}

/** A train with no known delay is unknown. It is never said to owe nothing. */
function owed({ delay, delayRepay }: DelayRepayBoard["services"][number], locale: Locale): string {
  if (delay === null || delayRepay === null) return t(locale, "chat.delay.unknown");
  return delayRepay.eligible
    ? t(locale, "chat.delay.owed", { amount: formatGbp(delayRepay.refundPence), percentage: delayRepay.percentage })
    : t(locale, "chat.delay.below");
}

function DelayCard({ locale, board }: { readonly locale: Locale; readonly board: DelayRepayBoard }) {
  const { scheme, singleLegPence } = board.ticket;
  return (
    <>
      <p>{t(locale, "chat.delay.band", { scheme: t(locale, `chat.delay.${scheme}`), amount: formatGbp(singleLegPence) })}</p>
      {board.services.length === 0 ? (
        <p>{t(locale, "live.none")}</p>
      ) : (
        <Rows>
          {board.services.slice(0, MOST_ROWS).map((service) => (
            <Row
              key={service.serviceId}
              name={
                <ServiceName locale={locale} service={service}>
                  <span className="block text-ui text-ink-2">{owed(service, locale)}</span>
                </ServiceName>
              }
            >
              {running(service, locale)}
            </Row>
          ))}
        </Rows>
      )}
      <p className="text-ui">{t(locale, "chat.delay.note")}</p>
    </>
  );
}

const POLICY_TOOL = "rail_lookup_policy";

function Found({ locale, result }: { readonly locale: Locale; readonly result: FoundResult }): ReactNode {
  const quote = foundBy(result, "rail_search_split_tickets");
  if (quote !== null) return <SplitCard locale={locale} quote={quote} />;
  const board = foundBy(result, "rail_live_departures");
  if (board !== null) return <BoardCard locale={locale} board={board} />;
  const repay = foundBy(result, "rail_check_delay_repay");
  if (repay !== null) return <DelayCard locale={locale} board={repay} />;
  return null;
}

/** One look-up: a card where there is something to lay out, else a line saying what was asked and how far to trust it. */
export function Lookup({ locale, item }: { readonly locale: Locale; readonly item: Extract<Item, { kind: "lookup" }> }) {
  const { tool, result } = item;
  const name = toolName(tool, locale);
  if (result === null) return null;
  if (!result.ok) return <p className="text-row text-ink-2">{t(locale, "chat.lookupFailed", { tool: name })}</p>;
  if (tool === POLICY_TOOL && result.data !== null) return <PolicyAnswer locale={locale} answer={result.data as PolicyResult} />;
  const assist = foundBy(result, "rail_get_assist_status");
  if (assist !== null) return <AssistStatusCard locale={locale} result={assist} />;
  const order = foundBy(result, "rail_check_order_status");
  if (order !== null) return <OrderStatusCard locale={locale} result={order} />;
  const refundQuote = foundBy(result, "rail_quote_refund");
  if (refundQuote !== null) return <RefundQuoteCard locale={locale} quote={refundQuote} />;
  const changeQuote = foundBy(result, "rail_quote_change");
  if (changeQuote !== null) return <ChangeQuoteCard locale={locale} quote={changeQuote} />;
  const badge = <ProvenanceBadge locale={locale} provenance={result.provenance} />;
  const found = Found({ locale, result });
  return found === null ? (
    <p className="flex flex-wrap items-center gap-2 text-row text-ink-2">
      {name} {badge}
    </p>
  ) : (
    <ChatCard title={name} badge={badge}>
      {found}
    </ChatCard>
  );
}
