/**
 * Cite-or-abstain evaluator. An answer carries at least one citation; anything the corpus or the
 * supplied facts cannot settle abstains with a `HumanEscalationPacket`.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { fn as heraFn } from "@sibylline-labs/hera/core";
import { calculateDelayRepay } from "../delay-repay.ts";
import { toIsoDate } from "../feeds/fixed-width.ts";
import { pence, type Pence } from "../money.ts";
import { evaluateRailcardDiscount, normalizeRailcardCode } from "../railcards.ts";
import { evaluateRestriction, type RestrictionTable } from "../restrictions.ts";
import {
  buildEscalationPacket,
  type AbstentionReason,
  type EscalationContext,
  type HumanEscalationPacket,
} from "./escalation.ts";
import {
  NRCOT_CLAUSES as C,
  OPERATOR_DELAY_REPAY,
  RAILCARD_MINIMUM_FARE_TERMS,
  localiseCitation,
  type Citation,
  type PolicyLocale,
} from "./nrcot.ts";
import { stationDisplayName } from "../stations/welsh.ts";

const Crs = Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/));
const Count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const Minutes = Schema.NullOr(Count);
const TicketType = Schema.Literals(["advance", "off_peak", "anytime", "season"]);

const PolicyQuerySchema = Schema.Union([
  Schema.Struct({
    topic: Schema.Literal("restriction"),
    /** `null` when the fare carries no code; absent when the code is not known. */
    restrictionCode: Schema.optionalKey(Schema.NullOr(Schema.String)),
    date: Schema.String,
    direction: Schema.optionalKey(Schema.Literals(["outward", "return"])),
    calls: Schema.NonEmptyArray(Schema.Struct({ crs: Crs, arrival: Minutes, departure: Minutes })),
  }),
  Schema.Struct({
    topic: Schema.Literal("split_ticket"),
    splitStations: Schema.NonEmptyArray(Crs),
    callingPoints: Schema.Array(
      Schema.Struct({
        crs: Crs,
        stops: Schema.Boolean,
        canBoard: Schema.optionalKey(Schema.Boolean),
        canAlight: Schema.optionalKey(Schema.Boolean),
      }),
    ),
    combinationExcluded: Schema.optionalKey(Schema.Boolean),
    /** A Season, Zonal or other area ticket is one side of every split. */
    areaTicket: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    topic: Schema.Literal("delay_compensation"),
    /** `null` when the arrival delay is not known, for example a cancelled train. */
    delayMinutes: Minutes,
    scheme: Schema.optionalKey(Schema.Literals(["dr15", "dr30"])),
    singleLegPence: Count,
    isReturnTicket: Schema.Boolean,
  }),
  Schema.Struct({
    topic: Schema.Literal("disruption"),
    /** Answered the same for every ticket. */
    disruption: Schema.Literals(["missed_connection", "stranded", "expired_by_delay"]),
    ticketType: Schema.optionalKey(TicketType),
    expectedDelayMinutes: Schema.optionalKey(Count),
  }),
  Schema.Struct({
    topic: Schema.Literal("disruption"),
    disruption: Schema.Literals(["cancelled", "delayed"]),
    ticketType: TicketType,
    expectedDelayMinutes: Schema.optionalKey(Count),
  }),
  Schema.Struct({
    topic: Schema.Literal("refund"),
    reason: Schema.Literals(["disrupted", "abandoned", "voluntary"]),
    ticketType: TicketType,
  }),
  Schema.Struct({ topic: Schema.Literal("wrong_time"), ticketType: Schema.Literals(["advance", "off_peak"]) }),
  Schema.Struct({
    topic: Schema.Literal("railcard_fare"),
    railcard: Schema.String,
    farePence: Count,
    date: Schema.String,
    departureMinutes: Count,
    ticketCode: Schema.optionalKey(Schema.String),
    inNetworkArea: Schema.optionalKey(Schema.Boolean),
    whollyInLondonSouthEast: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ topic: Schema.Literal("railcard_not_carried") }),
  Schema.Struct({ topic: Schema.Literal("no_ticket") }),
  Schema.Struct({ topic: Schema.Literal("passenger_assist") }),
  Schema.Struct({ topic: Schema.Literal("operator_easement") }),
]);
export type PolicyQuery = typeof PolicyQuerySchema.Type;

