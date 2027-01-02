/** What the public read routes take and answer. The handlers in `routes.ts` are held to these, and the API's document is made from them. */
import { CrsCode, normalizeRailcardCode, RailcardCodeSchema, RailcardQuerySchema, StationGroupId, toIsoDate, type RailcardCode } from "@open-gbr/rail-core";
import * as Schema from "effect/Schema";

const text = (pattern: RegExp, description: string) =>
  Schema.String.check(Schema.isPattern(pattern)).annotate({ description });

const TravelDate = text(/^\d{4}-\d{2}-\d{2}$/u, "A date, YYYY-MM-DD").check(
  Schema.makeFilter((value: string) => toIsoDate(value) !== null, { expected: "a YYYY-MM-DD date" }),
);
const ClockTime = text(/^([01]\d|2[0-3]):[0-5]\d$/u, "A time of day, HH:MM");
const JourneyLimit = text(/^([1-9]|1\d|20)$/u, "1 to 20 journeys. 5 without it");
const StationLimit = text(/^([1-9]|[1-4]\d|50)$/u, "1 to 50 stations. 15 without it");
const Adults = text(/^[1-9]$/u, "1 to 9 adults. 1 without it");
const Children = text(/^[0-9]$/u, "0 to 9 children. None without it");
const TicketSearch = Schema.Literals(["single", "return", "open_return"]);
const Railcard = RailcardQuerySchema.annotate({ description: "A Railcard code (YNG, TSU, 2TR, NEW, SRN, FAM, DIS) or an alias such as 16-25" });

export function parseRailcardCsv(raw: string): readonly RailcardCode[] | null {
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0 || parts.length > 9) return null;
  const codes: RailcardCode[] = [];
  for (const part of parts) {
    const normalized = normalizeRailcardCode(part);
    if (normalized === null) return null;
    codes.push(normalized);
  }
  return codes;
}
const Railcards = Schema.String.check(
  Schema.makeFilter((value: string) => parseRailcardCsv(value) !== null, {
    expected: "1 to 9 comma-separated UK railcard codes (YNG, TSU, 2TR, NEW, SRN, FAM, 16-25, ...)",
  }),
).annotate({ description: "1 to 9 Railcard codes, with commas between them" });

export const StationsQuery = Schema.Struct({
  q: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(60)).annotate({ description: "A name, part of one, or a CRS code" })),
  limit: Schema.optionalKey(StationLimit),
});

/** One station, or a city and so any of its stations. */
export const StationOrGroup = Schema.Union([CrsCode, StationGroupId]);
const trip = { from: StationOrGroup, to: StationOrGroup, date: TravelDate };
const party = {
  time: Schema.optionalKey(ClockTime),
  ticketType: Schema.optionalKey(TicketSearch),
  adults: Schema.optionalKey(Adults),
  children: Schema.optionalKey(Children),
  railcard: Schema.optionalKey(Railcard),
  railcards: Schema.optionalKey(Railcards),
};
export const FaresQuery = Schema.Struct({ ...trip, ...party, departAt: Schema.optionalKey(ClockTime) });
export const JourneysQuery = Schema.Struct({
  ...trip,
  ...party,
  departAfter: Schema.optionalKey(ClockTime),
  returnDate: Schema.optionalKey(TravelDate),
  returnTime: Schema.optionalKey(ClockTime),
  limit: Schema.optionalKey(JourneyLimit),
});

// ── replies ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const Pence = Schema.Int.annotate({ description: "Whole pence" });
const Display = Schema.String.annotate({ description: "The same amount to show, such as £11.20" });
const maybe = <S extends Schema.Top>(schema: S) => Schema.NullOr(schema);
const strings = Schema.Array(Schema.String);

const DataSource = Schema.Literals([
  "rdm-live-snapshot",
  "exact-corridor-timetable",
  "published-timetable-modelled-fares",
  "national-network-model",
]).annotate({ identifier: "DataSource", description: "Where the answer came from. Show it: modelled fares are not published ones" });

const Place = Schema.Struct({
  crs: Schema.String.annotate({ description: "A station code, or the group id when a search was for a city" }),
  name: Schema.String,
}).annotate({ identifier: "Place" });
/** The nationwide directory says more of a station than a live snapshot does. */
const FoundStation = Schema.Struct({
  kind: Schema.optionalKey(
    Schema.Literal("group").annotate({ description: "Present on a city. Its `crs` is a group id, which fares and journey searches take as `from` or `to`" }),
  ),
  memberCrs: Schema.optionalKey(strings.annotate({ description: "On a city: the codes of its stations, the principal one first" })),
  description: Schema.optionalKey(Schema.String.annotate({ description: "On a city: the names of its stations" })),
  nameCy: Schema.optionalKey(Schema.String.annotate({ description: "On a city: its name in Welsh" })),
  crs: Schema.String,
  name: Schema.String,
  aliases: strings,
  changeMinutes: Schema.Int,
  tiploc: Schema.optionalKey(Schema.String),
  lat: Schema.optionalKey(Schema.Finite),
  lon: Schema.optionalKey(Schema.Finite),
  region: Schema.optionalKey(Schema.String),
  regionName: Schema.optionalKey(Schema.String),
  tocCodes: Schema.optionalKey(strings),
  isHub: Schema.optionalKey(Schema.Boolean),
  londonGroup: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "Station" });

