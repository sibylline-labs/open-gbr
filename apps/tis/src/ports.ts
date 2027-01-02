import { Context, Effect, Layer, Schema } from "effect";
import { HeraError } from "@sibylline-labs/hera/core";
import { defineClient } from "@sibylline-labs/hera/v1/descriptors";
import type {
  AssistAnswer,
  AssistBookingInput,
  HotlistReason,
  LennonBatchSubmitInput,
  LennonSettledBatch,
  RailTwinSuite,
  Rars2Hold,
  Rars2ReserveInput,
  Rars2ReserveOutcome,
  RcsCheckInput,
  RcsCheckOutcome,
  RspSignInput,
  RspSignedBarcode,
  RspSigningTwin,
  TodIssueInput,
  TodRecord,
} from "../../../packages/rail-twins/src/index.ts";

// ---------------------------------------------------------------------------
// Pragma 2.0 External Rail Client Descriptors (reconciled 1:1 with apps/tis/pragma.ts)
// ---------------------------------------------------------------------------

export const rars2Client = defineClient({
  to: "srn:res:rdg/service/rars2",
  via: "https",
  in: ["srn:obj:tis/settlement#reserved"],
});

export const rcsClient = defineClient({
  to: "srn:res:rdg/service/rcs",
  via: "https",
  in: ["srn:obj:tis/ticket#quoted", "srn:obj:tis/mandate#verified"],
});

export const todClient = defineClient({
  to: "srn:res:rdg/service/tod",
  via: "https",
  in: ["srn:obj:tis/ticket#issued"],
});

export const rspSigningClient = defineClient({
  to: "srn:res:rsp/service/signing",
  via: "https",
  in: ["srn:obj:tis/ticket#issued"],
});

export const passengerAssistClient = defineClient({
  to: "srn:res:rdg/service/passenger-assist",
  via: "https",
  in: ["srn:obj:tis/ticket#issued"],
});

export const lennonExportClient = defineClient({
  to: "srn:res:rsp/service/lennon",
  via: "https",
  in: ["srn:obj:tis/settlement#reserved", "srn:obj:tis/ticket#issued"],
});

// ---------------------------------------------------------------------------
// RFC 7807 Typed Port & Ledger Errors
// ---------------------------------------------------------------------------

export class Rars2PortError extends HeraError.define("Rars2PortError", {
  code: "rars2_unavailable",
  status: 503,
  publicMessage: "RARS2 seat reservation call failed",
  fields: {
    reasonCode: Schema.String,
    retryable: Schema.Boolean,
  },
}) {}

export class RcsPortError extends HeraError.define("RcsPortError", {
  code: "rcs_unavailable",
  status: 503,
  publicMessage: "RCS fulfilment permission check failed",
  fields: {
    reasonCode: Schema.String,
    retryable: Schema.Boolean,
  },
}) {}

export class TodPortError extends HeraError.define("TodPortError", {
  code: "tod_unavailable",
  status: 503,
  publicMessage: "ToD CTR station collection call failed",
  fields: {
    reasonCode: Schema.String,
    retryable: Schema.Boolean,
  },
}) {}

export class RspSigningPortError extends HeraError.define("RspSigningPortError", {
  code: "rsp_signing_unavailable",
  status: 503,
  publicMessage: "RSP Type 06 eTicket signing call failed",
  fields: {
    reasonCode: Schema.String,
    retryable: Schema.Boolean,
  },
}) {}

export class TicketVoidError extends HeraError.define("TicketVoidError", {
  code: "conflict",
  status: 409,
  publicMessage: "This ticket was refunded or changed, and is no longer valid",
  fields: {},
}) {}

export class LennonExportPortError extends HeraError.define("LennonExportPortError", {
  code: "lennon_unavailable",
  status: 503,
  publicMessage: "LENNON nightly settlement export failed",
  fields: {
    reasonCode: Schema.String,
    retryable: Schema.Boolean,
  },
}) {}

export class PassengerAssistPortError extends HeraError.define("PassengerAssistPortError", {
  code: "passenger_assist_unavailable",
  status: 503,
  publicMessage: "The Passenger Assist desk could not be reached",
  fields: {
    reasonCode: Schema.String,
    retryable: Schema.Boolean,
  },
}) {}

export class TisValidationError extends HeraError.define("TisValidationError", {
  code: "invalid_request",
  status: 400,
  publicMessage: "TIS request failed contract validation",
  fields: {
    reason: Schema.String,
  },
}) {}

export class TisMandateError extends HeraError.define("TisMandateError", {
  code: "forbidden",
  status: 403,
  publicMessage: "Verified spend mandate does not authorize this ticketing operation",
  fields: {
    reason: Schema.String,
  },
}) {}

