import type { LdbwsBoard, LdbwsService } from "./ldbws.ts";

interface FixtureTrain {
  readonly id: string;
  readonly to: readonly [crs: string, name: string];
  readonly std: string;
  readonly etd: string;
  readonly platform?: string;
  readonly calls: ReadonlyArray<readonly [crs: string, name: string, st: string, et: string]>;
  readonly reason?: string;
}

const TRAINS: ReadonlyArray<FixtureTrain> = [
  {
    id: "1000001PADTON__",
    to: ["BRI", "Bristol Temple Meads"],
    std: "17:30",
    etd: "On time",
    platform: "3",
    calls: [
      ["RDG", "Reading", "17:53", "On time"],
      ["SWI", "Swindon", "18:21", "On time"],
      ["BRI", "Bristol Temple Meads", "19:05", "On time"],
    ],
  },
  {
    id: "1000002PADTON__",
    to: ["SWA", "Swansea"],
    std: "17:48",
    etd: "17:58",
    platform: "1",
    calls: [
      ["RDG", "Reading", "18:11", "18:24"],
      ["CDF", "Cardiff Central", "19:38", "19:55"],
      ["SWA", "Swansea", "20:36", "20:52"],
    ],
    reason: "This train has been delayed by a signalling problem",
  },
  {
    id: "1000003PADTON__",
    to: ["PNZ", "Penzance"],
    std: "18:03",
    etd: "18:33",
    platform: "7",
    calls: [
      ["EXD", "Exeter St Davids", "20:08", "20:43"],
      ["PLY", "Plymouth", "21:08", "21:46"],
      ["PNZ", "Penzance", "23:10", "23:49"],
    ],
    reason: "This train has been delayed by a late running train being in front of this one",
  },
  {
    id: "1000004PADTON__",
    to: ["OXF", "Oxford"],
    std: "18:12",
    etd: "19:14",
    calls: [
      ["RDG", "Reading", "18:37", "19:40"],
      ["OXF", "Oxford", "19:04", "20:09"],
    ],
    reason: "This train has been delayed by a shortage of train crew",
  },
  {
    id: "1000005PADTON__",
    to: ["HFD", "Hereford"],
    std: "18:22",
    etd: "20:20",
    calls: [
      ["WOS", "Worcester Shrub Hill", "20:29", "22:31"],
      ["HFD", "Hereford", "21:22", "23:26"],
    ],
    reason: "This train has been delayed by flooding",
  },
  {
    id: "1000006PADTON__",
    to: ["CDF", "Cardiff Central"],
    std: "18:48",
    etd: "Delayed",
    calls: [
      ["RDG", "Reading", "19:11", "Delayed"],
      ["CDF", "Cardiff Central", "20:38", "Delayed"],
    ],
    reason: "This train has been delayed by a fault on this train",
  },
  {
    id: "1000007PADTON__",
    to: ["BRI", "Bristol Temple Meads"],
    std: "19:00",
    etd: "Cancelled",
    calls: [["BRI", "Bristol Temple Meads", "20:35", "Cancelled"]],
    reason: "This train has been cancelled because of overrunning engineering works",
  },
];

function toLdbwsService(train: FixtureTrain): LdbwsService {
  const cancelled = train.etd === "Cancelled";
  return {
    serviceID: train.id,
    operator: "Great Western Railway",
    operatorCode: "GW",
    origin: [{ locationName: "London Paddington", crs: "PAD" }],
    destination: [{ crs: train.to[0], locationName: train.to[1] }],
    std: train.std,
    etd: train.etd,
    platform: train.platform ?? null,
    isCancelled: cancelled,
    cancelReason: cancelled ? train.reason : null,
    delayReason: cancelled ? null : train.reason,
    subsequentCallingPoints: [
      {
        callingPoint: train.calls.map(([crs, locationName, st, et]) => ({
          crs,
          locationName,
          st,
          et,
          isCancelled: cancelled,
        })),
      },
    ],
  };
}

/** The one station the offline fixture covers. */
export const FIXTURE_CRS = "PAD";

/**
 * A fixed London Paddington board in the LDBWS wire shape. The services are invented; between them
 * they cover on time, every Delay Repay band, a delay with no estimate, and a cancellation.
 */
export function fixtureBoard(query: { readonly to?: string | undefined; readonly rows: number }): LdbwsBoard {
  const calling = TRAINS.filter(
    (train) => query.to === undefined || train.calls.some(([crs]) => crs === query.to),
  );
  return {
    generatedAt: "2026-12-21T17:25:00.0000000+00:00",
    locationName: "London Paddington",
    crs: FIXTURE_CRS,
    trainServices: calling.slice(0, query.rows).map(toLdbwsService),
  };
}