export const StationsReply = Schema.Struct({
  dataSource: DataSource,
  totalStations: Schema.optionalKey(Schema.Int),
  stations: Schema.Array(FoundStation),
});

const Reason = Schema.String.annotate({ description: "Why, as a code" });
const railcardOutcome = {
  code: RailcardCodeSchema,
  eligible: Schema.Boolean,
  reason: Reason,
  minimumFarePence: maybe(Pence),
  minimumFareApplied: Schema.Boolean,
  julyAugustExempt: Schema.Boolean,
};
const RailcardOutcome = Schema.Struct(railcardOutcome).annotate({ identifier: "RailcardOutcome" });
const RailcardDiscount = Schema.Struct({ ...railcardOutcome, discountPence: Pence }).annotate({ identifier: "RailcardDiscount" });

const Ticket = Schema.Struct({
  code: Schema.String,
  description: Schema.String,
  travelClass: Schema.Literals(["first", "standard", "undefined"]),
  kind: Schema.Literals(["single", "return", "season"]),
}).annotate({ identifier: "Ticket" });
const Route = Schema.Struct({ code: Schema.String, description: Schema.String }).annotate({ identifier: "Route" });

const Fare = Schema.Struct({
  from: Schema.optionalKey(Place.annotate({ description: "When the search was for a city: the station this fare is from" })),
  to: Schema.optionalKey(Place.annotate({ description: "When the search was for a city: the station this fare is to" })),
  amountPence: Pence,
  display: Display,
  originalPence: Schema.optionalKey(Pence),
  discountPence: Schema.optionalKey(Pence),
  railcard: Schema.optionalKey(RailcardOutcome),
  ticket: Ticket,
  route: Route,
  toc: Schema.String,
  restriction: maybe(
    Schema.Struct({ code: Schema.String, description: Schema.String, outward: Schema.String, return: Schema.String }),
  ),
  crossLondon: Schema.optionalKey(Schema.Boolean),
  nonDerivable: Schema.optionalKey(Schema.Boolean),
}).annotate({ identifier: "Fare" });

export const FaresReply = Schema.Struct({
  dataSource: DataSource,
  from: Place,
  to: Place,
  date: Schema.String,
  railcard: Schema.optionalKey(RailcardCodeSchema),
  fares: Schema.Array(Fare),
});

const Moment = Schema.Struct({
  time: Schema.String,
  dayOffset: Schema.Int.annotate({ description: "1 when the time is on the morning after" }),
}).annotate({ identifier: "Moment" });

const Leg = Schema.Struct({
  trainUid: Schema.String,
  toc: maybe(Schema.String),
  mode: Schema.optionalKey(Schema.String.annotate({ description: "How, when it is not by train: WALK, TUBE and so on" })),
  association: Schema.optionalKey(Schema.Struct({ category: Schema.Literals(["join", "divide"]), atCrs: Schema.String })),
  from: Place,
  to: Place,
  departure: Moment,
  arrival: Moment,
  calls: Schema.Array(
    Schema.Struct({
      crs: Schema.String,
      name: Schema.String,
      arrival: maybe(Moment),
      departure: maybe(Moment),
      platform: maybe(Schema.String),
    }),
  ),
}).annotate({ identifier: "Leg" });

const SplitTicket = Schema.Struct({
  throughPence: maybe(Pence),
  throughDisplay: maybe(Schema.String),
  splitPence: maybe(Pence),
  splitDisplay: maybe(Schema.String),
  savingsPence: Pence,
  savingsDisplay: Display,
  bookingFeePence: Pence,
  bookingFeeDisplay: Display,
  isSplit: Schema.Boolean,
  splitStations: strings,
  railcard: maybe(RailcardCodeSchema),
  routeing: Schema.Struct({
    permitted: Schema.Boolean,
    reason: Reason,
    matchedMaps: maybe(strings),
    crossLondonTransfer: Schema.Boolean,
    malteseCrossRequired: Schema.Boolean,
  }),
  legs: Schema.Array(
    Schema.Struct({
      from: Place,
      to: Place,
      amountPence: Pence,
      originalPence: Pence,
      display: Display,
      ticket: Ticket,
      route: Route,
      toc: Schema.String,
      restriction: Schema.Struct({
        code: maybe(Schema.String),
        valid: Schema.Boolean,
        reason: Reason,
        description: maybe(Schema.String),
      }),
      railcard: maybe(RailcardDiscount),
    }),
  ),
}).annotate({ identifier: "SplitTicket" });