export class TisLedgerError extends HeraError.define("TisLedgerError", {
  code: "conflict",
  status: 409,
  publicMessage: "TIS ledger invariant or state precondition failed",
  fields: {
    reason: Schema.String,
  },
}) {}

// ---------------------------------------------------------------------------
// Effect v4 LTS Typed Port Services (`Context.Service`)
// ---------------------------------------------------------------------------

export interface Rars2PortShape {
  readonly reserveSeat: (input: Rars2ReserveInput) => Effect.Effect<Rars2ReserveOutcome, Rars2PortError>;
  readonly releaseSeat: (
    holdId: string,
  ) => Effect.Effect<{ readonly holdId: string; readonly released: boolean; readonly remaining: number }, Rars2PortError>;
  readonly getHold: (holdId: string) => Effect.Effect<Rars2Hold | null, Rars2PortError>;
}

export class Rars2Port extends Context.Service<Rars2Port, Rars2PortShape>()("open-gbr/tis/Rars2Port") {}

export interface RcsPortShape {
  readonly checkFulfilmentEligibility: (input: RcsCheckInput) => Effect.Effect<RcsCheckOutcome, RcsPortError>;
}

export class RcsPort extends Context.Service<RcsPort, RcsPortShape>()("open-gbr/tis/RcsPort") {}

export interface TodPortShape {
  readonly issueCollectionRef: (
    input: TodIssueInput,
  ) => Effect.Effect<TodRecord & { readonly duplicate: boolean }, TodPortError>;
  readonly cancelCollectionRef: (reconcileKey: string) => Effect.Effect<TodRecord, TodPortError>;
  readonly lookupCollectionRef: (reconcileKey: string) => Effect.Effect<TodRecord | null, TodPortError>;
}

export class TodPort extends Context.Service<TodPort, TodPortShape>()("open-gbr/tis/TodPort") {}

export interface RspSigningPortShape {
  readonly signType06Barcode: (input: RspSignInput) => Effect.Effect<RspSignedBarcode, RspSigningPortError>;
  /** Stops a UTN ever scanning again. Safe to repeat. */
  readonly hotlistBarcode: (utn: string, reason: HotlistReason) => Effect.Effect<void, RspSigningPortError>;
  readonly isHotlisted: (utn: string) => Effect.Effect<boolean, RspSigningPortError>;
}

export class RspSigningPort extends Context.Service<RspSigningPort, RspSigningPortShape>()(
  "open-gbr/tis/RspSigningPort",
) {}

export interface LennonExportPortShape {
  readonly submitSettlementBatch: (
    input: LennonBatchSubmitInput,
  ) => Effect.Effect<LennonSettledBatch & { readonly duplicate: boolean }, LennonExportPortError>;
  readonly findBatchByReconcileKey: (
    reconcileKey: string,
  ) => Effect.Effect<LennonSettledBatch | null, LennonExportPortError>;
}

export class LennonExportPort extends Context.Service<LennonExportPort, LennonExportPortShape>()(
  "open-gbr/tis/LennonExportPort",
) {}

export interface PassengerAssistPortShape {
  /** Asks every train company on the leg for help. Safe to repeat: the newest revision stands, and a cancel is final. */
  readonly book: (input: AssistBookingInput) => Effect.Effect<AssistAnswer, PassengerAssistPortError>;
  readonly lookup: (requestId: string) => Effect.Effect<AssistAnswer | null, PassengerAssistPortError>;
  readonly cancel: (requestId: string) => Effect.Effect<void, PassengerAssistPortError>;
}

export class PassengerAssistPort extends Context.Service<PassengerAssistPort, PassengerAssistPortShape>()(
  "open-gbr/tis/PassengerAssistPort",
) {}

export type TisPorts = Rars2Port | RcsPort | TodPort | RspSigningPort | LennonExportPort | PassengerAssistPort;

/** The hotlist half of `RspSigningPort`, shared by every signer. */
export const twinHotlist = (
  twin: Pick<RspSigningTwin, "hotlistBarcode" | "isHotlisted">,
): Pick<RspSigningPortShape, "hotlistBarcode" | "isHotlisted"> => ({
  hotlistBarcode: (utn, reason) =>
    Effect.suspend(() => {
      const res = twin.hotlistBarcode(utn, reason);
      return res.ok
        ? Effect.void
        : Effect.fail(new RspSigningPortError({ reasonCode: res.code, retryable: res.retryable }));
    }),
  isHotlisted: (utn) => Effect.sync(() => twin.isHotlisted(utn)),
});

