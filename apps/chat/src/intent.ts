/** Reads a passenger's question without a model: what they want, and between which stations. English first, and common Welsh. */
import { type GbStation, getGbStation, pence, type Pence, searchGbStations } from "@open-gbr/rail-core";
import { Option, Schema } from "effect";
import { OrderKey, type PassengerContext, type RouteContext } from "./contract.ts";
import type { ChatToolName } from "./tool-names.ts";

export const asksToBuy = (question: string): boolean =>
  /\b(buy|book|purchase|order|get me|prynu|archebu|bwcio)\b/iu.test(question);
export const asksToClaim = (question: string): boolean =>
  /\b(claim|delay repay|compensation|refund|money back|hawlio|iawndal|ad-?daliad)\b/iu.test(question);
export const asksToRefund = (question: string): boolean =>
  /\b(refund|hand back|return (?:my |the |this )?ticket|cancel (?:my |the |this )?(?:ticket|booking)|ad-?daliad|canslo (?:fy )?(?:nh|t)ocyn)\b/iu.test(
    question,
  );
export const asksToChange = (question: string): boolean =>
  /\b(change|swap|move|rebook|exchange|later train|earlier train|newid|symud)\b/iu.test(question);

const BARCODE = /\b[A-Z0-9]{233}\b/u;
const BARCODE_ALL = /\b[A-Z0-9]{233}\b/gu;
const ORDER_KEY_TOKEN = /(?<![A-Za-z0-9:_-])(?:sale|change):[A-Za-z0-9:_-]+(?![A-Za-z0-9:_-])/gu;
const UTN_RE = /\b(?=[A-Z0-9]*\d)[A-Z0-9]{11}\b/u;
const ISO_DATE = /\b(\d{4}-\d{2}-\d{2})\b/u;
const CLOCK_TIME = /\b([01]?\d|2[0-3]):([0-5]\d)\b/u;
const clockTimeIn = (question: string): string | undefined => {
  const match = CLOCK_TIME.exec(question);
  return match === null ? undefined : `${match[1]!.padStart(2, "0")}:${match[2]!}`;
};
const HELP_ONLY =
  /^\s*(?:help(?:\s+(?:me|please))?|what\s+can\s+you\s+(?:do|help(?:\s+with)?)|hi|hello|hey|cymorth|helpu(?:\s+fi)?|helo|shwmae|sut\s+mae|beth\s+(?:alli|elli)\s+(?:di|chi)\s+ei\s+wneud)\s*[?!.]*\s*$/iu;
const DELAY_CLAIM_HINT = /\b(claim|delay repay|compensation|delay\w*|late|hawlio|iawndal|hwyr|gohirio)\b/iu;
const OUTWARD_USED = /\b(outward used|used (?:the )?outward|return half|way back|hanner yn [oô]l)\b/iu;
const CHANGE_FOLLOWUP_CUE =
  /\b([01]?\d|2[0-3]):([0-5]\d)\b|\b\d{4}-\d{2}-\d{2}\b|\b(tomorrow|today|yfory|heddiw|first class|standard class|dosbarth cyntaf|dosbarth safonol|earlier|later|next one|instead|what about|how about)\b/iu;
const OTHER_TOPIC_RE =
  /\b(refund|cancel|hand back|money back|delay repay|claim|assist\w*|wheelchair|ramp|order|pending|reconcil\w*|departures?|next trains?|live trains?|signals?|station|crs|buy|book|purchase|split|cheap\w*|fares?|prices?|policy|rights|penalty|railcard|ad-?daliad|canslo|hawlio|cymorth|archeb|prynu)\b/iu;

const isValidOrderKey = (candidate: string): boolean => Option.isSome(Schema.decodeUnknownOption(OrderKey)(candidate));

/** Extracts unique `OrderKey`-valid (`16..256` char) `sale:`/`change:` keys from user text. */
export function orderKeysInText(text: string): readonly string[] {
  const found: string[] = [];
  for (const match of text.matchAll(ORDER_KEY_TOKEN)) {
    const candidate = match[0];
    if (isValidOrderKey(candidate) && !found.includes(candidate)) found.push(candidate);
  }
  return found;
}

/** Extracts an explicit 11-character UTN from user text, ignoring 233-char barcodes and order keys. */
export function utnIn(text: string): string | undefined {
  const cleaned = text.replace(BARCODE_ALL, " ").replace(ORDER_KEY_TOKEN, " ");
  return UTN_RE.exec(cleaned)?.[0];
}