/** Feed sources that describe the railway as it is now. Anything else is flagged. */
const LIVE_SOURCES: ReadonlySet<string> = new Set(["live", "rdm-live-snapshot"]);

export interface PolicyContext extends EscalationContext {
  /** Provenance of every feed the facts in the query came from. */
  readonly feedSources: readonly string[];
  /** `indeterminate`: paid or possibly paid, but no barcode was issued. */
  readonly orderStatus?: "confirmed" | "indeterminate";
  readonly restrictionTable?: RestrictionTable;
  /** Output language for answers, citation summaries and provenance warnings. */
  readonly locale?: PolicyLocale;
}

export type PolicyOutcome = "permitted" | "not_permitted" | "information";

export type PolicyResult =
  | {
      readonly abstained: false;
      readonly outcome: PolicyOutcome;
      readonly answer: string;
      readonly citations: readonly [Citation, ...Citation[]];
      readonly warnings: readonly string[];
      /** The compensation or fare the answer names, when it names one. */
      readonly amountPence?: Pence;
    }
  | {
      readonly abstained: true;
      readonly reason: AbstentionReason;
      readonly citations: readonly Citation[];
      readonly warnings: readonly string[];
      readonly escalation: HumanEscalationPacket;
    };

type Finding =
  | {
      readonly outcome: PolicyOutcome;
      readonly answer: string;
      readonly citations: readonly [Citation, ...Citation[]];
      readonly amountPence?: Pence;
    }
  | { readonly abstain: AbstentionReason; readonly citations?: readonly Citation[] };

/** Questions whose answer depends on holding a ticket, so an unsettled order cannot be answered. */
const NEEDS_NO_TICKET: ReadonlySet<PolicyQuery["topic"]> = new Set(["no_ticket", "passenger_assist"]);

/** Topics whose concrete answer relies on timetable, board, restriction or fare feed data. */
const JOURNEY_DATA_TOPICS: ReadonlySet<PolicyQuery["topic"]> = new Set([
  "restriction",
  "split_ticket",
  "delay_compensation",
  "railcard_fare",
]);

const pick = (locale: PolicyLocale, en: string, cy: string): string => (locale === "cy-GB" ? cy : en);

function warningsFor(context: PolicyContext, usesJourneyData: boolean, locale: PolicyLocale): readonly string[] {
  const warnings: string[] = [];
  const stale = [...new Set(context.feedSources.filter((s) => !LIVE_SOURCES.has(s)))];
  if (context.feedSources.length === 0) {
    if (usesJourneyData) {
      warnings.push(
        pick(
          locale,
          "The source of the journey data is unknown. Check live boards before you travel.",
          "Nid yw ffynhonnell data\u2019r daith yn hysbys. Gwiriwch y byrddau byw cyn teithio.",
        ),
      );
    }
  } else if (stale.length > 0) {
    const list = stale.join(", ").slice(0, 100);
    warnings.push(
      pick(
        locale,
        `Not a live feed (${list}). Check live boards before you travel.`,
        `Nid ffrwd fyw mohoni (${list}). Gwiriwch y byrddau byw cyn teithio.`,
      ),
    );
  }
  if (context.orderStatus === "indeterminate") {
    warnings.push(
      pick(
        locale,
        "Your order is unconfirmed: payment may have been taken but no barcode was issued. Do not travel on it or buy again until it is checked.",
        "Nid yw eich archeb wedi\u2019i chadarnhau: efallai y cymerwyd taliad ond ni chyhoeddwyd cod bar. Peidiwch \u00e2 theithio arni na phrynu eto nes iddi gael ei gwirio.",
      ),
    );
  }
  return warnings;
}

