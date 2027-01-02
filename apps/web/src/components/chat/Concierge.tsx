/** The conversation and the box to type in, as the drawer and `/support` both show them. */
import { RotateCcw, Send, Square } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef } from "react";
import type { RouteContext } from "../../../../chat/src/contract.ts";
import { ApiError } from "../../lib/api.ts";
import { MAX_MESSAGE_CHARS, type Turn } from "../../lib/chat.ts";
import { quickQuestions } from "../../lib/chat-context.ts";
import { t, type Locale } from "../../lib/i18n.ts";
import { OFFLINE_CLAUSES } from "../../lib/policy-copy.ts";
import { REPO } from "../../lib/project-links.ts";
import { stationName } from "../../lib/stations.ts";
import { useApp } from "../AppState.tsx";
import { longDate } from "../JourneySummary.tsx";
import { Problem } from "../Problem.tsx";
import { useConcierge } from "./ConciergeState.tsx";
import { OfferCard } from "./OfferCard.tsx";
import { Citations, HandOver } from "./Policy.tsx";
import { ChatCard, Lookup } from "./ToolCards.tsx";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Status } from "@/components/ui/status";
import { Textarea } from "@/components/ui/textarea";

interface TurnViewProps {
  readonly locale: Locale;
  readonly turn: Turn;
  /** It is the last one, and there is no connection to answer it over. */
  readonly noSignal: boolean;
}

/** What still helps with no signal: all of it is already in the page. */
function OfflineHelp({ locale }: { readonly locale: Locale }) {
  const { tickets } = useApp();
  const usable = tickets?.filter(({ ended }) => ended === undefined) ?? [];
  return (
    <div className="grid gap-4">
      <ChatCard title={t(locale, "chat.offline.heading")}>
        <p>{t(locale, "chat.offline.lead")}</p>
      </ChatCard>
      <ChatCard title={t(locale, "chat.offline.tickets")}>
        {usable.length === 0 ? (
          <p>{t(locale, "chat.offline.noTickets")}</p>
        ) : (
          <ul className="grid list-none divide-y divide-hairline p-0">
            {usable.map(({ utn, trip, corridorLabel }) => (
              <li key={utn} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <span className="text-ink">
                  <span className="block font-mono tabular-nums">{utn}</span>
                  {trip
                    ? `${t(locale, "home.route", { from: stationName(trip.from, locale), to: stationName(trip.to, locale) })}, ${longDate(trip.date, locale)}`
                    : corridorLabel}
                </span>
                <CopyButton text={utn} doneLabel={t(locale, "chat.person.copied")} refusedLabel={t(locale, "chat.person.refused")}>
                  {t(locale, "chat.offline.copy")}
                </CopyButton>
              </li>
            ))}
          </ul>
        )}
      </ChatCard>
      <ChatCard title={t(locale, "chat.policy.heading")}>
        <Citations locale={locale} citations={OFFLINE_CLAUSES} />
      </ChatCard>
    </div>
  );
}

function Ending({ locale, turn, noSignal }: TurnViewProps) {
  if (turn.state === "answering") {
    return turn.text === "" ? <Status tone="busy">{t(locale, "chat.thinking")}</Status> : null;
  }
  if (turn.state === "stopped") return <p className="text-row text-ink-2">{t(locale, "chat.stopped")}</p>;
  if (turn.state === "failed") {
    // The one reason to give is the one that stands now.
    if (noSignal) return null;
    const spent = turn.error instanceof ApiError && turn.error.code === "chat_budget_exhausted";
    return (
      <Problem locale={locale} error={turn.error}>
        {spent && (
          <p>
            {t(locale, "chat.openSource")}{" "}
            <a href={REPO} rel="noreferrer">
              {t(locale, "chat.selfHost")}
            </a>
            .
          </p>
        )}
      </Problem>
    );
  }
  if (turn.finish === "budget") return <p className="text-row text-ink-2">{t(locale, "chat.outOfBudget")}</p>;
  return turn.finish === "length" ? <p className="text-row text-ink-2">{t(locale, "chat.cutShort")}</p> : null;
}

function TurnView({ locale, turn, noSignal }: TurnViewProps) {
  return (
    <div data-turn={turn.state} tabIndex={-1} aria-busy={turn.state === "answering"} className="grid min-w-0 scroll-mt-24 gap-3 rounded-sm xl:scroll-mt-32">
      <p className="ml-8 justify-self-end rounded-sm bg-segment px-4 py-2.5 whitespace-pre-line text-segment-ink wrap-anywhere">
        <span className="sr-only">{t(locale, "chat.you")}: </span>
        {turn.question}
      </p>
      {turn.items.map((item) => item.kind === "lookup" && <Lookup key={item.id} locale={locale} item={item} />)}
      {turn.text !== "" && <p className="whitespace-pre-line text-ink wrap-anywhere">{turn.text}</p>}
      {turn.items.map((item) => item.kind === "offer" && <OfferCard key={item.id} locale={locale} item={item} />)}
      <Ending locale={locale} turn={turn} noSignal={noSignal} />
    </div>
  );
}

