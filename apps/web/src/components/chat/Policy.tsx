/** The rules an answer rests on, and the packet that hands a question to a person. */
import { buildEscalationPacket, type Citation, type HumanEscalationPacket, NRCOT_URL, type PolicyResult } from "@open-gbr/rail-core";
import type { Provenance } from "../../../../chat/src/contract.ts";
import type { Turn } from "../../lib/chat.ts";
import { t, type Locale } from "../../lib/i18n.ts";
import { summaryOf } from "../../lib/policy-copy.ts";
import { type Concierge, receiptText, useConcierge } from "./ConciergeState.tsx";
import { ChatCard } from "./ToolCards.tsx";
import { CopyButton } from "@/components/ui/copy-button";
import { Disclosure } from "@/components/ui/disclosure";

const named = ({ source, clause }: Citation, locale: Locale): string =>
  source === "NRCoT" ? t(locale, "chat.policy.clause", { clause }) : `${source}: ${clause}`;

export function Citations({ locale, citations }: { readonly locale: Locale; readonly citations: readonly Citation[] }) {
  if (citations.length === 0) return null;
  return (
    <>
      <dl className="grid gap-3">
        {citations.map((citation) => {
          const { text, lang } = summaryOf(citation, locale);
          return (
            <div key={citation.source + citation.clause} className="border-l-3 border-accent pl-3">
              <dt className="font-semibold text-ink">{named(citation, locale)}</dt>
              <dd className="m-0" {...(lang === locale ? {} : { lang })}>
                {text}
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="text-ui">
        {t(locale, "chat.policy.edition")}.{" "}
        <a href={NRCOT_URL} rel="noreferrer" className="inline-block py-1">
          {t(locale, "chat.policy.read")}
        </a>
      </p>
    </>
  );
}

const SOURCES: Readonly<Record<string, Provenance>> = { live: "live", "published-timetable": "timetable", fixture: "sample" };
const clocks: Readonly<Record<Locale, Intl.DateTimeFormat>> = {
  "en-GB": new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/London" }),
  "cy-GB": new Intl.DateTimeFormat("cy-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/London" }),
};

function trainsSeen({ source, observedAt }: NonNullable<HumanEscalationPacket["darwin"]>, locale: Locale): string {
  const at = new Date(observedAt);
  return t(locale, "chat.person.trains", {
    source: t(locale, `chat.from.${SOURCES[source] ?? "unstated"}`),
    time: Number.isNaN(at.getTime()) ? observedAt : clocks[locale].format(at),
  });
}

/** The packet as someone at a help desk would read it. */
function packetText(packet: HumanEscalationPacket, locale: Locale): string {
  return [
    packet.conversationSummary,
    ...(packet.utn === undefined ? [] : [t(locale, "chat.person.ticket", { utn: packet.utn })]),
    ...(packet.darwin === undefined ? [] : [trainsSeen(packet.darwin, locale)]),
    ...packet.citations.map((citation) => `${named(citation, locale)}: ${summaryOf(citation, locale).text}`),
    ...packet.warnings,
  ].join("\n");
}

function Escalation({ locale, packet }: { readonly locale: Locale; readonly packet: HumanEscalationPacket }) {
  const text = packetText(packet, locale);
  const labels = { doneLabel: t(locale, "chat.person.copied"), refusedLabel: t(locale, "chat.person.refused") };
  return (
    <div className="grid gap-3">
      <p>{t(locale, "chat.person.lead")}</p>
      <p className="rounded-sm border border-hairline bg-sunken p-3 whitespace-pre-line text-ink wrap-anywhere">{text}</p>
      <div className="flex flex-wrap gap-2">
        <CopyButton text={text} {...labels}>
          {t(locale, "chat.person.copyText")}
        </CopyButton>
        <CopyButton text={JSON.stringify(packet, null, 2)} {...labels}>
          {t(locale, "chat.person.copyJson")}
        </CopyButton>
      </div>
    </div>
  );
}

export function PolicyAnswer({ locale, answer }: { readonly locale: Locale; readonly answer: PolicyResult }) {
  return (
    <ChatCard title={t(locale, "chat.policy.heading")}>
      <p className="text-ink">{answer.abstained ? t(locale, "chat.policy.abstained") : <span lang="en-GB">{answer.answer}</span>}</p>
      <Citations locale={locale} citations={answer.citations} />
      {answer.warnings.map((warning) => (
        <p key={warning} lang="en-GB">
          {warning}
        </p>
      ))}
      {answer.abstained && <Escalation locale={locale} packet={answer.escalation} />}
    </ChatCard>
  );
}

/** The latest board an answer was read from, as a person taking over would want it. */
function lastBoard(turns: readonly Turn[]) {
  for (const { items } of turns.toReversed()) {
    for (const item of items.toReversed()) {
      if (item.kind !== "lookup" || !item.result?.ok) continue;
      const { tool, data } = item.result;
      if (data === null || (tool !== "rail_live_departures" && tool !== "rail_check_delay_repay")) continue;
      const { source, generatedAt } = data as { readonly source: string; readonly generatedAt: string };
      return { source, observedAt: generatedAt };
    }
  }
  return undefined;
}

/** The packet's own limit on the conversation. */
const MAX_SUMMARY = 1_000;

/** What was asked, what was answered and what came of an offer. The latest is kept when not all of it fits. */
function summaryOfTurns(turns: readonly Turn[], deals: Concierge["deals"], locale: Locale): string {
  const parts = turns.map(({ question, text, items }) =>
    [
      t(locale, "chat.person.question", { text: question }),
      ...(text === "" ? [] : [t(locale, "chat.person.answer", { text })]),
      ...items.flatMap(({ id }) => {
        const deal = deals[id];
        return deal?.state === "settled" ? [receiptText(deal.receipt, locale)] : [];
      }),
    ].join("\n"),
  );
  while (parts.length > 1 && parts.join("\n\n").length > MAX_SUMMARY) parts.shift();
  return parts.join("\n\n");
}

/** The ticket the conversation is about: the one in view, else the last one offered or bought here. */
function ticketOf(turns: readonly Turn[], deals: Concierge["deals"]): string | undefined {
  for (const item of turns.flatMap(({ items }) => items).toReversed()) {
    if (item.kind !== "offer") continue;
    const deal = deals[item.id];
    if (deal?.state === "settled" && (deal.receipt.kind === "bought" || deal.receipt.kind === "changed")) {
      return deal.receipt.ticket.utn;
    }
    if (item.offer.kind !== "rail:ticket_issue") return item.offer.ticketUtn;
  }
  return undefined;
}

/** Offers the whole conversation to a person, with what identifies the passenger taken out of their words. */
export function HandOver({ locale, inView }: { readonly locale: Locale; readonly inView?: string | undefined }) {
  const { turns, deals } = useConcierge();
  const utn = inView ?? ticketOf(turns, deals);
  const darwin = lastBoard(turns);
  const packet = buildEscalationPacket({
    conversationSummary: summaryOfTurns(turns, deals, locale),
    citations: [],
    warnings: [],
    ...(utn === undefined ? {} : { utn }),
    ...(darwin === undefined ? {} : { darwin }),
  });
  return (
    <Disclosure summary={t(locale, "chat.person.heading")} className="border-y-0">
      <Escalation locale={locale} packet={packet} />
    </Disclosure>
  );
}