function splitTicket(q: Extract<PolicyQuery, { topic: "split_ticket" }>, locale: PolicyLocale): Finding {
  if (q.combinationExcluded) {
    return {
      outcome: "not_permitted",
      answer: pick(
        locale,
        "One of these tickets may not be combined with another.",
        "Ni chaniateir cyfuno un o\u2019r tocynnau hyn ag un arall.",
      ),
      citations: [C["14.1"]],
    };
  }
  if (q.areaTicket) {
    return {
      outcome: "permitted",
      answer: pick(
        locale,
        "With an area ticket on one side, the train need not call where the two tickets meet.",
        "Gyda thocyn ardal ar un ochr, nid oes rhaid i\u2019r tr\u00ean alw lle mae\u2019r ddau docyn yn cwrdd.",
      ),
      citations: [C["14.3"]],
    };
  }
  for (const crs of q.splitStations) {
    const calls = q.callingPoints.filter((c) => c.crs === crs);
    if (calls.length === 0) return { abstain: "unknown_calling_point", citations: [C["14.2"]] };
    if (calls.some((c) => c.stops && c.canBoard !== false && c.canAlight !== false)) continue;
    const restricted = calls.some((c) => c.stops);
    const station = locale === "cy-GB" ? stationDisplayName(crs, locale) : crs;
    return {
      outcome: "not_permitted",
      answer: restricted
        ? pick(
            locale,
            `The call at ${crs} is pick-up or set-down only, so one of the tickets is not valid.`,
            `Mae\u2019r stop yn ${station} ar gyfer codi neu ollwng teithwyr yn unig, felly nid yw un o\u2019r tocynnau\u2019n ddilys.`,
          )
        : pick(
            locale,
            `The train does not call at ${crs}, so you cannot split there.`,
            `Nid yw\u2019r tr\u00ean yn galw yn ${station}, felly ni allwch hollti yno.`,
          ),
      citations: restricted ? [C["14.4"]] : [C["14.2"]],
    };
  }
  return {
    outcome: "permitted",
    answer: pick(
      locale,
      "The train calls at every station where you change tickets. Each ticket's own route and time terms still apply.",
      "Mae\u2019r tr\u00ean yn galw ym mhob gorsaf lle rydych yn newid tocynnau. Mae telerau llwybr ac amser pob tocyn yn dal yn berthnasol.",
    ),
    citations: [C["14.2"], C["14.4"]],
  };
}

function delayCompensation(q: Extract<PolicyQuery, { topic: "delay_compensation" }>, locale: PolicyLocale): Finding {
  if (q.delayMinutes === null) return { abstain: "delay_unmeasured", citations: [C["32.1"], C["30.1"]] };
  if (!q.scheme) {
    if (q.delayMinutes < 60) return { abstain: "unknown_operator_scheme", citations: [C["32.1"]] };
    const minimum = pence(Math.floor((q.singleLegPence + 1) / 2));
    return {
      outcome: "information",
      answer: pick(
        locale,
        "You are due at least 50% of the price of the delayed journey; your operator's scheme may pay more.",
        "Mae o leiaf 50% o bris y daith hwyr yn ddyledus i chi; gall cynllun eich gweithredwr dalu mwy.",
      ),
      citations: [C["32.1"], C["33.3"], C["33.1"]],
      amountPence: minimum,
    };
  }
  const result = calculateDelayRepay({
    delayMinutes: q.delayMinutes,
    singleLegPence: pence(q.singleLegPence),
    isReturnTicket: q.isReturnTicket,
    scheme: q.scheme,
  });
  const schemeEn = q.scheme === "dr15" ? "Delay Repay 15" : "Delay Repay 30";
  const schemeCy = q.scheme === "dr15" ? "Ad-daliad Oedi 15" : "Ad-daliad Oedi 30";
  return {
    outcome: "information",
    answer: result.eligible
      ? pick(
          locale,
          `Under a ${schemeEn} scheme this delay pays ${result.percentage}%.`,
          `O dan gynllun ${schemeCy} mae\u2019r oedi hwn yn talu ${result.percentage}%.`,
        )
      : pick(
          locale,
          "This delay is below your operator's scheme threshold.",
          "Mae\u2019r oedi hwn yn is na throthwy cynllun eich gweithredwr.",
        ),
    citations: [OPERATOR_DELAY_REPAY, C["33.1"]],
    amountPence: result.refundPence,
  };
}