export interface ConciergeProps {
  readonly route: RouteContext;
}

export function Conversation({ route }: ConciergeProps) {
  const { locale, signedIn, isOffline } = useApp();
  const { turns, mode, turnsLeft, answering, ask, retry, restart } = useConcierge();
  const log = useRef<HTMLDivElement>(null);
  const last = turns.at(-1);
  const lastId = last?.id;
  // A new question goes to the top of the view, and its answer fills in below. The button that asked it is gone,
  // so the question takes the focus, unless the passenger is still typing.
  useEffect(() => {
    const newest = log.current?.lastElementChild;
    if (lastId === undefined || !(newest instanceof HTMLElement)) return;
    if (!(document.activeElement instanceof HTMLTextAreaElement)) newest.focus({ preventScroll: true });
    newest.scrollIntoView({ block: "start" });
  }, [lastId]);
  // There was no room under the question to bring it up until its answer came. A passenger who has read on past it
  // is left where they are.
  const ended = last !== undefined && last.state !== "answering";
  useEffect(() => {
    const newest = log.current?.lastElementChild;
    if (ended && newest !== null && newest !== undefined && newest.getBoundingClientRect().top > 0) newest.scrollIntoView({ block: "start" });
  }, [lastId, ended]);
  const noSignal = isOffline || (last?.state === "failed" && !(last.error instanceof ApiError));

  return (
    <div className="grid min-w-0 gap-5 pb-8">
      {mode !== null && !noSignal && <p className="text-ui text-ink-2">{t(locale, mode === "model" ? "chat.byModel" : "chat.byRule")}</p>}
      <div ref={log} role="log" aria-live="polite" aria-label={t(locale, "chat.log")} className="grid gap-8 empty:hidden">
        {turns.map((turn) => (
          <TurnView key={turn.id} locale={locale} turn={turn} noSignal={noSignal && turn === last} />
        ))}
      </div>
      {noSignal && <OfflineHelp locale={locale} />}
      {last !== undefined && !answering && (
        <div className="flex flex-wrap items-center gap-2">
          {(last.state === "failed" || last.state === "stopped") && !isOffline && (
            <Button onClick={() => retry(route)}>{t(locale, "chat.retry")}</Button>
          )}
          <Button onClick={restart}>
            <RotateCcw aria-hidden="true" />
            {t(locale, "chat.restart")}
          </Button>
          {turnsLeft !== null && turnsLeft <= 5 && <p className="text-ui text-ink-2">{t(locale, "chat.turnsLeft", { count: turnsLeft })}</p>}
        </div>
      )}
      {!isOffline && !answering && (
        <div role="group" aria-label={t(locale, "chat.quick")} className="grid gap-2">
          <p className="type-ui font-semibold text-ink">{t(locale, "chat.quick")}</p>
          {quickQuestions(route, signedIn, locale).map(({ text, route: about }) => (
            <Button key={text} className="justify-start text-left" onClick={() => ask(text, about)}>
              {text}
            </Button>
          ))}
        </div>
      )}
      {turns.length > 0 && !answering && <HandOver locale={locale} inView={route.utn} />}
    </div>
  );
}

export function Composer({ route }: ConciergeProps) {
  const { locale, isOffline } = useApp();
  const { answering, draft, setDraft, ask, stop } = useConcierge();
  if (isOffline) return <Status tone="quiet">{t(locale, "chat.offline.heading")}</Status>;
  const send = () => {
    if (answering || draft.trim() === "") return;
    ask(draft, route);
    setDraft("");
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // A key that ends a composed character is not a press of Enter.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  };
  return (
    <form
      className="grid grid-cols-[1fr_auto] items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <Textarea
        aria-label={t(locale, "chat.message")}
        placeholder={t(locale, "chat.message")}
        data-autofocus
        rows={2}
        maxLength={MAX_MESSAGE_CHARS}
        value={draft}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={onKeyDown}
        className="min-h-16 resize-none"
      />
      {answering ? (
        <Button onClick={stop}>
          <Square aria-hidden="true" />
          {t(locale, "chat.stop")}
        </Button>
      ) : (
        <Button type="submit" variant="primary">
          <Send aria-hidden="true" />
          {t(locale, "chat.send")}
        </Button>
      )}
    </form>
  );
}