const assistFailure = (res: { readonly code: string; readonly retryable: boolean }) =>
  Effect.fail(new PassengerAssistPortError({ reasonCode: res.code, retryable: res.retryable }));

/**
 * Wires all six typed Pragma external rail ports to deterministic fault-injected Rail Twins
 * from `packages/rail-twins` (pure browser-safe, zero accredited RDG credentials required).
 */
export function makeTwinBackedTisPortsLayer(
  twins: RailTwinSuite,
  options?: { readonly rspSigningLayer?: Layer.Layer<RspSigningPort> },
): Layer.Layer<TisPorts> {
  const rars2Layer = Layer.succeed(
    Rars2Port,
    Rars2Port.of({
      reserveSeat: (input) =>
        Effect.suspend(() => {
          const res = twins.rars2.reserve(input);
          return res.ok
            ? Effect.succeed(res.value)
            : Effect.fail(new Rars2PortError({ reasonCode: res.code, retryable: res.retryable }));
        }),
      releaseSeat: (holdId) =>
        Effect.suspend(() => {
          const res = twins.rars2.release(holdId);
          return res.ok
            ? Effect.succeed(res.value)
            : Effect.fail(new Rars2PortError({ reasonCode: res.code, retryable: res.retryable }));
        }),
      getHold: (holdId) => Effect.sync(() => twins.rars2.getHold(holdId)),
    }),
  );

  const rcsLayer = Layer.succeed(
    RcsPort,
    RcsPort.of({
      checkFulfilmentEligibility: (input) =>
        Effect.suspend(() => {
          const res = twins.rcs.checkFulfilment(input);
          return res.ok
            ? Effect.succeed(res.value)
            : Effect.fail(new RcsPortError({ reasonCode: res.code, retryable: res.retryable }));
        }),
    }),
  );

  const todLayer = Layer.succeed(
    TodPort,
    TodPort.of({
      issueCollectionRef: (input) =>
        Effect.suspend(() => {
          const res = twins.tod.issueCtr(input);
          return res.ok
            ? Effect.succeed(res.value)
            : Effect.fail(new TodPortError({ reasonCode: res.code, retryable: res.retryable }));
        }),
      cancelCollectionRef: (reconcileKey) =>
        Effect.suspend(() => {
          const res = twins.tod.cancelCtr(reconcileKey);
          return res.ok
            ? Effect.succeed(res.value)
            : Effect.fail(new TodPortError({ reasonCode: res.code, retryable: res.retryable }));
        }),
      lookupCollectionRef: (reconcileKey) => Effect.sync(() => twins.tod.lookupCtr(reconcileKey)),
    }),
  );

  const rspSigningLayer =
    options?.rspSigningLayer ??
    Layer.succeed(
      RspSigningPort,
      RspSigningPort.of({
        signType06Barcode: (input) =>
          Effect.suspend(() => {
            const res = twins.rspSigning.signType06(input);
            return res.ok
              ? Effect.succeed(res.value)
              : Effect.fail(new RspSigningPortError({ reasonCode: res.code, retryable: res.retryable }));
          }),
        ...twinHotlist(twins.rspSigning),
      }),
    );

  const lennonLayer = Layer.succeed(
    LennonExportPort,
    LennonExportPort.of({
      submitSettlementBatch: (input) =>
        Effect.suspend(() => {
          const res = twins.lennon.submitBatch(input);
          return res.ok
            ? Effect.succeed(res.value)
            : Effect.fail(new LennonExportPortError({ reasonCode: res.code, retryable: res.retryable }));
        }),
      findBatchByReconcileKey: (reconcileKey) =>
        Effect.sync(() => twins.lennon.findBatchByReconcileKey(reconcileKey)),
    }),
  );

  const passengerAssistLayer = Layer.succeed(
    PassengerAssistPort,
    PassengerAssistPort.of({
      book: (input) =>
        Effect.suspend(() => {
          const res = twins.passengerAssist.book(input, Date.now());
          return res.ok ? Effect.succeed(res.value) : assistFailure(res);
        }),
      lookup: (requestId) =>
        Effect.suspend(() => {
          const res = twins.passengerAssist.lookup(requestId, Date.now());
          return res.ok ? Effect.succeed(res.value) : assistFailure(res);
        }),
      cancel: (requestId) =>
        Effect.suspend(() => {
          const res = twins.passengerAssist.cancel(requestId);
          return res.ok ? Effect.void : assistFailure(res);
        }),
    }),
  );

  return Layer.mergeAll(rars2Layer, rcsLayer, todLayer, rspSigningLayer, lennonLayer, passengerAssistLayer);
}