const isChangeFollowUpTurn = (text: string): boolean =>
  !BARCODE.test(text) &&
  orderKeysInText(text).length === 0 &&
  !OTHER_TOPIC_RE.test(text) &&
  CHANGE_FOLLOWUP_CUE.test(text);

/**
 * Given user messages newest-first, returns the active contiguous booking-change thread
 * (from the current turn back to the opening change turn), or `[]` when the current turn is not a change request/follow-up.
 */
export function changeThreadOf(
  userTexts: readonly string[],
  startsChange: (text: string) => boolean = asksToChange,
): readonly string[] {
  if (userTexts.length === 0) return [];
  const startIdx = userTexts.findIndex((text) => startsChange(text));
  if (startIdx === -1) return [];
  if (startIdx === 0) {
    const thread = [userTexts[0]!];
    for (let i = 1; i < userTexts.length; i += 1) {
      const earlier = userTexts[i]!;
      if (startsChange(earlier)) {
        thread.push(earlier);
        continue;
      }
      if (isChangeFollowUpTurn(earlier)) {
        const hasOlderStart = userTexts.slice(i + 1).some((msg) => startsChange(msg));
        if (hasOlderStart) {
          thread.push(earlier);
          continue;
        }
      }
      break;
    }
    return thread;
  }
  for (let i = 0; i < startIdx; i += 1) {
    if (!isChangeFollowUpTurn(userTexts[i]!)) return [];
  }
  return userTexts.slice(0, startIdx + 1);
}
const WORDS = {
  signals: /\b(signals?|signalling|berths?|signalau)\b/iu,
  area: /\barea\s+([A-Z0-9]{2})\b/iu,
  where: /\b(live trains?|train map|trains? (?:running )?near|where are the trains)\b/iu,
  train: /\btrain\s+([0-9][A-Z][0-9]{2})\b/iu,
  assistStatus:
    /\b(assist(?:ance)?\s+status|status\s+of\s+(?:my\s+)?(?:passenger\s+)?assist(?:ance)?|has\s+(?:my\s+)?(?:passenger\s+)?assist(?:ance)?|check\s+(?:my\s+)?(?:passenger\s+)?assist(?:ance)?|(?:passenger\s+)?assist(?:ance)?\s+(?:request|confirmed|confirmation)|statws\s+(?:fy\s+)?(?:ng)?h?ymorth)\b/iu,
  order:
    /\b(where(?:'s|\u2019s| is) my ticket|i paid|order status|pending order|check (?:my )?order|reconcil\w*|missing ticket|statws (?:fy )?archeb|ble mae fy nhocyn)\b/iu,
  assist: /\b(assistance|assist|wheelchair|ramp|accessib\w*|cymorth|cadair olwyn)\b/iu,
  board: /\b(departures?|next trains?|trains? (?:from|to|at)|leav(?:e|es|ing)|delay(?:s|ed)?|late|on time|cancel\w*|platform|trenau?|nesaf|hwyr|gohirio)\b/iu,
  split: /\b(split|cheap\w*|save|best price|rhataf|hollti)\b/iu,
  fares: /\b(fares?|prices?|cost|how much|tickets?|pris|faint|tocyn\w*)\b/iu,
  station: /\b(station|crs|code for|gorsaf)\b/iu,
} as const;

/** Enough to get past any cities that share the name. */
const MOST_MATCHES = 5;

/** The best station for a name a passenger typed, or null. A loose match counts only when the name starts with it. */
function stationCalled(name: string): GbStation | null {
  const wanted = name.trim();
  if (/^[A-Z]{3}$/u.test(wanted)) return getGbStation(wanted) ?? null;
  if (wanted.length < 3) return null;
  // A city comes first in a search, and a departure board needs one station.
  const best = searchGbStations(wanted, MOST_MATCHES).find((match): match is GbStation => !("kind" in match));
  const starts = (text: string) => text.toLowerCase().startsWith(wanted.toLowerCase());
  return best !== undefined && (starts(best.name) || (best.aliases ?? []).some(starts)) ? best : null;
}

/** What one leg of a ticket cost: half of a return, rounded up as the ledger rounds it. */
export const legFare = ({ farePence, isReturn }: PassengerContext["tickets"][number]): Pence =>
  pence(isReturn ? Math.floor((farePence + 1) / 2) : farePence);

const MOST_WORDS = 5;
/** Each one looks through every station, several times over. */
const MOST_JOINS = 6;
/** The longest run of words at one end of `text` that names a station. */
function stationAt(text: string, end: "start" | "end"): GbStation | null {
  const words = text.split(/[^\p{L}\p{N}'&-]+/u).filter((word) => word !== "");
  for (let take = Math.min(MOST_WORDS, words.length); take > 0; take -= 1) {
    const found = stationCalled((end === "start" ? words.slice(0, take) : words.slice(-take)).join(" "));
    if (found !== null) return found;
  }
  return null;
}

export interface Trip {
  readonly from: string | null;
  readonly to: string | null;
}
/** What the question names, and for the rest what the page shows. */
export function tripIn(question: string, route: RouteContext | undefined): Trip {
  const between = /^(.*?)\s+(?:to|i)\s+(.*)$/isu;
  let rest = question.replace(/\s+/gu, " ");
  let before = "";
  // "I want to go from Cardiff to London" has two: the first that has a station on each side is the one.
  let joins = 0;
  for (let parts = between.exec(rest); parts !== null && joins < MOST_JOINS; parts = between.exec(rest)) {
    joins += 1;
    before = `${before} ${parts[1]!}`;
    rest = parts[2]!;
    const [from, to] = [stationAt(before, "end"), stationAt(rest, "start")];
    if (from !== null && to !== null) return { from: from.crs, to: to.crs };
  }
  const at = /\b(?:from|at|for|leaving|near|o|yn)\s+(.*)$/isu.exec(question);
  const only = at === null ? null : stationAt(at[1]!, "start");
  const toward = /\b(?:to|i)\s+(.*)$/isu.exec(question);
  const goal = toward === null ? null : stationAt(toward[1]!, "start");
  if (only !== null) return { from: only.crs, to: null };
  return { from: route?.from ?? null, to: goal?.crs ?? route?.to ?? null };
}

export type Reading =
  | { readonly tool: ChatToolName; readonly args: Readonly<Record<string, unknown>> }
  | { readonly say: "help" | "assist" | "whichStations" | "whichTicket" | "whichOrder" };

const use = (tool: ChatToolName, args: Readonly<Record<string, unknown>>): Reading => ({ tool, args });

const ASKS_IF = /\b(can i|may i|am i|do i|what if|what happens|rights|entitled|allowed|policy|alla ?i|oes hawl|fy hawliau|hawliau)\b/iu;
const ticketTypeIn = (question: string): string | undefined =>
  /\b(?:advance|ymlaen llaw)\b/iu.test(question)
    ? "advance"
    : /\b(?:off.?peak|allfrig)\b/iu.test(question)
      ? "off_peak"
      : /\b(?:anytime|unrhyw amser)\b/iu.test(question)
        ? "anytime"
        : /\b(?:season|tymor)\b/iu.test(question)
          ? "season"
          : undefined;

/** The railway cancelled a train. A passenger cancelling what they bought is a change of mind, and reads as one. */
const TRAIN_CANCELLED =
  /\b(?:train|service|it)(?:['’]s| is| was| has been| gets?| got| being)?\s+(?:been )?cancell?ed\b|\b(?:is|gets?|got) cancell?ed\b|\bthey(?:['’]ve| have)? cancell?ed\b|\bcancell?ed (?:train|service)\b|\btrain cancellation\b|\bos caiff (?:fy )?(?:nh|t)r[eê]n ei ganslo\b|\b(?:nh|t)r[eê]n wedi['’]?i ganslo\b/iu;

/** A question about the rules and not about a train or a price. */
function policyIn(question: string): Readonly<Record<string, string>> | null {
  const asksIf = ASKS_IF.test(question);
  const said = ticketTypeIn(question);
  const typed = said === undefined ? {} : { ticketType: said };
  const departs = clockTimeIn(question);
  const atTime = departs === undefined ? {} : { departs };
  if (/\bpenalty fare\b|\bwithout a ticket\b/iu.test(question)) return { topic: "no_ticket" };
  if (/\bforgot\w* (?:my |the )?railcard\b/iu.test(question)) return { topic: "railcard_not_carried" };
  if (/\bmissed? (?:my |the )?connection\b/iu.test(question)) return { topic: "disruption", disruption: "missed_connection", ...typed, ...atTime };
  if (/\b(?:wrong|different|another) train\b/iu.test(question)) return { topic: "wrong_time", ...typed, ...atTime };
  // A Season abstains below; every other ticket is treated alike when the railway is at fault.
  const disrupted = { topic: "disruption", ticketType: said ?? "anytime", ...atTime };
  const late = /\b(?:delay\w*|late)\b/iu.test(question);
  if (asksIf && TRAIN_CANCELLED.test(question)) return { ...disrupted, disruption: "cancelled" };
  if (asksIf && /\bcancel/iu.test(question)) {
    return late ? { ...disrupted, disruption: "delayed" } : { topic: "refund", reason: "voluntary", ...typed };
  }
  // A late train is a claim against what the feed measured, not a change of mind.
  if (asksIf && /\brefund\b/iu.test(question) && !late) return { topic: "refund", reason: "voluntary", ...typed };
  // "At 11:00" is when to travel, not where to split.
  if (asksIf && /\bsplit\b.*\bat\b(?!\s*(?:\d|noon\b|midday\b|midnight\b))/iu.test(question)) return { topic: "split_ticket", ...typed, ...atTime };
  if (/\b(?:valid|d?dilys)\b/iu.test(question) || (asksIf && /\b(?:off.?peak|allfrig)\b.*\b(?:train|on the|tr[eê]n)\b/iu.test(question))) {
    return { topic: "restriction", ...typed, ...atTime };
  }
  return null;
}

export interface SelectableTicket {
  readonly utn: string;
  readonly from: string;
  readonly to: string;
  readonly boardAt?: string;
  readonly alightAt?: string;
}

const matchesCorridor = (saved: SelectableTicket, from: string, to: string): boolean =>
  (saved.boardAt ?? saved.from) === from && (saved.alightAt ?? saved.to) === to;

/**
 * Picks the ticket a passenger is asking about: explicit UTN, explicit two-station corridor,
 * unique single-station match (across `question` then `priorTurns`), page UTN/corridor, or sole ticket.
 * In strict mode an unmatched explicit UTN or two-station corridor returns `undefined` instead of falling back.
 */
export function selectTicket<T extends SelectableTicket>(
  held: readonly T[],
  question: string,
  route: RouteContext | undefined,
  {
    askedTrip,
    priorTurns = [],
    strict = true,
  }: { readonly askedTrip?: Trip; readonly priorTurns?: readonly string[]; readonly strict?: boolean } = {},
): T | undefined {
  if (held.length === 0) return undefined;
  const turns = [question, ...priorTurns];
  for (let i = 0; i < turns.length; i += 1) {
    const msg = turns[i]!;
    const askedUtn = utnIn(msg);
    if (askedUtn !== undefined) {
      const byUtn = held.find(({ utn }) => utn === askedUtn);
      if (byUtn !== undefined || strict) return byUtn;
    }
    const trip = i === 0 && askedTrip !== undefined ? askedTrip : tripIn(msg, undefined);
    if (trip.from !== null && trip.to !== null && trip.from !== trip.to) {
      const byCorridor =
        held.find((saved) => saved.from === trip.from && saved.to === trip.to) ??
        held.find((saved) => matchesCorridor(saved, trip.from!, trip.to!));
      if (byCorridor !== undefined || strict) return byCorridor;
    }
    if (trip.from !== null || trip.to !== null) {
      const single = trip.from ?? trip.to;
      const matches = held.filter(
        (saved) => saved.from === single || saved.to === single || saved.boardAt === single || saved.alightAt === single,
      );
      if (matches.length === 1) return matches[0];
    }
  }
  return (
    (route?.utn === undefined ? undefined : held.find(({ utn }) => utn === route.utn)) ??
    (route?.from !== undefined && route?.to !== undefined
      ? held.find((saved) => saved.from === route.from && saved.to === route.to) ??
        held.find((saved) => matchesCorridor(saved, route.from!, route.to!))
      : undefined) ??
    (held.length === 1 ? held[0] : undefined)
  );
}

export function readQuestion(
  question: string,
  route: RouteContext | undefined,
  passenger: PassengerContext | null,
): Reading {
  if (HELP_ONLY.test(question)) return { say: "help" };
  const barcode = BARCODE.exec(question)?.[0];
  if (barcode !== undefined) {
    if (WORDS.assistStatus.test(question) || WORDS.assist.test(question)) return use("rail_get_assist_status", {});
    return use("rail_inspect_eticket", { barcode });
  }
  const orderKey = orderKeysInText(question)[0];
  if (orderKey !== undefined || WORDS.order.test(question)) {
    const key = orderKey ?? route?.orderKey;
    return key !== undefined ? use("rail_check_order_status", { reconcileKey: key }) : { say: "whichOrder" };
  }
  const askedTrip = tripIn(question, undefined);
  const { from, to } = tripIn(question, route);
  const aftercareTicket = selectTicket(passenger?.tickets ?? [], question, route, { askedTrip, strict: true });
  if (WORDS.assistStatus.test(question)) {
    return aftercareTicket !== undefined ? use("rail_get_assist_status", { utn: aftercareTicket.utn }) : { say: "whichTicket" };
  }
  const rule = policyIn(question);
  if (rule !== null && !asksToBuy(question) && !asksToChange(question)) return use("rail_lookup_policy", rule);

  if (asksToChange(question)) {
    if (aftercareTicket === undefined) return { say: "whichTicket" };
    const dateMatch = ISO_DATE.exec(question)?.[1];
    const departs = clockTimeIn(question);
    return use("rail_quote_change", {
      utn: aftercareTicket.utn,
      ...(dateMatch === undefined ? {} : { date: dateMatch }),
      ...(departs === undefined ? {} : { departs }),
    });
  }

  if (asksToRefund(question) && !DELAY_CLAIM_HINT.test(question)) {
    if (aftercareTicket === undefined) return { say: "whichTicket" };
    return use("rail_quote_refund", {
      utn: aftercareTicket.utn,
      ...(OUTWARD_USED.test(question) ? { outwardUsed: true } : {}),
    });
  }

  if (asksToClaim(question)) {
    const ticket = selectTicket(passenger?.tickets ?? [], question, route, { askedTrip, strict: false });
    if (ticket === undefined) return { say: "whichTicket" };
    return use("rail_check_delay_repay", {
      crs: ticket.boardAt ?? ticket.from,
      to: ticket.alightAt ?? ticket.to,
      farePence: legFare(ticket),
      ticket: ticket.isReturn ? "return" : "single",
      scheme: passenger?.delayRepayScheme ?? "dr15",
    });
  }
  if (WORDS.assist.test(question)) return { say: "assist" };
  if (WORDS.signals.test(question)) {
    const areaId = WORDS.area.exec(question)?.[1]?.toUpperCase();
    if (areaId !== undefined) return use("rail_live_signals", { areaId });
  }
  const train = WORDS.train.exec(question)?.[1]?.toUpperCase();
  if (train !== undefined) return use("rail_live_train_detail", { train });
  if (WORDS.where.test(question)) {
    const area = WORDS.area.exec(question)?.[1]?.toUpperCase();
    return use("rail_live_trains", area === undefined ? {} : { area });
  }

  const date = route?.date === undefined ? {} : { date: route.date };
  if (asksToBuy(question) || WORDS.split.test(question)) {
    const railcard = passenger?.railcards[0];
    return from !== null && to !== null
      ? use("rail_search_split_tickets", { from, to, ...date, ...(railcard === undefined ? {} : { railcard }) })
      : { say: "whichStations" };
  }
  if (WORDS.board.test(question)) {
    return from === null ? { say: "whichStations" } : use("rail_live_departures", { crs: from, ...(to === null ? {} : { to }), rows: 5 });
  }
  if (WORDS.fares.test(question)) {
    return from !== null && to !== null ? use("rail_get_fares", { from, to, ...date }) : { say: "whichStations" };
  }
  if (WORDS.station.test(question)) {
    const name = /^.*\b(?:for|called|named|is|yw)\s+(.*)$/isu.exec(question)?.[1] ?? question;
    const q = name.replace(/\b(the|station|crs|code)\b|[^\p{L}\p{N}' -]/giu, " ").replace(/\s+/gu, " ").trim().slice(0, 60);
    return q === "" ? { say: "whichStations" } : use("rail_search_stations", { q, limit: 5 });
  }
  if (askedTrip.from !== null && askedTrip.to !== null && question.length < 60) {
    return use("rail_search_split_tickets", { from: askedTrip.from, to: askedTrip.to, ...date });
  }
  return { say: "help" };
}
