/** Runs the nine read-only tools. What each answers is what `/mcp` and the chat Worker both show. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera, HeraError, HeraSchema } from "@sibylline-labs/hera";
import { assessDelayRepay, BoardQuery, type DepartureBoard, type DepartureService } from "@open-gbr/darwin-ingest/contract";
import { AreaId, LIVE_PATHS, LiveQuery, readScope, scopeSearch, TrainId } from "@open-gbr/live-ingest/contract";
import {
  type CouponType,
  CrsCode,
  type DelayRepayResult,
  type DelayRepayScheme,
  formatGbp,
  mintPence,
  type Pence,
  RailcardQuerySchema,
  TEST_ISSUING_SYSTEM_ID,
  TEST_UNACCREDITED_WATERMARK_BANNER,
  TEST_UNACCREDITED_WATERMARK_SHORT,
} from "@open-gbr/rail-core";
import type { ReadOnlyToolName } from "./catalog.ts";
import type { RailReadPorts } from "./ports.ts";
import { DEFAULT_TRAVEL_DATE, queryCorridorSplit, type SplitSearchResult, StationOrGroup } from "./split.ts";
import { getJourneyJson, getLiveJson } from "./upstream.ts";

const DEFAULT_DEPARTURE_ROWS = 10;

const TravelDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));
const ClockTime = Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/));

const PassengerFields = {
  adults: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 9 }))),
  children: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9 }))),
  railcards: Schema.optionalKey(Schema.Array(RailcardQuerySchema).check(Schema.isBetweenLength(1, 9))),
  ticketType: Schema.optionalKey(Schema.Literals(["single", "return", "open_return"])),
} as const;

const SearchSplitArgs = Schema.Struct({
  from: StationOrGroup,
  to: StationOrGroup,
  date: Schema.optionalKey(TravelDate),
  departAfter: Schema.optionalKey(ClockTime),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
  railcard: Schema.optionalKey(RailcardQuerySchema),
  throughOnly: Schema.optionalKey(Schema.Boolean),
  ...PassengerFields,
  returnDate: Schema.optionalKey(TravelDate),
  returnTime: Schema.optionalKey(ClockTime),
});

const LiveDeparturesArgs = Schema.Struct({
  crs: CrsCode,
  to: Schema.optionalKey(CrsCode),
  rows: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
});

const SearchStationsArgs = Schema.Struct({
  q: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(60))),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});

const GetFaresArgs = Schema.Struct({
  from: StationOrGroup,
  to: StationOrGroup,
  date: Schema.optionalKey(TravelDate),
  departAt: Schema.optionalKey(ClockTime),
  ...PassengerFields,
});

const LiveDetailArgs = Schema.Struct({ train: TrainId });
const LiveSignalsArgs = Schema.Struct({ areaId: AreaId });

const InspectEticketArgs = Schema.Struct({
  utn: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9]{11}$/))),
  barcode: Schema.optionalKey(Schema.String.check(Schema.isMinLength(233), Schema.isMaxLength(300))),
  payload: Schema.optionalKey(Schema.String.check(Schema.isMinLength(233), Schema.isMaxLength(300))),
});

const CheckDelayRepayArgs = Schema.Struct({
  crs: CrsCode,
  farePence: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000_000 })),
  to: Schema.optionalKey(CrsCode),
  rows: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
  ticket: Schema.optionalKey(Schema.Literals(["single", "return"])),
  scheme: Schema.optionalKey(Schema.Literals(["dr15", "dr30"])),
});

export interface InspectedEticket {
  readonly validFormat: true;
  readonly barcodeType: "06";
  readonly utn: string;
  readonly ubi: string;
  readonly issuingSystemId: string;
  readonly sequence9: string;
  readonly isUnaccreditedTestKey: boolean;
  readonly unaccreditedTestWatermark: typeof TEST_UNACCREDITED_WATERMARK_SHORT | null;
  readonly watermarkBanner: typeof TEST_UNACCREDITED_WATERMARK_BANNER | null;
  readonly validForRailTravel: false;
  readonly barrierAccepted: false;
  readonly originNlc: string;
  readonly destinationNlc: string;
  readonly startDateIso: string;
  readonly couponType: CouponType;
  readonly totalPence?: Pence;
  readonly totalDisplay?: string;
}

/** A departure board with what Delay Repay would owe on each train for one fare. */
export interface DelayRepayBoard extends DepartureBoard {
  readonly ticket: {
    readonly singleLegPence: Pence;
    readonly isReturnTicket: boolean;
    readonly scheme: DelayRepayScheme;
    readonly singleLegDisplay: string;
  };
  readonly notice: string;
  readonly services: ReadonlyArray<
    DepartureService & { readonly delayRepay: (DelayRepayResult & { readonly refundDisplay: string }) | null }
  >;
}

