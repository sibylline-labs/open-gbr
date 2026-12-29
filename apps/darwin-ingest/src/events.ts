import * as Effect from "effect/Effect";
import { Hera, HeraSchema } from "@sibylline-labs/hera";
import { createHeraLogger } from "@sibylline-labs/hera/logger";
import { defineDoor, queueClient, queueDoor, type QueueSendBinding, verifier } from "@sibylline-labs/hera/v1";
import type { Pence } from "@open-gbr/rail-core";
import { toDelayEvents } from "./board.ts";
import { assessDelayRepay, BoardQuery, DarwinDelayEvent } from "./contract.ts";
import type { BoardSource } from "./source.ts";

/** @pragma:obj srn:obj:darwin/event#raw (entry) */
export type RawDarwinEvent = unknown;

/** @pragma:obj srn:obj:darwin/event#recorded (minted: open-gbr-darwin-ingest) */
export type RecordedDarwinEvent = DarwinDelayEvent;

export const recordDarwinEvent = verifier(
  {
    name: "Darwin.recordEvent",
    from: ["srn:obj:darwin/event#raw"],
    to: "srn:obj:darwin/event#recorded",
    anchor: { srn: "srn:secret:open-gbr-darwin-ingest/RDM_DARWIN_API_KEY" },
  },
  (event: RawDarwinEvent) => HeraSchema.decode(DarwinDelayEvent, event),
);

export const railEventsClient = queueClient({
  to: "srn:res:cloudflare/queue/rail-events",
  via: "queue:push",
  in: ["srn:obj:darwin/event#recorded"],
});

export const pollDoor = defineDoor({
  door: "srn:door:open-gbr-darwin-ingest/poll",
  exposure: "cron",
  via: "cron",
  from: "srn:res:cloudflare/cron/darwin-poll",
  accepts: ["srn:obj:darwin/event#raw"],
});

const LOG_EVENTS = ["darwin.poll_failed", "darwin.delay_repay_assessed"] as const;
export const makeLogger = (sink?: Parameters<typeof createHeraLogger>[0]["sink"]) =>
  createHeraLogger({ service: "open-gbr-darwin-ingest", events: LOG_EVENTS, sink });
type DarwinLogger = ReturnType<typeof makeLogger>;

/** Major termini whose boards are polled for delays. */
export const POLLED_STATIONS = ["PAD", "KGX", "EUS", "WAT", "EDB"] as const;

const publishStation = Hera.fn("Darwin.publishStation")(function* (
  crs: string,
  source: BoardSource,
  queue: QueueSendBinding,
) {
  const query = yield* HeraSchema.decode(BoardQuery, { crs, rows: 20 });
  const events = toDelayEvents(yield* source(query));
  for (const event of events) {
    yield* railEventsClient.send(queue, "srn:obj:darwin/event#recorded", yield* recordDarwinEvent(event));
  }
  return events.length;
});

/** Publishes every current delay. One station's failure is logged and leaves the others alone. */
export const publishDelays = Hera.fn("Darwin.publishDelays")(function* (
  stations: ReadonlyArray<string>,
  source: BoardSource,
  queue: QueueSendBinding,
  log: DarwinLogger,
) {
  const results = yield* Effect.forEach(
    stations,
    (crs) =>
      publishStation(crs, source, queue).pipe(
        Effect.map((published) => ({ published, failed: 0 })),
        Effect.catch((error) =>
          log.warn("darwin.poll_failed", { crs, error }).pipe(Effect.as({ published: 0, failed: 1 })),
        ),
      ),
    { concurrency: 3 },
  );
  return {
    published: results.reduce((sum, result) => sum + result.published, 0),
    failed: results.reduce((sum, result) => sum + result.failed, 0),
  };
});

/** Darwin carries no fares, so each delay is assessed against a £100.00 single. */
const REFERENCE_TICKET = { singleLegPence: 10_000 as Pence, isReturnTicket: false, scheme: "dr15" } as const;

/** Runs Delay Repay for every delay on the queue. */
export const makeDelaysDoor = (log: DarwinLogger) =>
  queueDoor({
    door: defineDoor({
      door: "srn:door:open-gbr-darwin-ingest/delays",
      exposure: "queue",
      via: "queue:pull",
      from: "srn:res:cloudflare/queue/rail-events",
      accepts: ["srn:obj:darwin/event#recorded"],
    }),
    service: "open-gbr-darwin-ingest",
    decode: DarwinDelayEvent,
    handle: ({ body }) =>
      log.info("darwin.delay_repay_assessed", {
        eventId: body.eventId,
        source: body.source,
        delayMinutes: body.delay.minutes,
        basis: body.delay.basis,
        referenceFarePence: REFERENCE_TICKET.singleLegPence,
        ...assessDelayRepay(body.delay, REFERENCE_TICKET),
      }),
  });
