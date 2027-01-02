/** What the concierge says without a model. Every figure in it is read from a tool's answer. */
import { formatGbp, isPence } from "@open-gbr/rail-core";
import { Option, Schema } from "effect";
import type { ChatRequest, Provenance } from "./contract.ts";
import type { ToolAnswer } from "./tools.ts";

export type Locale = NonNullable<ChatRequest["locale"]>;

interface Copy {
  readonly help: string;
  readonly assist: string;
  readonly whichStations: string;
  readonly whichTicket: string;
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
  readonly shown: string;
  readonly sign: string;
}

const COPY: Readonly<Record<Locale, Copy>> = {
  "en-GB": {
    help: "I can look up fares and split tickets, next departures, live trains, stations and Delay Repay. Try: cheapest ticket from Cardiff to London Paddington.",
    assist: "Passenger Assist is free, and can be booked up to two hours before you travel on 0800 022 3720. Staff will help you at the station too if you have not booked.",
    whichStations: "Which stations? Try: from Cardiff Central to London Paddington.",
    whichTicket: "I need the ticket to check Delay Repay. Sign in and save it to your wallet, or open it there and ask again.",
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
    shown: "Here is what I found.",
    sign: "Check it below. Nothing is bought or claimed until you sign.",
  },
  "cy-GB": {
    help: "Gallaf chwilio am brisiau a thocynnau hollt, y trenau nesaf, trenau byw, gorsafoedd ac Ad-daliad Oedi. Er enghraifft: cheapest ticket from Cardiff to London Paddington.",
    assist: "Mae Cymorth i Deithwyr am ddim, a gellir ei drefnu hyd at ddwy awr cyn teithio ar 0800 022 3720. Bydd staff yn eich helpu yn yr orsaf hefyd os nad ydych wedi trefnu.",
    whichStations: "Pa orsafoedd? Er enghraifft: from Cardiff Central to London Paddington.",
    whichTicket: "Mae angen y tocyn arnaf i wirio Ad-daliad Oedi. Mewngofnodwch a'i gadw yn eich waled, neu agorwch ef yno a gofynnwch eto.",
    failed: () => "Ni allwn chwilio am hynny. Rhowch gynnig arall arni yn y man.",
    caveat: {
      timetable: "Daw hyn o'r amserlen gyhoeddedig, heb wybodaeth fyw.",
      estimate: "Amcangyfrif o fodel o'r rhwydwaith yw hwn, nid pris nac amser cyhoeddedig.",
      sample: "Data enghreifftiol yw hwn, nid trenau go iawn.",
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
    shown: "Dyma'r hyn a gefais.",
    sign: "Gwiriwch ef isod. Ni chaiff dim ei brynu na'i hawlio nes i chi lofnodi.",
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
        from: named(data.fromName),
        to: named(data.toName),
        date: day(data.date, locale),
        total: data.totalDisplay,
        via: data.splitStations.join(", "),
        saving: data.savingsPence > 0 ? data.savingsDisplay : null,
      });
    }
    case "rail_live_departures": {
      const { data } = answer as ToolAnswer<"rail_live_departures"> & { readonly ok: true };
      return data.services.length === 0 ? copy.noTrains(named(data.stationName)) : copy.board(named(data.stationName));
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
      return copy.fare({ from: named(found.from.name), to: named(found.to.name), price: formatGbp(lowest.amountPence), ticket: lowest.ticket.description });
    }
    case "rail_search_stations": {
      const found = Option.getOrNull(Schema.decodeUnknownOption(Stations)(answer.data))?.stations ?? [];
      if (found.length === 0) return copy.noStations;
      return copy.stations(found.slice(0, MOST_ROWS).map(({ name, crs }) => `${name} (${crs})`).join(", "));
    }
    case "rail_lookup_policy":
      return copy.policy((answer as ToolAnswer<"rail_lookup_policy"> & { readonly ok: true }).data.abstained);
    default:
      return copy.shown;
  }
}

/** The answer in words, with what the passenger should know of where it came from. */
export function say(answer: ToolAnswer, locale: Locale | undefined, offers: number): string {
  const copy = copyFor(locale);
  if (!answer.ok) return copy.failed(answer.message);
  // A barcode is checked against its own signature, and a rule warns of its own sources.
  const feedless = answer.tool === "rail_inspect_eticket" || answer.tool === "rail_lookup_policy";
  const caveat = answer.provenance === "live" || feedless ? [] : [copy.caveat[answer.provenance]];
  return [describe(answer, locale ?? "en-GB"), ...caveat, ...(offers > 0 ? [copy.sign] : [])].join("\n");
}