/** What each tool answers. `unknown` is JSON passed on from the Worker that owns it. */
export interface ReadOnlyToolResults extends Record<ReadOnlyToolName, unknown> {
  readonly rail_search_split_tickets: SplitSearchResult;
  readonly rail_live_departures: DepartureBoard;
  readonly rail_inspect_eticket: InspectedEticket;
  readonly rail_check_delay_repay: DelayRepayBoard;
}

/** The arguments do not fit the tool's schema. */
export class InvalidToolArgumentsError extends HeraError.define("InvalidToolArgumentsError", {
  code: "invalid_request",
  status: 400,
  publicMessage: "Invalid tool arguments",
}) {}

const readBoard = Hera.fn("RailTools.readBoard")(function* (
  { darwin }: RailReadPorts,
  input: typeof LiveDeparturesArgs.Type,
) {
  if (darwin === undefined) {
    return yield* HeraError.serviceUnavailable("Darwin departure binding is not configured");
  }
  const query = yield* HeraSchema.decode(BoardQuery, {
    crs: input.crs,
    ...(input.to === undefined ? {} : { to: input.to }),
    rows: input.rows ?? DEFAULT_DEPARTURE_ROWS,
  });
  return yield* darwin.board(query);
});

/** Opens a signed RSPS3001 Type 06 barcode. Fails on a broken seal, a live operator's issuer code, or a UTN that is not its own. */
export const openEticket = Hera.fn("RailTools.openEticket")(function* (
  { openBarcode }: Pick<RailReadPorts, "openBarcode">,
  input: { readonly barcode233: string; readonly utn?: string },
) {
  const decoded = yield* openBarcode(input.barcode233);
  if (input.utn !== undefined && decoded.utn.toUpperCase() !== input.utn.trim().toUpperCase()) {
    return yield* HeraError.badRequest("Provided UTN does not match signed RSPS3001 barcode UTN");
  }
  const price = decoded.payload.purchaseDetails?.purchasePricePence;
  const isUnaccredited = decoded.header.issuingSystemId === TEST_ISSUING_SYSTEM_ID;
  return {
    validFormat: true,
    barcodeType: "06",
    utn: decoded.utn,
    ubi: decoded.ubi,
    issuingSystemId: decoded.header.issuingSystemId,
    sequence9: decoded.header.utnSequence9,
    isUnaccreditedTestKey: isUnaccredited,
    unaccreditedTestWatermark: isUnaccredited ? TEST_UNACCREDITED_WATERMARK_SHORT : null,
    watermarkBanner: decoded.watermark,
    validForRailTravel: false,
    barrierAccepted: false,
    originNlc: decoded.payload.originNlc,
    destinationNlc: decoded.payload.destinationNlc,
    startDateIso: decoded.startDateIso,
    couponType: decoded.payload.couponType,
    ...(price === undefined ? {} : { totalPence: price, totalDisplay: formatGbp(price) }),
  } satisfies InspectedEticket;
});

const inspectEticket = Hera.fn("RailTools.inspectEticket")(function* (
  ports: RailReadPorts,
  { barcode, payload, utn }: typeof InspectEticketArgs.Type,
) {
  const barcode233 = barcode ?? payload;
  if (barcode233 === undefined) return yield* new InvalidToolArgumentsError({});
  return yield* openEticket(ports, { barcode233, ...(utn === undefined ? {} : { utn }) });
});

