import * as Schema from "effect/Schema";
import { Hera, HeraSchema, resolveRequestId } from "@sibylline-labs/hera";
import { rpcBoundary } from "@sibylline-labs/hera/v1";
import { assessDelayRepay, BoardQuery, type DarwinBoardBinding } from "@open-gbr/darwin-ingest/contract";
import { CrsCode, mintPence } from "@open-gbr/rail-core";

const DEFAULT_ROWS = 10;

/** @pragma:obj srn:obj:darwin/board-query#raw (entry) */
export type RawBoardQuery = BoardQuery;

const Station = Schema.Struct({ crs: CrsCode });
const Digits = Schema.String.check(Schema.isPattern(/^\d{1,7}$/));

const boardQueryFields = { to: Schema.optionalKey(CrsCode), rows: Schema.optionalKey(Digits) };

const PreviewQuery = Schema.Struct({
  ...boardQueryFields,
  /** Fare for the delayed leg: a single, or half of a return. */
  fare_pence: Digits,
  ticket: Schema.optionalKey(Schema.Literals(["single", "return"])),
  scheme: Schema.optionalKey(Schema.Literals(["dr15", "dr30"])),
});

/** Public departure-board and Delay Repay routes over the Darwin Worker's binding. */
export function makeDepartureRoutes(getBinding: () => DarwinBoardBinding) {
  const darwin = rpcBoundary(
    { to: "srn:door:open-gbr-darwin-ingest/board", in: ["srn:obj:darwin/board-query#raw"] },
    getBinding,
    { service: "darwin" },
  );

  const readBoard = Hera.fn("Gateway.readBoard")(function* (
    crs: CrsCode,
    query: { readonly to?: CrsCode; readonly rows?: string },
  ) {
    const input = yield* HeraSchema.decode(BoardQuery, {
      crs,
      ...(query.to === undefined ? {} : { to: query.to }),
      rows: Number(query.rows ?? DEFAULT_ROWS),
    });
    return yield* darwin.board(input);
  });

  const departures = Hera.publicRoute({
    name: "Gateway.departures",
    method: "GET",
    path: "/v1/stations/:crs/departures",
    service: "open-gbr-gateway",
    params: Station,
    query: Schema.Struct(boardQueryFields),
    strictQuery: true,
    handler: ({ params, query }) => readBoard(params.crs, query),
  });

  const delayRepay = Hera.publicRoute({
    name: "Gateway.delayRepayPreview",
    method: "GET",
    path: "/v1/stations/:crs/delay-repay",
    service: "open-gbr-gateway",
    params: Station,
    query: PreviewQuery,
    strictQuery: true,
    handler: ({ params, query }) =>
      Hera.fn("Gateway.previewDelayRepay")(function* () {
        const ticket = {
          singleLegPence: yield* mintPence(Number(query.fare_pence)),
          isReturnTicket: query.ticket === "return",
          scheme: query.scheme ?? "dr15",
        } as const;
        const board = yield* readBoard(params.crs, query);
        return {
          ...board,
          ticket,
          notice: "Estimate only. The operator decides a claim on the actual arrival time.",
          services: board.services.map((service) => ({
            ...service,
            // Null, not ineligible: a cancellation or unknown delay depends on the train actually caught.
            delayRepay: service.delay === null ? null : assessDelayRepay(service.delay, ticket),
          })),
        };
      })(),
  });

  const router = Hera.router([departures, delayRepay]);
  return (request: Request): Promise<Response> =>
    router(request, { heraCtx: { requestId: resolveRequestId(request, undefined, "external") } });
}
