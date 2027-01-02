/** What the concierge says without a model. Every figure in it is read from a tool's answer. */
import { formatGbp, isPence, localiseStationText, stationDisplayName } from "@open-gbr/rail-core";
import { Option, Schema } from "effect";
import type { ChatRequest, Provenance } from "./contract.ts";
import type { ToolAnswer } from "./tools.ts";

export type Locale = NonNullable<ChatRequest["locale"]>;

interface Copy {
  readonly help: string;
  readonly assist: string;
  readonly whichStations: string;
  readonly whichTicket: string;
  readonly whichOrder: string;
  readonly failed: (why: string) => string;
  readonly caveat: Readonly<Record<Exclude<Provenance, "live">, string>>;
  readonly split: (trip: { from: string; to: string; date: string; total: string; via: string; saving: string | null }) => string;
  readonly noTrains: (at: string) => string;
  readonly board: (at: string) => string;
  readonly fare: (fare: { from: string; to: string; price: string; ticket: string }) => string;
  readonly noRepay: string;
  readonly repay: (late: number) => string;
  readonly policy: (abstained: boolean) => string;
  readonly stations: (names: string) => string;
  readonly noStations: string;
  readonly ticketOk: (date: string) => string;
  readonly assistNone: string;
  readonly assistStatus: Readonly<Record<"submitted" | "confirmed" | "amended" | "pending_timeout" | "cancelled", string>>;
  readonly orderStatus: Readonly<
    Record<"pending" | "reconciling" | "issued" | "needs_review" | "resolved_retry" | "resolved_refund" | "refused" | "unknown", string>
  >;
  readonly refundQuote: (amount: string) => string;
  readonly changeQuote: (info: { date: string; departs: string; total: string }) => string;
  readonly shown: string;
  readonly sign: string;
}