const checkDelayRepay = Hera.fn("RailTools.checkDelayRepay")(function* (
  ports: RailReadPorts,
  args: typeof CheckDelayRepayArgs.Type,
) {
  const singleLegPence = yield* mintPence(args.farePence);
  const ticket = {
    singleLegPence,
    isReturnTicket: args.ticket === "return",
    scheme: args.scheme ?? "dr15",
  } as const;
  const board = yield* readBoard(ports, {
    crs: args.crs,
    ...(args.to === undefined ? {} : { to: args.to }),
    ...(args.rows === undefined ? {} : { rows: args.rows }),
  });
  return {
    ...board,
    ticket: {
      ...ticket,
      singleLegDisplay: formatGbp(singleLegPence),
    },
    notice: "Estimate only. The operator decides a claim on the actual arrival time.",
    services: board.services.map((service) => ({
      ...service,
      delayRepay:
        service.delay === null
          ? null
          : (() => {
              const assessed = assessDelayRepay(service.delay, ticket);
              return {
                ...assessed,
                refundDisplay: formatGbp(assessed.refundPence),
              };
            })(),
    })),
  };
});

const getFares = (ports: RailReadPorts, args: typeof GetFaresArgs.Type) => {
  const { from, to, date, departAt, railcards, ticketType, adults, children } = args;
  const params = new URLSearchParams({ from, to, date: date ?? DEFAULT_TRAVEL_DATE });
  if (departAt !== undefined) params.set("departAt", departAt);
  if (railcards !== undefined) params.set("railcards", railcards.join(","));
  if (ticketType !== undefined) params.set("ticketType", ticketType);
  if (adults !== undefined) params.set("adults", String(adults));
  if (children !== undefined) params.set("children", String(children));
  return getJourneyJson(ports, "/v1/fares", params);
};

const searchStations = (ports: RailReadPorts, { q, limit }: typeof SearchStationsArgs.Type) => {
  const params = new URLSearchParams();
  if (q !== undefined) params.set("q", q);
  if (limit !== undefined) params.set("limit", String(limit));
  return getJourneyJson(ports, "/v1/stations", params);
};

type Run<A> = (ports: RailReadPorts, args: unknown) => Effect.Effect<A, unknown>;

const tool =
  <S extends Schema.Decoder<unknown>, A>(
    schema: S,
    run: (ports: RailReadPorts, args: S["Type"]) => Effect.Effect<A, unknown>,
  ): Run<A> =>
  (ports, args) =>
    HeraSchema.decode(schema, args).pipe(
      Effect.mapError(() => new InvalidToolArgumentsError({})),
      Effect.flatMap((decoded) => run(ports, decoded)),
    );

const TOOLS: { readonly [N in ReadOnlyToolName]: Run<ReadOnlyToolResults[N]> } = {
  rail_search_split_tickets: tool(SearchSplitArgs, queryCorridorSplit),
  rail_live_departures: tool(LiveDeparturesArgs, readBoard),
  rail_inspect_eticket: tool(InspectEticketArgs, inspectEticket),
  rail_check_delay_repay: tool(CheckDelayRepayArgs, checkDelayRepay),
  rail_search_stations: tool(SearchStationsArgs, searchStations),
  rail_get_fares: tool(GetFaresArgs, getFares),
  rail_live_trains: tool(LiveQuery, (ports, query) =>
    Effect.flatMap(readScope(query), (scope) => getLiveJson(ports, `${LIVE_PATHS.snapshot}${scopeSearch(scope)}`)),
  ),
  rail_live_train_detail: tool(LiveDetailArgs, (ports, { train }) =>
    getLiveJson(ports, LIVE_PATHS.train.replace(":id", encodeURIComponent(train))),
  ),
  rail_live_signals: tool(LiveSignalsArgs, (ports, { areaId }) =>
    getLiveJson(ports, LIVE_PATHS.area.replace(":areaId", areaId)),
  ),
};

/** Decodes `args` for the tool and runs it. Arguments that do not fit fail with `InvalidToolArgumentsError`. */
export const runReadOnlyTool = <N extends ReadOnlyToolName>(
  ports: RailReadPorts,
  name: N,
  args: unknown,
): Effect.Effect<ReadOnlyToolResults[N], unknown> => TOOLS[name](ports, args === undefined ? {} : args);