function disruption(q: Extract<PolicyQuery, { topic: "disruption" }>, locale: PolicyLocale): Finding {
  if (q.disruption === "expired_by_delay") {
    return {
      outcome: "permitted",
      answer: pick(locale, "You may finish the journey you started.", "Cewch orffen y daith y dechreuoch arni."),
      citations: [C["11.2"]],
    };
  }
  if (q.disruption === "stranded") {
    return {
      outcome: "information",
      answer: pick(
        locale,
        "Ask the operator to get you there another way or put you up overnight.",
        "Gofynnwch i\u2019r gweithredwr eich cludo yno mewn ffordd arall neu ddarparu llety dros nos.",
      ),
      citations: [C["28.2"]],
    };
  }
  if (q.disruption === "missed_connection") {
    return {
      outcome: "permitted",
      answer: pick(
        locale,
        "Take the next train run by your ticket's operator.",
        "Cymerwch y tr\u00ean nesaf a redir gan weithredwr eich tocyn.",
      ),
      citations: [C["9.4"]],
    };
  }
  // Season Tickets have their own compensation terms.
  if (q.ticketType === "season") return { abstain: "ticket_terms", citations: [C["30.1"]] };
  if (q.disruption === "cancelled") {
    return {
      outcome: "permitted",
      answer: pick(
        locale,
        "You can normally use up to two trains before or after yours with the same operator, or not travel and get a full refund.",
        "Fel arfer cewch ddefnyddio hyd at ddau dr\u00ean cyn neu ar \u00f4l eich un chi gyda\u2019r un gweithredwr, neu beidio \u00e2 theithio a chael ad-daliad llawn.",
      ),
      citations: [C["28.3"], C["30.1"]],
    };
  }
  if (q.expectedDelayMinutes !== undefined && q.expectedDelayMinutes > 60) {
    return {
      outcome: "permitted",
      answer: pick(
        locale,
        "You may travel at a later date under comparable restrictions, or not travel and get a full refund.",
        "Cewch deithio ar ddyddiad diweddarach dan gyfyngiadau tebyg, neu beidio \u00e2 theithio a chael ad-daliad llawn.",
      ),
      citations: [C["28.4"], C["30.1"]],
    };
  }
  return {
    outcome: "information",
    answer: pick(
      locale,
      "If you decide not to travel because of the delay, you get a full refund.",
      "Os penderfynwch beidio \u00e2 theithio oherwydd yr oedi, cewch ad-daliad llawn.",
    ),
    citations: [C["30.1"], C["30.2"]],
  };
}

function refund(q: Extract<PolicyQuery, { topic: "refund" }>, locale: PolicyLocale): Finding {
  if (q.ticketType === "season") return { abstain: "ticket_terms" };
  if (q.reason !== "voluntary") {
    return {
      outcome: "permitted",
      answer: pick(
        locale,
        "You get a full refund with no fee. Claim within 28 days.",
        "Cewch ad-daliad llawn heb ffi. Hawliwch o fewn 28 diwrnod.",
      ),
      citations: [C["30.1"], C["30.2"]],
    };
  }
  // Advance terms usually exclude voluntary refunds, and they vary by retailer.
  if (q.ticketType === "advance") return { abstain: "ticket_terms", citations: [C["29.1"]] };
  return {
    outcome: "permitted",
    answer: pick(
      locale,
      "Apply before the ticket becomes valid; a charge of up to \u00a35 may apply.",
      "Gwnewch gais cyn i\u2019r tocyn ddod yn ddilys; gall t\u00e2l o hyd at \u00a35 fod yn berthnasol.",
    ),
    citations: [C["29.1"], C["29.2"]],
  };
}