const COPY: Readonly<Record<Locale, Copy>> = {
  "en-GB": {
    help: "I can look up fares and split tickets, next departures, live trains, stations, Delay Repay, Passenger Assist status, pending orders, refunds and ticket changes. Try: cheapest ticket from Cardiff to London Paddington.",
    assist: "Passenger Assist is free, and can be booked up to two hours before you travel on 0800 022 3720. Staff will help you at the station too if you have not booked.",
    whichStations: "Which stations? Try: from Cardiff Central to London Paddington.",
    whichTicket: "I need the ticket to check that. Sign in and save it to your wallet, or open it on My Tickets and ask again.",
    whichOrder: "I do not see a pending order on this device. Open My Tickets to check waiting orders, or send your order reference.",
    failed: (why) => `I could not look that up. ${why}.`,
    caveat: {
      timetable: "This is from the published timetable, with no live running information.",
      estimate: "This is an estimate from a model of the network, not a published fare or time.",
      sample: "This is sample data, not real trains.",
      unstated: "Check this before you travel.",
    },
    split: ({ from, to, date, total, via, saving }) =>
      `The cheapest I found from ${from} to ${to} on ${date} is ${total}${via === "" ? "" : `, split at ${via}`}${saving === null ? "" : `. That saves ${saving}`}. There is no booking fee.`,
    noTrains: (at) => `No trains are listed from ${at}.`,
    board: (at) => `The next trains from ${at} are on the board.`,
    fare: ({ from, to, price, ticket }) => `The lowest fare from ${from} to ${to} is ${price} (${ticket}).`,
    noRepay: "None of the trains listed now is late enough for Delay Repay on that ticket.",
    repay: (late) => `${late === 1 ? "One train is" : `${late} trains are`} late enough for Delay Repay. The card shows what each would pay.`,
    policy: (abstained) =>
      abstained
        ? "I cannot settle that from what I can check. The card has a summary you can give to station staff."
        : "The card shows what the rules say, and the clause it comes from.",
    stations: (names) => `I found ${names}.`,
    noStations: "I found no station by that name.",
    ticketOk: (date) => `The barcode is genuine, and is a test ticket for ${date}. It is not valid for travel.`,
    assistNone: "No Passenger Assist request is on record for this ticket yet. You can request help on My Tickets.",
    assistStatus: {
      submitted: "Your Passenger Assist request has been sent and is waiting for confirmation from the train company.",
      confirmed: "Your Passenger Assist request is confirmed. Station staff are expecting you.",
      amended: "Your Passenger Assist changes have been sent and are waiting for confirmation.",
      pending_timeout:
        "No train company has confirmed your Passenger Assist request in time. You can still turn up and go: tell staff at the station or use a help point.",
      cancelled: "Your Passenger Assist request is cancelled and your notes have been cleared.",
    },
    orderStatus: {
      pending: "We are checking your ticket with the railway. Do not pay again.",
      reconciling: "We are still checking your ticket with the railway. Do not pay again.",
      needs_review: "Your order is with a person for review. Do not pay again.",
      issued: "Your ticket has been issued. Collect it from the card below or open My Tickets.",
      resolved_retry: "Your order was confirmed after review. Collect your ticket from the card below or open My Tickets.",
      resolved_refund: "We could not issue this ticket, and your order has been refunded.",
      refused: "No ticket was bought for this order and nothing was taken.",
      unknown: "No order with that reference was found yet. If you just paid, check again in a moment on My Tickets.",
    },
    refundQuote: (amount) => `A refund on this ticket would pay back ${amount}.`,
    changeQuote: ({ date, departs, total }) => `Changing this ticket to the ${departs} on ${date} costs ${total}.`,
    shown: "Here is what I found.",
    sign: "Check it below. Nothing is bought, claimed, changed or refunded until you sign.",
  },
  "cy-GB": {
    help: "Gallaf chwilio am brisiau a thocynnau hollt, y trenau nesaf, trenau byw, gorsafoedd, Ad-daliad Oedi, statws Cymorth i Deithwyr, archebion yn aros, ad-daliadau a newidiadau tocyn. Er enghraifft: tocyn rhataf o Caerdydd Canolog i Llundain Paddington.",
    assist: "Mae Cymorth i Deithwyr am ddim, a gellir ei drefnu hyd at ddwy awr cyn teithio ar 0800 022 3720. Bydd staff yn eich helpu yn yr orsaf hefyd os nad ydych wedi trefnu.",
    whichStations: "Pa orsafoedd? Er enghraifft: o Caerdydd Canolog i Llundain Paddington.",
    whichTicket: "Mae angen y tocyn arnaf i wirio hynny. Mewngofnodwch a'i gadw yn eich waled, neu agorwch ef ar Fy Nhocynnau a gofynnwch eto.",
    whichOrder: "Nid wyf yn gweld archeb yn aros ar y ddyfais hon. Agorwch Fy Nhocynnau neu anfonwch eich cyfeirnod archeb.",
    failed: () => "Ni allwn chwilio am hynny. Rhowch gynnig arall arni yn y man.",
    caveat: {
      timetable: "Daw hyn o'r amserlen gyhoeddedig, heb wybodaeth fyw.",
      estimate: "Amcangyfrif o fodel o'r rhwydwaith yw hwn, nid pris nac amser cyhoeddedig.",
      sample: "Data sampl yw hwn, nid trenau go iawn.",
      unstated: "Gwiriwch hyn cyn teithio.",
    },
    split: ({ from, to, date, total, via, saving }) =>
      `Y rhataf a gefais o ${from} i ${to} ar ${date} yw ${total}${via === "" ? "" : `, wedi'i hollti yn ${via}`}${saving === null ? "" : `. Mae hynny'n arbed ${saving}`}. Nid oes ffi archebu.`,
    noTrains: (at) => `Nid oes trenau wedi'u rhestru o ${at}.`,
    board: (at) => `Mae'r trenau nesaf o ${at} ar y bwrdd.`,
    fare: ({ from, to, price, ticket }) => `Y pris isaf o ${from} i ${to} yw ${price} (${ticket}).`,
    noRepay: "Nid oes yr un o'r trenau a restrir nawr yn ddigon hwyr ar gyfer Ad-daliad Oedi ar y tocyn hwnnw.",
    repay: (late) => `Trenau sy'n ddigon hwyr am Ad-daliad Oedi: ${late}. Mae'r cerdyn yn dangos faint.`,
    policy: (abstained) =>
      abstained
        ? "Ni allaf benderfynu hynny o'r hyn y gallaf ei wirio. Mae crynodeb ar y cerdyn i'w roi i staff yr orsaf."
        : "Mae'r cerdyn yn dangos beth mae'r rheolau'n ei ddweud, ac o ba gymal.",
    stations: (names) => `Cefais hyd i ${names}.`,
    noStations: "Ni chefais hyd i orsaf o'r enw hwnnw.",
    ticketOk: (date) => `Mae'r cod bar yn ddilys, ac yn docyn prawf ar gyfer ${date}. Nid yw'n ddilys i deithio.`,
    assistNone: "Nid oes cais Cymorth i Deithwyr ar gofnod ar gyfer y tocyn hwn eto. Gallwch ofyn am gymorth ar Fy Nhocynnau.",
    assistStatus: {
      submitted: "Mae eich cais Cymorth i Deithwyr wedi'i anfon ac yn aros am gadarnhad gan y cwmni trên.",
      confirmed: "Mae eich cais Cymorth i Deithwyr wedi'i gadarnhau. Mae staff yr orsaf yn eich disgwyl.",
      amended: "Mae eich newidiadau Cymorth i Deithwyr wedi'u hanfon ac yn aros am gadarnhad.",
      pending_timeout:
        "Nid oes cwmni trên wedi cadarnhau eich cais Cymorth i Deithwyr mewn pryd. Gallwch droi i fyny o hyd: dywedwch wrth staff yn yr orsaf neu defnyddiwch bwynt cymorth.",
      cancelled: "Mae eich cais Cymorth i Deithwyr wedi'i ganslo ac mae eich nodiadau wedi'u clirio.",
    },
    orderStatus: {
      pending: "Rydym yn gwirio eich tocyn gyda'r rheilffordd. Peidiwch â thalu eto.",
      reconciling: "Rydym yn dal i wirio eich tocyn gyda'r rheilffordd. Peidiwch â thalu eto.",
      needs_review: "Mae eich archeb gyda pherson i'w hadolygu. Peidiwch â thalu eto.",
      issued: "Mae eich tocyn wedi'i gyhoeddi. Casglwch ef o'r cerdyn isod neu agorwch Fy Nhocynnau.",
      resolved_retry: "Cadarnhawyd eich archeb ar ôl adolygiad. Casglwch eich tocyn o'r cerdyn isod neu agorwch Fy Nhocynnau.",
      resolved_refund: "Ni allem gyhoeddi'r tocyn hwn, ac mae eich archeb wedi'i had-dalu.",
      refused: "Ni phrynwyd unrhyw docyn ar gyfer yr archeb hon ac ni chymerwyd dim.",
      unknown: "Ni chafwyd hyd i archeb â'r cyfeirnod hwnnw eto. Os gwnaethoch dalu nawr, gwiriwch eto yn y man ar Fy Nhocynnau.",
    },
    refundQuote: (amount) => `Byddai ad-daliad ar y tocyn hwn yn talu ${amount} yn ôl.`,
    changeQuote: ({ date, departs, total }) => `Cost newid y tocyn hwn i'r ${departs} ar ${date} yw ${total}.`,
    shown: "Dyma'r hyn a gefais.",
    sign: "Gwiriwch ef isod. Ni chaiff dim ei brynu, ei hawlio, ei newid na'i ad-dalu nes i chi lofnodi.",
  },
};
export const copyFor = (locale: Locale | undefined): Copy => COPY[locale ?? "en-GB"];

