/**
 * What an access token may read. The public door routes by this table, and the API's document is made from it, so a read
 * cannot be served without being described.
 */
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { HeraError } from "@sibylline-labs/hera";
import { DepartureBoard } from "@open-gbr/darwin-ingest/contract";
import { AreaId, LiveAreaReply, LiveQuery, LiveSnapshot, LiveTrainReply, TrainId } from "@open-gbr/live-ingest/contract";
import { ConsentedAccount, ConsentedTicket, type UserId } from "../../accounts/src/contract.ts";
import type { Scope } from "../../clients/src/contract.ts";
import { FaresQuery, FaresReply, JourneysQuery, JourneysReply, StationsQuery, StationsReply } from "../../journey/src/contract.ts";
import type { GatewayClients } from "./clients.ts";
import { BoardFilter, Station } from "./departures.ts";

export type Read = {
  readonly id: string;
  readonly path: string;
  readonly scope: Scope;
  readonly summary: string;
  readonly params?: Schema.Top;
  readonly query?: Schema.Top;
  /** The body of a 200. */
  readonly reply: Schema.Top;
} & (
  | {
      /** How long the edge keeps the answer, which is the same for everyone. */
      readonly seconds: number;
    }
  | {
      /** The passenger's own, read for them each time. */
      readonly own: (clients: Pick<GatewayClients, "accounts">, userId: UserId) => Effect.Effect<unknown, HeraError>;
    }
);

/** What Hera's own routes put around an answer, and what the public door puts around a passenger's. */
const answered = (schema: Schema.Top) =>
  Schema.Struct({
    ok: Schema.Literal(true),
    data: schema.annotate({ description: "The answer. Its members are also repeated beside it. Read them here" }),
    request_id: Schema.String.annotate({ description: "The request that fetched this answer, which may be an earlier one" }),
  });
const own = (schema: Schema.Top) => Schema.Struct({ data: schema });

export const READS: readonly Read[] = [
  { id: "findStations", path: "/v1/stations", scope: "rail:read", seconds: 3600, summary: "Find stations by name or code", query: StationsQuery, reply: answered(StationsReply) },
  { id: "findFares", path: "/v1/fares", scope: "rail:read", seconds: 30, summary: "Fares between two stations on a date", query: FaresQuery, reply: answered(FaresReply) },
  {
    id: "searchJourneys",
    path: "/v1/journeys/search",
    scope: "rail:read",
    seconds: 30,
    summary: "Trains between two stations, each with its fares and the cheapest split tickets",
    query: JourneysQuery,
    reply: answered(JourneysReply),
  },
  {
    id: "readDepartures",
    path: "/v1/stations/:crs/departures",
    scope: "rail:read",
    seconds: 15,
    summary: "The next departures from a station, with delays",
    params: Station,
    query: BoardFilter,
    reply: answered(DepartureBoard),
  },
  {
    id: "readLiveSnapshot",
    path: "/v1/live/snapshot",
    scope: "live:read",
    seconds: 3,
    summary: "Where trains are now: all of Great Britain, or one of area, bbox and train. Ask every 3 seconds at most",
    query: LiveQuery,
    reply: LiveSnapshot,
  },
  {
    id: "readLiveArea",
    path: "/v1/live/areas/:areaId",
    scope: "live:read",
    seconds: 3,
    summary: "The track diagram of one signalling area",
    params: Schema.Struct({ areaId: AreaId }),
    reply: LiveAreaReply,
  },
  {
    id: "readLiveTrain",
    path: "/v1/live/trains/:id",
    scope: "live:read",
    seconds: 3,
    summary: "One running train, by the id a snapshot gives it",
    params: Schema.Struct({ id: TrainId }),
    reply: LiveTrainReply,
  },
  {
    id: "readAccount",
    path: "/v1/account",
    scope: "account:read",
    summary: "The account number and email address of the passenger who agreed",
    reply: own(ConsentedAccount),
    own: ({ accounts }, userId) => accounts.consentedAccount({ userId }),
  },
  {
    id: "readTickets",
    path: "/v1/account/tickets",
    scope: "tickets:read",
    summary: "The saved tickets of the passenger who agreed",
    reply: own(Schema.Array(ConsentedTicket)),
    own: ({ accounts }, userId) => accounts.consentedTickets({ userId }),
  },
];
