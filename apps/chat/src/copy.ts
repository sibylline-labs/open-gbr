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
  readonly train: (row: { due: string; to: string; now: string; platform: string | null }) => string;
  readonly fare: (fare: { from: string; to: string; price: string; ticket: string }) => string;
  readonly noRepay: string;
  readonly repay: (row: { due: string; minutes: number; refund: string }) => string;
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
    board: (at) => `Next from ${at}:`,
    train: ({ due, to, now, platform }) => `${due} to ${to}: ${now}${platform === null ? "" : `, platform ${platform}`}.`,
    fare: ({ from, to, price, ticket }) => `The lowest fare from ${from} to ${to} is ${price} (${ticket}).`,
    noRepay: "None of the trains listed now is late enough for Delay Repay on that ticket.",
    repay: ({ due, minutes, refund }) => `The ${due} is ${minutes} minutes late. Delay Repay would be about ${refund}.`,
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
    board: (at) => `Nesaf o ${at}:`,
    train: ({ due, to, now, platform }) => `${due} i ${to}: ${now}${platform === null ? "" : `, platfform ${platform}`}.`,
    fare: ({ from, to, price, ticket }) => `Y pris isaf o ${from} i ${to} yw ${price} (${ticket}).`,
    noRepay: "Nid oes yr un o'r trenau a restrir nawr yn ddigon hwyr ar gyfer Ad-daliad Oedi ar y tocyn hwnnw.",
    repay: ({ due, minutes, refund }) => `Mae trên ${due} ${minutes} munud yn hwyr. Byddai'r Ad-daliad Oedi tua ${refund}.`,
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

function describe(answer: ToolAnswer & { readonly ok: true }, copy: Copy): string {
  switch (answer.tool) {
    case "rail_search_split_tickets": {
      const { data } = answer as ToolAnswer<"rail_search_split_tickets"> & { readonly ok: true };
      return copy.split({
        from: data.fromName,
        to: data.toName,
        date: data.date,
        total: data.totalDisplay,
        via: data.splitStations.join(", "),
        saving: data.savingsPence > 0 ? data.savingsDisplay : null,
      });
    }
    case "rail_live_departures": {
      const { data } = answer as ToolAnswer<"rail_live_departures"> & { readonly ok: true };
      if (data.services.length === 0) return copy.noTrains(data.stationName);
      const rows = data.services.slice(0, MOST_ROWS).map((service) =>
        copy.train({
          due: service.scheduledDeparture,
          to: service.destination ?? "?",
          now: service.expectedDeparture ?? "?",
          platform: service.platform,
        }),
      );
      return [copy.board(data.stationName), ...rows].join("\n");
    }
    case "rail_check_delay_repay": {
      const { data } = answer as ToolAnswer<"rail_check_delay_repay"> & { readonly ok: true };
      const owed = data.services.flatMap(({ scheduledDeparture, delay, delayRepay }) =>
        delay !== null && delayRepay?.eligible
          ? [copy.repay({ due: scheduledDeparture, minutes: delay.minutes, refund: delayRepay.refundDisplay })]
          : [],
      );
      return owed.length === 0 ? copy.noRepay : owed.slice(0, MOST_ROWS).join("\n");
    }
    case "rail_inspect_eticket":
      return copy.ticketOk((answer as ToolAnswer<"rail_inspect_eticket"> & { readonly ok: true }).data.startDateIso);
    case "rail_get_fares": {
      const found = Option.getOrNull(Schema.decodeUnknownOption(Fares)(answer.data));
      const [lowest] = (found?.fares ?? []).toSorted((a, b) => a.amountPence - b.amountPence);
      if (found === null || lowest === undefined || !isPence(lowest.amountPence)) return copy.shown;
      return copy.fare({ from: found.from.name, to: found.to.name, price: formatGbp(lowest.amountPence), ticket: lowest.ticket.description });
    }
    case "rail_search_stations": {
      const found = Option.getOrNull(Schema.decodeUnknownOption(Stations)(answer.data))?.stations ?? [];
      if (found.length === 0) return copy.noStations;
      return copy.stations(found.slice(0, MOST_ROWS).map(({ name, crs }) => `${name} (${crs})`).join(", "));
    }
    default:
      return copy.shown;
  }
}

/** The answer in words, with what the passenger should know of where it came from. */
export function say(answer: ToolAnswer, locale: Locale | undefined, offers: number): string {
  const copy = copyFor(locale);
  if (!answer.ok) return copy.failed(answer.message);
  // A barcode is checked against its own signature, so there is no feed to doubt.
  const caveat = answer.provenance === "live" || answer.tool === "rail_inspect_eticket" ? [] : [copy.caveat[answer.provenance]];
  return [describe(answer, copy), ...caveat, ...(offers > 0 ? [copy.sign] : [])].join("\n");
}