const FareTier = Schema.Struct({
  ticketCode: Schema.String,
  description: Schema.String,
  travelClass: Schema.Literals(["standard", "first"]),
  kind: Schema.Literals(["single", "return"]),
  amountPence: Pence,
  originalPence: Pence,
  display: Display,
  restrictionCode: maybe(Schema.String),
  validForDeparture: Schema.Boolean,
  railcard: maybe(RailcardDiscount),
}).annotate({ identifier: "FareTier" });
const Tiers = Schema.Struct({ advance: FareTier, offPeak: FareTier, anytime: FareTier });

const railcardEffect = {
  undiscountedPartyTotalPence: Pence,
  railcardApplied: Schema.Boolean,
  railcardExclusion: maybe(Reason),
};
const GroupPricing = Schema.Struct({
  ...railcardEffect,
  adults: Schema.Int,
  children: Schema.Int,
  adultUnitPence: Pence,
  fullAdultUnitPence: Pence,
  childUnitPence: Pence,
  coveredAdults: Schema.Int,
  childRailcardApplied: Schema.Boolean,
  totalPence: Pence,
  totalDisplay: Display,
  throughTotalPence: Pence,
  throughTotalDisplay: Display,
  savingsTotalPence: Pence,
  savingsTotalDisplay: Display,
}).annotate({ identifier: "GroupPricing" });

const TicketOption = Schema.Struct({
  ...railcardEffect,
  id: Schema.String,
  ticketCode: Schema.String,
  description: Schema.String,
  band: Schema.Literals(["advance", "offPeak", "anytime"]),
  travelClass: Schema.Literals(["standard", "first"]),
  kind: Schema.Literals(["single", "return"]),
  restrictionCode: maybe(Schema.String),
  validForDeparture: Schema.Boolean,
  amountPence: Pence,
  originalPence: Pence,
  childUnitPence: Pence,
  coveredAdults: Schema.Int,
  childRailcardApplied: Schema.Boolean,
  routeDescription: Schema.String,
  partyTotalPence: Pence,
  partyTotalDisplay: Display,
}).annotate({ identifier: "TicketOption" });

const Journey = Schema.Struct({
  departure: Moment,
  arrival: Moment,
  durationMinutes: Schema.Int,
  changes: Schema.Int,
  legs: Schema.Array(Leg),
  splitTicket: SplitTicket,
  fareMatrix: Schema.optionalKey(Schema.Struct({ standard: Tiers, first: Tiers })),
  groupPricing: Schema.optionalKey(GroupPricing),
  ticketOptions: Schema.Array(TicketOption),
}).annotate({ identifier: "Journey" });

const ServiceAdvisory = Schema.Struct({
  code: Schema.Literals(["diverted", "alternative_station", "no_later_trains"]).annotate({
    description:
      "diverted: the station asked for has direct trains on most dates with this day of the week, has none on this one, and these trains use another station. alternative_station: these trains use another station, and that is not out of the ordinary. no_later_trains: nothing runs after the time asked for",
  }),
  direction: Schema.Literals(["outward", "return"]),
  end: Schema.Literals(["origin", "destination"]).annotate({ description: "Which end of the journey it is about" }),
  asked: Place,
  used: Schema.Array(Place).annotate({ description: "The stations the trains use. A journey includes the way between them and the one asked for" }),
  lastDeparture: Schema.optionalKey(Moment.annotate({ description: "With no_later_trains: when the day's last journey sets out" })),
}).annotate({ identifier: "ServiceAdvisory" });

export const JourneysReply = Schema.Struct({
  dataSource: DataSource,
  returnDataSource: Schema.optionalKey(DataSource),
  from: Place,
  to: Place,
  date: Schema.String,
  ticketType: TicketSearch,
  passengers: Schema.Struct({ adults: Schema.Int, children: Schema.Int, railcards: Schema.Array(RailcardCodeSchema) }),
  timetable: Schema.Struct({ validFrom: maybe(Schema.String), validTo: maybe(Schema.String) }),
  journeys: Schema.Array(Journey),
  returnJourneys: Schema.optionalKey(Schema.Array(Journey)),
  advisories: Schema.optionalKey(
    Schema.Array(ServiceAdvisory).annotate({ description: "What to tell a passenger about the stations or times found. Absent when there is nothing to say" }),
  ),
  fares: Schema.Array(Fare),
});