const restriction = (
  q: Extract<PolicyQuery, { topic: "restriction" }>,
  table: RestrictionTable | undefined,
  locale: PolicyLocale,
): Effect.Effect<Finding> =>
  Effect.gen(function* () {
    const date = toIsoDate(q.date);
    if (date === null) return { abstain: "out_of_corpus" } as const;
    if (!table || q.restrictionCode === undefined) return { abstain: "unverified_restriction" } as const;
    const result = yield* evaluateRestriction({
      restrictionCode: q.restrictionCode,
      date,
      calls: q.calls,
      table,
      ...(q.direction ? { direction: q.direction } : {}),
    }).pipe(Effect.option);
    if (Option.isNone(result)) return { abstain: "unknown_restriction_code" } as const;
    const { valid, reason, code, minimumFareApplies } = result.value;
    if (reason === "unknown_restriction_code" || reason === "unverified_restriction") {
      return { abstain: reason };
    }
    const source: Citation = {
      source: "RSPS5045",
      clause: code ?? pick(locale, "no restriction code", "dim cod cyfyngiad"),
      summary: code
        ? pick(
            locale,
            `Time restriction ${code}: ${reason.replaceAll("_", " ")}.`,
            `Cyfyngiad amser ${code}: ${valid ? "dim cyfyngiad ar y tr\u00ean hwn" : "mae\u2019r tr\u00ean hwn wedi\u2019i gyfyngu"}.`,
          )
        : pick(locale, "The fare carries no restriction code.", "Nid oes cod cyfyngiad ar y pris hwn."),
    };
    if (!valid) {
      return {
        outcome: "not_permitted",
        answer: pick(
          locale,
          "This train is restricted for your ticket.",
          "Mae\u2019r tr\u00ean hwn wedi\u2019i gyfyngu ar gyfer eich tocyn.",
        ),
        citations: [source, C["9.5"]],
      } as const;
    }
    return {
      outcome: "permitted",
      answer: minimumFareApplies
        ? pick(
            locale,
            "No time restriction bars this train, but a Railcard minimum fare applies.",
            "Nid oes cyfyngiad amser yn rhwystro\u2019r tr\u00ean hwn, ond mae pris isaf Cerdyn Rheilffordd yn berthnasol.",
          )
        : pick(
            locale,
            "No time restriction bars this train.",
            "Nid oes cyfyngiad amser yn rhwystro\u2019r tr\u00ean hwn.",
          ),
      citations: [source],
    } as const;
  });

const railcardFare = (q: Extract<PolicyQuery, { topic: "railcard_fare" }>, locale: PolicyLocale): Effect.Effect<Finding> =>
  Effect.gen(function* () {
    const date = toIsoDate(q.date);
    if (date === null) return { abstain: "out_of_corpus" } as const;
    // The discount engine assumes the favourable answer for an area it was not told about.
    const card = normalizeRailcardCode(q.railcard);
    const areaUnknown =
      (card === "NEW" && q.inNetworkArea === undefined) ||
      ((card === "SRN" || card === "FAM") && q.whollyInLondonSouthEast === undefined && q.departureMinutes < 570);
    if (areaUnknown) return { abstain: "ticket_terms", citations: [RAILCARD_MINIMUM_FARE_TERMS] } as const;
    const result = yield* evaluateRailcardDiscount({
      railcard: q.railcard,
      farePence: pence(q.farePence),
      date,
      departureMinutes: q.departureMinutes,
      ...(q.ticketCode ? { ticketCode: q.ticketCode } : {}),
      ...(q.inNetworkArea === undefined ? {} : { inNetworkArea: q.inNetworkArea }),
      ...(q.whollyInLondonSouthEast === undefined ? {} : { whollyInLondonSouthEast: q.whollyInLondonSouthEast }),
    }).pipe(Effect.option);
    if (Option.isNone(result)) return { abstain: "unknown_railcard" } as const;
    const { eligible, minimumFareApplied, discountedPence, reason } = result.value;
    return {
      outcome: eligible ? "permitted" : "not_permitted",
      answer: !eligible
        ? pick(
            locale,
            `The Railcard discount does not apply (${reason.replaceAll("_", " ")}).`,
            "Nid yw gostyngiad y Cerdyn Rheilffordd yn berthnasol i\u2019r daith hon.",
          )
        : minimumFareApplied
          ? pick(locale, "The Railcard minimum fare applies.", "Mae pris isaf y Cerdyn Rheilffordd yn berthnasol.")
          : pick(locale, "The Railcard discount applies.", "Mae gostyngiad y Cerdyn Rheilffordd yn berthnasol."),
      citations: [RAILCARD_MINIMUM_FARE_TERMS, C["8.2"]],
      amountPence: discountedPence,
    } as const;
  });

