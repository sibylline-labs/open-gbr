/** Writes the corridor facts in the RSPS record layouts, so the seed goes through the real parsers. */
import type { RailFeeds } from "../dataset.ts";
import {
  FLOWS,
  LONDON_TERMINALS,
  NOT_RUNNING,
  RESTRICTIONS,
  ROUTES,
  STATIONS,
  TICKETS,
  TIMETABLE_PERIOD,
  TRAINS,
} from "./corridors.ts";

/** Fares feed dates are `ddmmyyyy`: end date first, then start date. */
const FROM_APRIL_2025 = "3112299901042025";

/** Places each text at its 1-based column. */
function record(width: number, ...cells: readonly (readonly [number, string])[]): string {
  let line = "";
  for (const [column, text] of cells) line = line.padEnd(column - 1) + text;
  return line.padEnd(width);
}

function file(records: readonly string[]): string {
  return records.map((line) => `${line}\r\n`).join("");
}

function uic(nlc: string): string {
  return `70${nlc}0`;
}

const TIPLOC_BY_CRS = new Map<string, string>(STATIONS.map(([tiploc, crs]) => [crs, tiploc]));

function parseCall(call: string) {
  const [crs = "", times = ""] = call.split(" ");
  const [arrival = "", departure = arrival] = times.split("/");
  return { tiploc: TIPLOC_BY_CRS.get(crs) ?? "", arrival, departure };
}

function schedule(uid: string, toc: string, calls: string): readonly string[] {
  const { from, to, daysRun } = TIMETABLE_PERIOD;
  const stops = calls.split(", ").map(parseCall);
  const cancellations = NOT_RUNNING.map(([start, end]) =>
    record(80, [1, `BSN${uid}${start}${end}1111111`], [80, "C"]),
  );
  const body = stops.map(({ tiploc, arrival, departure }, index) => {
    if (index === 0) return record(80, [1, "LO"], [3, tiploc], [11, departure], [16, departure], [30, "TB"]);
    if (index === stops.length - 1) {
      return record(80, [1, "LT"], [3, tiploc], [11, arrival], [16, arrival], [26, "TF"]);
    }
    return record(80, [1, "LI"], [3, tiploc], [11, arrival], [16, departure], [26, arrival + departure], [43, "T"]);
  });
  return [
    record(80, [1, `BSN${uid}${from}${to}${daysRun}`], [30, "PXX"], [80, "P"]),
    record(80, [1, "BX"], [12, `${toc}Y`]),
    ...body,
    ...cancellations,
  ];
}

function flow(flowId: string, [origin, destination, route, toc, fares]: (typeof FLOWS)[number]) {
  const prices = fares.split(", ").map((fare) => {
    const [ticket = "", pence = "", restriction = ""] = fare.split(" ");
    return record(22, [1, `RT${flowId}${ticket}${pence.padStart(8, "0")}${restriction}`]);
  });
  const header = `RF${origin}${destination}${route}000AS${FROM_APRIL_2025}${toc}00N${flowId}`;
  return [header, ...prices];
}

export function seedFeeds(): RailFeeds {
  return {
    msn: file(
      STATIONS.map(([tiploc, crs, , name, east, north, change]) =>
        record(
          82,
          [1, "A"],
          [6, name],
          [36, "0"],
          [37, tiploc],
          [44, crs],
          [50, `${crs}${east}`],
          [59, `${north}${String(change).padStart(2)}`],
        ),
      ),
    ),
    mca: file(
      TRAINS.flatMap(([toc, calls], index) =>
        schedule(`S${String(index + 1).padStart(5, "0")}`, toc, calls),
      ),
    ),
    loc: file([
      ...STATIONS.filter(([, , nlc]) => nlc !== "").map(([, crs, nlc, name]) => {
        const terminal = LONDON_TERMINALS.members.some((member) => member === crs);
        return record(
          75,
          [1, `RL${uic(nlc)}${FROM_APRIL_2025}01042025`],
          [34, `70 ${nlc}`],
          [41, name.slice(0, 16)],
          [57, crs],
          [70, terminal ? LONDON_TERMINALS.nlc : nlc],
        );
      }),
      ...STATIONS.filter(([, crs]) => LONDON_TERMINALS.members.some((member) => member === crs)).map(
        ([, crs, nlc]) => `RM${uic(LONDON_TERMINALS.nlc)}31122999${uic(nlc)}${crs}`,
      ),
    ]),
    fsc: "",
    ffl: file(FLOWS.flatMap((entry, index) => flow(String(index + 1).padStart(7, "0"), entry))),
    tty: file(
      TICKETS.map(([code, description, travelClass, kind]) =>
        record(46, [1, `R${code}${FROM_APRIL_2025}01042025`], [29, description], [44, `${travelClass}${kind}S`]),
      ),
    ),
    rte: file(
      ROUTES.map(([code, description]) =>
        record(47, [1, `RR${code}${FROM_APRIL_2025}01042025`], [32, description]),
      ),
    ),
    rst: file([
      "RRDC0104202531122999",
      ...RESTRICTIONS.map(([code, description, outward, back]) =>
        record(139, [1, `RRHC${code}`], [7, description], [37, outward], [87, back], [137, "NNY"]),
      ),
    ]),
  };
}