const Fares = Schema.Struct({
  from: Schema.Struct({ name: Schema.String }),
  to: Schema.Struct({ name: Schema.String }),
  fares: Schema.Array(Schema.Struct({ amountPence: Schema.Int, ticket: Schema.Struct({ description: Schema.String }) })),
});
const Stations = Schema.Struct({ stations: Schema.Array(Schema.Struct({ crs: Schema.String, name: Schema.String })) });

const MOST_ROWS = 5;

/** A feed may shout a station's name. */
const named = (station: string): string =>
  station === station.toUpperCase() ? station.toLowerCase().replace(/(^|[\s(-])(\p{L})/gu, (_, gap: string, first: string) => gap + first.toUpperCase()) : station;

/** Written here because the Worker runtime has no Welsh date names, and answers in English instead. */
const CY_DAYS = ["Dydd Sul", "Dydd Llun", "Dydd Mawrth", "Dydd Mercher", "Dydd Iau", "Dydd Gwener", "Dydd Sadwrn"];
const CY_MONTHS = ["Ionawr", "Chwefror", "Mawrth", "Ebrill", "Mai", "Mehefin", "Gorffennaf", "Awst", "Medi", "Hydref", "Tachwedd", "Rhagfyr"];
const EN_DAY = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const day = (iso: string, locale: Locale): string => {
  const at = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(at.getTime())) return iso;
  return locale === "cy-GB" ? `${CY_DAYS[at.getUTCDay()]}, ${at.getUTCDate()} ${CY_MONTHS[at.getUTCMonth()]}` : EN_DAY.format(at);
};

