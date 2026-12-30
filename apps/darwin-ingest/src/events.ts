import * as Effect from "effect/Effect";
import { Hera, HeraSchema } from "@sibylline-labs/hera";
import { createHeraLogger } from "@sibylline-labs/hera/logger";
import {
  defineDoor,
  queueClient,
  queueDoor,
  rpcBoundary,
  type QueueSendBinding,
  verifier,
} from "@sibylline-labs/hera/v1";
import type { Pence } from "@open-gbr/rail-core";
import { OPEN_GBR_DEFAULT_ORG_ID, type TisDelayRepayBinding } from "../../tis/src/contract.ts";
import { toDelayEvents } from "./board.ts";
import { assessDelayRepay, BoardQuery, DarwinDelayEvent } from "./contract.ts";
import type { BoardSource } from "./source.ts";

/** @pragma:obj srn:obj:darwin/event#raw (entry) */
export type RawDarwinEvent = unknown;

/** @pragma:obj srn:obj:darwin/event#recorded (minted: open-gbr-darwin-ingest) */
export type RecordedDarwinEvent = DarwinDelayEvent;

export interface DelaysDoorEnv {
  readonly TIS?: TisDelayRepayBinding;
}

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

const LOG_EVENTS = [
  "darwin.poll_failed",
  "darwin.delay_repay_assessed",
  "darwin.delay_repay_settled",
] as const;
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

/** Darwin carries no fares, so each delay is assessed against a £100.00 single for telemetry. */
const REFERENCE_TICKET = { singleLegPence: 10_000 as Pence, isReturnTicket: false, scheme: "dr15" } as const;

const delaysDoorSpec = defineDoor({
  door: "srn:door:open-gbr-darwin-ingest/delays",
  exposure: "queue",
  via: "queue:pull",
  from: "srn:res:cloudflare/queue/rail-events",
  accepts: ["srn:obj:darwin/event#recorded"],
});

/**
 * Consumes `rail-events` messages, logs the reference assessment, and dispatches idempotent
 * `TisDelayRepayEntrypoint.delayRepay()` RPC settlement keyed on `eventId` when `env.TIS` is bound.
 */
export const makeDelaysDoor = (log: DarwinLogger) =>
  queueDoor<typeof delaysDoorSpec, typeof DarwinDelayEvent, DelaysDoorEnv>({
    door: delaysDoorSpec,
    service: "open-gbr-darwin-ingest",
    decode: DarwinDelayEvent,
    handle: ({ body }, env) =>
      Effect.gen(function* () {
        yield* log.info("darwin.delay_repay_assessed", {
          eventId: body.eventId,
          source: body.source,
          delayMinutes: body.delay.minutes,
          basis: body.delay.basis,
          referenceFarePence: REFERENCE_TICKET.singleLegPence,
          ...assessDelayRepay(body.delay, REFERENCE_TICKET),
        });

        const tisBinding = env?.TIS;
        if (tisBinding === undefined) return;

        const tis = rpcBoundary(
          { to: "srn:door:open-gbr-tis/delay-repay", in: ["srn:obj:darwin/event#recorded"] },
          () => tisBinding,
          { service: "tis" },
        );
        const receipt = yield* tis.delayRepay(OPEN_GBR_DEFAULT_ORG_ID, {
          kind: "darwin_event",
          eventId: body.eventId,
          boardingCrs: body.boardingCrs,
          alightingCrs: body.alightingCrs,
          ...(body.callingCrs === undefined ? {} : { callingCrs: body.callingCrs }),
          delayMinutes: body.delay.minutes,
          delayedToc: body.operatorCode,
          serviceId: body.serviceId,
          scheduledDeparture: body.scheduledDeparture,
          observedAt: body.observedAt,
          source: body.source,
        });

        yield* log.info("darwin.delay_repay_settled", {
          eventId: receipt.eventId,
          boardingCrs: receipt.boardingCrs,
          alightingCrs: receipt.alightingCrs,
          delayMinutes: receipt.delayMinutes,
          matchedTickets: receipt.matchedTickets,
          settledCount: receipt.settledCount,
          duplicateCount: receipt.duplicateCount,
          totalDeltaPence: receipt.totalDeltaPence,
        });
      }),
  });