const find = (q: PolicyQuery, context: PolicyContext, locale: PolicyLocale): Effect.Effect<Finding> => {
  switch (q.topic) {
    case "restriction":
      return restriction(q, context.restrictionTable, locale);
    case "railcard_fare":
      return railcardFare(q, locale);
    case "split_ticket":
      return Effect.succeed(splitTicket(q, locale));
    case "delay_compensation":
      return Effect.succeed(delayCompensation(q, locale));
    case "disruption":
      return Effect.succeed(disruption(q, locale));
    case "refund":
      return Effect.succeed(refund(q, locale));
    case "wrong_time":
      return Effect.succeed({
        outcome: q.ticketType === "advance" ? "not_permitted" : "information",
        answer:
          q.ticketType === "advance"
            ? pick(
                locale,
                "An Advance ticket on another train counts as no ticket, unless a delayed connection caused it.",
                "Mae tocyn Ymlaen Llaw ar dr\u00ean arall yn cyfrif fel dim tocyn, oni bai bod cysylltiad hwyr wedi achosi hynny.",
              )
            : pick(
                locale,
                "You pay the difference to the cheapest ticket valid on this train.",
                "Rydych yn talu\u2019r gwahaniaeth hyd at y tocyn dilys rhataf ar y tr\u00ean hwn.",
              ),
        citations: q.ticketType === "advance" ? [C["9.5"], C["9.4"]] : [C["9.5"]],
      });
    case "railcard_not_carried":
      return Effect.succeed({
        outcome: "information",
        answer: pick(
          locale,
          "You will be treated as having no valid ticket; claim the extra back if you forgot the card.",
          "Cewch eich trin fel pe baech heb docyn dilys; hawliwch y gost ychwanegol yn \u00f4l os gwnaethoch anghofio\u2019r cerdyn.",
        ),
        citations: [C["8.4"], C["8.5"]],
      });
    case "no_ticket":
      return Effect.succeed({
        outcome: "information",
        answer: pick(
          locale,
          "Buy before boarding unless one of the listed exceptions applied at your station.",
          "Prynwch cyn mynd ar y tr\u00ean oni bai bod un o\u2019r eithriadau a restrir yn berthnasol yn eich gorsaf.",
        ),
        citations: [C["6.1"], C["9.2"], C["10.1"]],
      });
    case "passenger_assist":
      return Effect.succeed({
        outcome: "information",
        answer: pick(
          locale,
          "Ask for assistance; booking ahead helps, but you can travel without booking.",
          "Gofynnwch am gymorth; mae trefnu ymlaen llaw yn helpu, ond gallwch deithio heb drefnu.",
        ),
        citations: [C["21.1"], C["21.2"]],
      });
    case "operator_easement":
      return Effect.succeed({ abstain: "ambiguous_toc_easement", citations: [C["13.1"]] });
  }
};

/** `query` is untrusted (a model or a browser wrote it): anything it does not decode to abstains. */
export const evaluatePolicy = heraFn("RailCore.evaluatePolicy")(function* (
  query: unknown,
  context: PolicyContext,
) {
  const locale: PolicyLocale = context.locale ?? "en-GB";
  const decoded = Schema.decodeUnknownOption(PolicyQuerySchema)(query);
  let finding: Finding;
  if (Option.isNone(decoded)) {
    finding = { abstain: "out_of_corpus" };
  } else if (context.orderStatus === "indeterminate" && !NEEDS_NO_TICKET.has(decoded.value.topic)) {
    finding = { abstain: "indeterminate_order" };
  } else {
    finding = yield* find(decoded.value, context, locale);
  }

  const usesJourneyData =
    !("abstain" in finding) && Option.isSome(decoded) && JOURNEY_DATA_TOPICS.has(decoded.value.topic);
  const warnings = warningsFor(context, usesJourneyData, locale);

  if ("abstain" in finding) {
    const citations = (finding.citations ?? []).map((citation) => localiseCitation(citation, locale));
    return {
      abstained: true,
      reason: finding.abstain,
      citations,
      warnings,
      escalation: buildEscalationPacket({ ...context, abstentionReason: finding.abstain, citations, warnings }),
    } satisfies PolicyResult as PolicyResult;
  }
  const [first, ...rest] = finding.citations;
  const citations: readonly [Citation, ...Citation[]] = [
    localiseCitation(first, locale),
    ...rest.map((citation) => localiseCitation(citation, locale)),
  ];
  return { abstained: false, ...finding, citations, warnings } satisfies PolicyResult as PolicyResult;
});