function describe(answer: ToolAnswer & { readonly ok: true }, locale: Locale): string {
  const copy = COPY[locale];
  switch (answer.tool) {
    case "rail_search_split_tickets": {
      const { data } = answer as ToolAnswer<"rail_search_split_tickets"> & { readonly ok: true };
      return copy.split({
        from: locale === "cy-GB" ? stationDisplayName(data.from, locale) : named(data.fromName),
        to: locale === "cy-GB" ? stationDisplayName(data.to, locale) : named(data.toName),
        date: day(data.date, locale),
        total: data.totalDisplay,
        via: data.splitStations.map((crs) => (locale === "cy-GB" ? stationDisplayName(crs, locale) : crs)).join(", "),
        saving: data.savingsPence > 0 ? data.savingsDisplay : null,
      });
    }
    case "rail_live_departures": {
      const { data } = answer as ToolAnswer<"rail_live_departures"> & { readonly ok: true };
      const station = locale === "cy-GB" ? stationDisplayName(data.crs, locale) : named(data.stationName);
      return data.services.length === 0 ? copy.noTrains(station) : copy.board(station);
    }
    case "rail_check_delay_repay": {
      const { data } = answer as ToolAnswer<"rail_check_delay_repay"> & { readonly ok: true };
      const late = data.services.filter(({ delay, delayRepay }) => delay !== null && delayRepay?.eligible).length;
      return late === 0 ? copy.noRepay : copy.repay(late);
    }
    case "rail_inspect_eticket":
      return copy.ticketOk(day((answer as ToolAnswer<"rail_inspect_eticket"> & { readonly ok: true }).data.startDateIso, locale));
    case "rail_get_fares": {
      const found = Option.getOrNull(Schema.decodeUnknownOption(Fares)(answer.data));
      const [lowest] = (found?.fares ?? []).toSorted((a, b) => a.amountPence - b.amountPence);
      if (found === null || lowest === undefined || !isPence(lowest.amountPence)) return copy.shown;
      return copy.fare({
        from: localiseStationText(named(found.from.name), locale),
        to: localiseStationText(named(found.to.name), locale),
        price: formatGbp(lowest.amountPence),
        ticket: lowest.ticket.description,
      });
    }
    case "rail_search_stations": {
      const found = Option.getOrNull(Schema.decodeUnknownOption(Stations)(answer.data))?.stations ?? [];
      if (found.length === 0) return copy.noStations;
      return copy.stations(
        found
          .slice(0, MOST_ROWS)
          .map(({ name, crs }) => `${locale === "cy-GB" ? stationDisplayName(crs, locale) : name} (${crs})`)
          .join(", "),
      );
    }
    case "rail_lookup_policy":
      return copy.policy((answer as ToolAnswer<"rail_lookup_policy"> & { readonly ok: true }).data.abstained);
    case "rail_get_assist_status": {
      const { requests } = (answer as ToolAnswer<"rail_get_assist_status"> & { readonly ok: true }).data;
      const latest = requests[0];
      return latest === undefined ? copy.assistNone : copy.assistStatus[latest.status];
    }
    case "rail_check_order_status": {
      const { status } = (answer as ToolAnswer<"rail_check_order_status"> & { readonly ok: true }).data;
      return copy.orderStatus[status];
    }
    case "rail_quote_refund": {
      const { netDisplay } = (answer as ToolAnswer<"rail_quote_refund"> & { readonly ok: true }).data;
      return copy.refundQuote(netDisplay);
    }
    case "rail_quote_change": {
      const { date, departs, totalDueDisplay } = (answer as ToolAnswer<"rail_quote_change"> & { readonly ok: true }).data;
      return copy.changeQuote({ date: day(date, locale), departs, total: totalDueDisplay });
    }
    default:
      return copy.shown;
  }
}

/** The answer in words, with what the passenger should know of where it came from. */
export function say(answer: ToolAnswer, locale: Locale | undefined, offers: number): string {
  const copy = copyFor(locale);
  if (!answer.ok) return copy.failed(answer.message);
  // A barcode is checked against its own signature, a rule warns of its own sources, and Aftercare reads the ledger itself.
  const feedless =
    answer.tool === "rail_inspect_eticket" ||
    answer.tool === "rail_lookup_policy" ||
    answer.tool === "rail_get_assist_status" ||
    answer.tool === "rail_check_order_status" ||
    answer.tool === "rail_quote_refund" ||
    answer.tool === "rail_quote_change";
  const caveat = answer.provenance === "live" || feedless ? [] : [copy.caveat[answer.provenance]];
  return [describe(answer, locale ?? "en-GB"), ...caveat, ...(offers > 0 ? [copy.sign] : [])].join("\n");
}
