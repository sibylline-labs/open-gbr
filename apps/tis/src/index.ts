import { WorkerEntrypoint } from "cloudflare:workers";
import { Effect } from "effect";
import {
  Hera,
  HeraError,
  HeraSchema,
  getTenantStub,
  type AnyHeraDefinedError,
  type HeraRpcInvokeMeta,
  type HeraRpcResult,
  type HeraSchemaError,
  type OrgId,
} from "@sibylline-labs/hera";
import { withJurisdiction } from "@sibylline-labs/hera/durable-object";
import { queueDoor } from "@sibylline-labs/hera/v1";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import service from "../pragma.ts";
import { isAttestationKeyConfigured, requireAttestation } from "./attestation.ts";
import type { Rsps3001DecodedBarcode } from "../../../packages/rail-core/src/index.ts";
import {
  OPEN_GBR_DEFAULT_ORG_ID,
  AssistAmend,
  AssistAsk,
  type AssistRequest,
  type Attested,
  type ChangeQuote,
  type ChangeQuoteRequest,
  type ChangeTicketRequest,
  type DarwinDelayEventClaimRequest,
  type DarwinDelayRepayBatchReceipt,
  type DelayRepayClaimReceipt,
  type DelayRepayClaimRequest,
  type ExportNightlyLennonRequest,
  type FulfilEticketRpcRequest,
  type FulfilledEticketBundle,
  type IssuedTicketPayload,
  type IssueTicketRequest,
  type LennonNightlyExport,
  type CollectedOrder,
  type CollectOrderRequest,
  type OrderStatus,
  type RecoveryQueue,
  type RefundQuote,
  type RefundQuoteRequest,
  type RefundTicketRequest,
  type ResolvedOrder,
  type ResolveOrderRequest,
  type TicketExchangeReceipt,
  type TicketRecord,
  type TicketRefundReceipt,
  type TisBinding,
  type TisDelayRepayBinding,
} from "./contract.ts";
import { fulfilIssuedEticket, verifyEticketBarcode } from "./eticket.ts";
import { LennonExportPort, PassengerAssistPort, Rars2Port, RcsPort, RspSigningPort, TicketVoidError, TodPort, type TisMandateError } from "./ports.ts";
import { ChangeTicket, DarwinClaim, DelayRepayClaim, ExportNightlyLennon, IssueTicket, RefundTicket, ResolveOrder } from "./requests.ts";
import {
  alertEmailRoute,
  handleReviewAlert,
  makeTisLogger,
  REVIEW_ALERT_EMAIL_RETRY_SECONDS,
  reviewAlertsDoorSpec,
  TisEventEnvelope,
} from "./review-alerts.ts";
import { TisLedger, type TisEnv } from "./tis-ledger.ts";

export * from "./attestation.ts";
export * from "./contract.ts";
export * from "./ports.ts";
export * from "./lennon.ts";
export * from "./eticket.ts";
export * from "./tis-ledger.ts";

export const issueDoor = defineDoor({
  door: "srn:door:open-gbr-tis/issue",
  accepts: ["srn:obj:tis/ticket#quoted", "srn:obj:tis/mandate#verified"],
});

export const delayRepayDoor = defineDoor({
  door: "srn:door:open-gbr-tis/delay-repay",
  accepts: [
    "srn:obj:tis/ticket#issued",
    "srn:obj:tis/mandate#verified",
    "srn:obj:darwin/event#recorded",
  ],
});

export const changeDoor = defineDoor({
  door: "srn:door:open-gbr-tis/change",
  accepts: ["srn:obj:tis/exchange#requested", "srn:obj:tis/mandate#verified"],
});

export const refundDoor = defineDoor({
  door: "srn:door:open-gbr-tis/refund",
  accepts: ["srn:obj:tis/refund#requested", "srn:obj:tis/mandate#verified"],
});

export const recoveryDoor = defineDoor({
  door: "srn:door:open-gbr-tis/recovery",
  accepts: ["srn:obj:tis/recovery#requested", "srn:obj:clients/operator#verified"],
});

/**
 * Pins every `TisLedger` Durable Object namespace lookup to US jurisdiction (`NFR-RETAIN-1` /
 * `FinancialWorker` `requireWrapper: usNamespace`). Only local workerd, marked by `HERA_LOCAL_WORKERD`
 * (never declared in `cloudflare.config.ts`), runs unpinned.
 */
export const usNamespace = <T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
  env?: object,
): DurableObjectNamespace<T> =>
  withJurisdiction(namespace, { jurisdiction: "us", env: (env ?? {}) as Readonly<Record<string, unknown>> });

/** Resolves the verified org's `TisLedger` stub through `usNamespace(...)`. */
export function getTisLedgerStub(env: TisEnv, orgId: OrgId): DurableObjectStub<TisLedger> {
  return getTenantStub(usNamespace(env.TisLedger, env), orgId, {
    useOrgPrefix: true,
  });
}

function unwrapDoRpcResult<T>(
  invoke: () => Promise<HeraRpcResult<T>>,
): Effect.Effect<T, HeraError> {
  return Effect.gen(function* () {
    const result = yield* Effect.tryPromise({
      try: invoke,
      catch: () => HeraError.serviceUnavailable("TIS ledger unavailable"),
    });
    if (!result.ok) {
      return yield* new HeraError({
        code: result.code,
        httpStatus: result.status,
        publicMessage: result.message,
        ...(result.fields === undefined ? {} : { fields: result.fields }),
        ...(result.retryAfter === undefined ? {} : { retryAfter: result.retryAfter }),
      });
    }
    return result.value;
  });
}

function isDarwinDelayEventRequest(
  request: Attested<DelayRepayClaimRequest> | Attested<DarwinDelayEventClaimRequest>,
): request is Attested<DarwinDelayEventClaimRequest> {
  return "kind" in request && request.kind === "darwin_event";
}

const ledgerOf = (env: TisEnv): Effect.Effect<DurableObjectStub<TisLedger>, HeraError> =>
  env.TisLedger
    ? Effect.sync(() => getTisLedgerStub(env, OPEN_GBR_DEFAULT_ORG_ID))
    : Effect.fail(HeraError.serviceUnavailable("TIS ledger binding is not configured"));

const settleDarwinDelayEvent = (
  env: TisEnv,
  request: Attested<DarwinDelayEventClaimRequest>,
): Effect.Effect<DarwinDelayRepayBatchReceipt, HeraError | TisMandateError> =>
  Effect.andThen(
    requireAttestation(env.TIS_ATTESTATION_KEY, "delayRepay", OPEN_GBR_DEFAULT_ORG_ID, request),
    Effect.flatMap(ledgerOf(env), (ledger) => {
      const { attestation: _attestation, ...unsigned } = request;
      return unwrapDoRpcResult(() => ledger.processDarwinDelayEventRpc(unsigned));
    }),
  );

const settlePassengerDelayRepay = (
  env: TisEnv,
  request: Attested<DelayRepayClaimRequest>,
): Effect.Effect<DelayRepayClaimReceipt, HeraError | TisMandateError> =>
  Effect.andThen(
    requireAttestation(env.TIS_ATTESTATION_KEY, "delayRepay", OPEN_GBR_DEFAULT_ORG_ID, request),
    Effect.flatMap(ledgerOf(env), (ledger) => {
      const { attestation: _attestation, ...unsigned } = request;
      return unwrapDoRpcResult(() => ledger.claimDelayRepayRpc(unsigned));
    }),
  );

const settleDelayRepay = (
  env: TisEnv,
  request: Attested<DelayRepayClaimRequest> | Attested<DarwinDelayEventClaimRequest>,
): Effect.Effect<DelayRepayClaimReceipt | DarwinDelayRepayBatchReceipt, HeraError | TisMandateError> =>
  isDarwinDelayEventRequest(request)
    ? settleDarwinDelayEvent(env, request)
    : settlePassengerDelayRepay(env, request);

/** A good signature is not enough: the ledger says whether that ticket was refunded or changed since. */
const verifyLiveTicket = (env: TisEnv, barcode233: string) =>
  Effect.gen(function* () {
    const decoded = yield* verifyEticketBarcode({ barcode233 });
    const ledger = yield* ledgerOf(env);
    if (yield* unwrapDoRpcResult(() => ledger.isTicketVoidRpc(decoded.utn))) return yield* new TicketVoidError();
    return decoded;
  });

const recordOf = (env: TisEnv, barcode233: string): Effect.Effect<TicketRecord, HeraError> =>
  Effect.gen(function* () {
    const { utn, payload, startDateIso } = yield* verifyEticketBarcode({ barcode233 }).pipe(
      Effect.mapError(() => HeraError.badRequest("That barcode is not a ticket this system signed")),
    );
    const ledger = yield* ledgerOf(env);
    const facts = yield* unwrapDoRpcResult(() => ledger.ticketFactsRpc(utn));
    return { ...facts, travelClass: payload.travelClass, travelDate: facts.travelDate ?? startDateIso };
  });

/** The ticket a signed, live barcode proves, and the ledger that holds it. */
const ticketInHand = (env: TisEnv, barcode233: string) =>
  Effect.gen(function* () {
    const { utn } = yield* verifyLiveTicket(env, barcode233);
    return { utn, ledger: yield* ledgerOf(env) };
  });

/** What a caller admitted at the `issue` door may ask for. */
const issueOperations = (env: TisEnv) => ({
  issue: (request: Attested<IssueTicketRequest>): Effect.Effect<IssuedTicketPayload, HeraError | TisMandateError> =>
    Effect.andThen(
      requireAttestation(env.TIS_ATTESTATION_KEY, "issue", OPEN_GBR_DEFAULT_ORG_ID, request),
      Effect.flatMap(ledgerOf(env), (ledger) => {
        const { attestation: _attestation, ...unsigned } = request;
        return unwrapDoRpcResult(() => ledger.issueTicketRpc(unsigned));
      }),
    ),
  delayRepay: (request: Attested<DelayRepayClaimRequest> | Attested<DarwinDelayEventClaimRequest>) =>
    settleDelayRepay(env, request),
  exportNightlyLennon: (request: ExportNightlyLennonRequest): Effect.Effect<LennonNightlyExport, HeraError> =>
    Effect.flatMap(ledgerOf(env), (ledger) => unwrapDoRpcResult(() => ledger.exportNightlyLennonRpc(request))),
  fulfilEticket: (request: FulfilEticketRpcRequest) =>
    Effect.andThen(verifyLiveTicket(env, request.barcode233), fulfilIssuedEticket(request)),
  verifyEticket: (barcode233: string) => verifyLiveTicket(env, barcode233),
  ticketRecord: (barcode233: string) => recordOf(env, barcode233),
  requestAssist: (barcode233: string, ask: unknown) =>
    Effect.gen(function* () {
      const { utn, ledger } = yield* ticketInHand(env, barcode233);
      const decoded = yield* HeraSchema.decode(AssistAsk, ask);
      return yield* unwrapDoRpcResult(() => ledger.requestAssistRpc(utn, decoded));
    }),
  readAssist: (barcode233: string) =>
    Effect.flatMap(ticketInHand(env, barcode233), ({ utn, ledger }) => unwrapDoRpcResult(() => ledger.readAssistRpc(utn))),
  amendAssist: (barcode233: string, requestId: string, ask: unknown) =>
    Effect.gen(function* () {
      const { utn, ledger } = yield* ticketInHand(env, barcode233);
      const decoded = yield* HeraSchema.decode(AssistAmend, ask);
      return yield* unwrapDoRpcResult(() => ledger.amendAssistRpc(utn, requestId, decoded));
    }),
  cancelAssist: (barcode233: string, requestId: string) =>
    Effect.flatMap(ticketInHand(env, barcode233), ({ utn, ledger }) =>
      unwrapDoRpcResult(() => ledger.cancelAssistRpc(utn, requestId)),
    ),
  quoteChange: (request: ChangeQuoteRequest): Effect.Effect<ChangeQuote, HeraError> =>
    Effect.flatMap(ledgerOf(env), (ledger) => unwrapDoRpcResult(() => ledger.quoteChangeRpc(request))),
  quoteRefund: (request: RefundQuoteRequest): Effect.Effect<RefundQuote, HeraError> =>
    Effect.flatMap(ledgerOf(env), (ledger) => unwrapDoRpcResult(() => ledger.quoteRefundRpc(request))),
  orderStatus: (reconcileKey: string): Effect.Effect<OrderStatus, HeraError> =>
    Effect.flatMap(ledgerOf(env), (ledger) => unwrapDoRpcResult(() => ledger.orderStatusRpc(reconcileKey))),
  collectOrder: (request: CollectOrderRequest): Effect.Effect<CollectedOrder, HeraError> =>
    Effect.flatMap(ledgerOf(env), (ledger) => unwrapDoRpcResult(() => ledger.collectOrderRpc(request))),
});

/** What an operator may ask of the orders that recovery could not finish. */
const recoveryOperations = (env: TisEnv) => ({
  queue: (): Effect.Effect<RecoveryQueue, HeraError> =>
    Effect.flatMap(ledgerOf(env), (ledger) => unwrapDoRpcResult(() => ledger.recoveryQueueRpc())),
  resolve: (request: Attested<ResolveOrderRequest>): Effect.Effect<ResolvedOrder, HeraError | TisMandateError> =>
    Effect.andThen(
      requireAttestation(env.TIS_ATTESTATION_KEY, "recovery", OPEN_GBR_DEFAULT_ORG_ID, request),
      Effect.flatMap(ledgerOf(env), (ledger) => unwrapDoRpcResult(() => ledger.resolveOrderRpc(request))),
    ),
});

const tisLogger = makeTisLogger();

const asRetryableQueueError = (error: HeraError): HeraError =>
  error.httpStatus >= 500
    ? new HeraError({
        code: error.code,
        httpStatus: error.httpStatus,
        publicMessage: error.publicMessage,
        fields: { ...error.fields, retryable: true },
        retryAfter: error.retryAfter ?? REVIEW_ALERT_EMAIL_RETRY_SECONDS,
      })
    : error;

const reviewAlertLedger = (env: TisEnv) => ({
  claim: (eventId: string) =>
    Effect.flatMap(ledgerOf(env), (ledger) => unwrapDoRpcResult(() => ledger.claimReviewAlertRpc(eventId))).pipe(
      Effect.mapError(asRetryableQueueError),
    ),
  markSent: (eventId: string, leaseToken: number) =>
    Effect.flatMap(ledgerOf(env), (ledger) =>
      unwrapDoRpcResult(() => ledger.markReviewAlertSentRpc(eventId, leaseToken)),
    ).pipe(Effect.mapError(asRetryableQueueError)),
  markFailed: (eventId: string, leaseToken: number) =>
    Effect.flatMap(ledgerOf(env), (ledger) =>
      unwrapDoRpcResult(() => ledger.failReviewAlertRpc(eventId, leaseToken)),
    ).pipe(Effect.mapError(asRetryableQueueError)),
});

const tis = Hera.createWorker<TisEnv>()(
  service,
  {
    issue: ({ env }) => Effect.succeed(issueOperations(env)),
    delayRepay: ({ env }, request: Attested<DarwinDelayEventClaimRequest>) =>
      settleDarwinDelayEvent(env, request),
    change: ({ env }, request: Attested<ChangeTicketRequest>): Effect.Effect<TicketExchangeReceipt, HeraError | TisMandateError> =>
      Effect.andThen(
        requireAttestation(env.TIS_ATTESTATION_KEY, "change", OPEN_GBR_DEFAULT_ORG_ID, request),
        Effect.flatMap(ledgerOf(env), (ledger) => unwrapDoRpcResult(() => ledger.changeTicketRpc(request))),
      ),
    refund: ({ env }, request: Attested<RefundTicketRequest>): Effect.Effect<TicketRefundReceipt, HeraError | TisMandateError> =>
      Effect.andThen(
        requireAttestation(env.TIS_ATTESTATION_KEY, "refund", OPEN_GBR_DEFAULT_ORG_ID, request),
        Effect.flatMap(ledgerOf(env), (ledger) => unwrapDoRpcResult(() => ledger.refundTicketRpc(request))),
      ),
    recovery: ({ env }) => Effect.succeed(recoveryOperations(env)),
  reviewAlerts: ({ env, clients }, envelope: TisEventEnvelope) =>
    handleReviewAlert({
      env: { ...env, EMAIL: clients.mail },
      envelope,
      ledger: reviewAlertLedger(env),
      log: tisLogger,
    }),
  },
  {
    // `TisLedger` makes every rail call, in step with its own writes. Each factory names the port it calls.
    clients: {
      mail: (env: TisEnv) => env.EMAIL,
      rars2: () => Rars2Port,
      rcs: () => RcsPort,
      tod: () => TodPort,
      rspSigning: () => RspSigningPort,
      lennonExport: () => LennonExportPort,
      passengerAssist: () => PassengerAssistPort,
    },
    singleTenant: { because: "Each deployment is one retailer with one ledger." },
  },
);

const reviewAlertsDoor = queueDoor<typeof reviewAlertsDoorSpec, typeof TisEventEnvelope, TisEnv>({
  door: reviewAlertsDoorSpec,
  service: service.name,
  decode: TisEventEnvelope,
  retryDelaySeconds: REVIEW_ALERT_EMAIL_RETRY_SECONDS,
  onInvalid: (invalid) =>
    tisLogger.warn("tis.review_alert_invalid", {
      messageId: invalid.id,
      reason: invalid.reason,
    }),
  handle: ({ body }, env) =>
    tis.dispatch("reviewAlerts", { env, org: null }, body).pipe(Effect.catchTag("TenantIdentityError", Effect.die)),
});

/** Callers name the tenant they mean. This deployment has one, and opens no ledger for another. */
const servesTenant = (orgId: OrgId): Effect.Effect<void, HeraError> =>
  orgId === OPEN_GBR_DEFAULT_ORG_ID
    ? Effect.void
    : Effect.fail(HeraError.forbidden("This ticket issuing system does not serve that organisation"));

const openIssue = (env: TisEnv) => tis.dispatch("issue", { env, org: null });
const openIssueFor = (orgId: OrgId, env: TisEnv) => Effect.andThen(servesTenant(orgId), openIssue(env));
const openRecoveryFor = (orgId: OrgId, env: TisEnv) =>
  Effect.andThen(servesTenant(orgId), tis.dispatch("recovery", { env, org: null }));

/** Wraps a schema-less `issue`-door RPC method at module scope so no helper lands on `TisEntrypoint.prototype`. */
const callIssue = <T>(
  name: string,
  env: TisEnv,
  orgId: OrgId,
  arg: unknown,
  meta: HeraRpcInvokeMeta | undefined,
  run: (door: ReturnType<typeof issueOperations>) => Effect.Effect<T, HeraError | AnyHeraDefinedError | HeraSchemaError>,
): Promise<HeraRpcResult<T>> =>
  Hera.rpcMethod({
    name,
    service: service.name,
    handler: () => Effect.flatMap(openIssueFor(orgId, env), run),
  })(arg, meta);

/** Service-binding RPC entrypoint invoked by `open-gbr-gateway`. */
export class TisEntrypoint extends WorkerEntrypoint<TisEnv> implements TisBinding {
  issue(
    orgId: OrgId,
    request: Attested<IssueTicketRequest>,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<IssuedTicketPayload>> {
    return Hera.rpcMethod({
      name: "issue",
      service: service.name,
      input: IssueTicket,
      handler: (input) => Effect.flatMap(openIssueFor(orgId, this.env), (door) => door.issue(input)),
    })(request, meta);
  }

  delayRepay(
    orgId: OrgId,
    request: Attested<DelayRepayClaimRequest>,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<DelayRepayClaimReceipt>>;
  delayRepay(
    orgId: OrgId,
    request: Attested<DarwinDelayEventClaimRequest>,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<DarwinDelayRepayBatchReceipt>>;
  delayRepay(
    orgId: OrgId,
    request: Attested<DelayRepayClaimRequest> | Attested<DarwinDelayEventClaimRequest>,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<DelayRepayClaimReceipt | DarwinDelayRepayBatchReceipt>> {
    return Hera.rpcMethod({
      name: "delayRepay",
      service: service.name,
      input: DelayRepayClaim,
      handler: (input) => Effect.flatMap(openIssueFor(orgId, this.env), (door) => door.delayRepay(input)),
    })(request, meta);
  }

  change(
    orgId: OrgId,
    request: Attested<ChangeTicketRequest>,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<TicketExchangeReceipt>> {
    return Hera.rpcMethod({
      name: "change",
      service: service.name,
      input: ChangeTicket,
      handler: (input) => Effect.andThen(servesTenant(orgId), tis.dispatch("change", { env: this.env, org: null }, input)),
    })(request, meta);
  }

  refund(
    orgId: OrgId,
    request: Attested<RefundTicketRequest>,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<TicketRefundReceipt>> {
    return Hera.rpcMethod({
      name: "refund",
      service: service.name,
      input: RefundTicket,
      handler: (input) => Effect.andThen(servesTenant(orgId), tis.dispatch("refund", { env: this.env, org: null }, input)),
    })(request, meta);
  }

  ticketRecord(orgId: OrgId, barcode233: string, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<TicketRecord>> {
    return callIssue("ticketRecord", this.env, orgId, barcode233, meta, (door) => door.ticketRecord(barcode233));
  }

  requestAssist(orgId: OrgId, barcode233: string, ask: AssistAsk, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<AssistRequest>> {
    return callIssue("requestAssist", this.env, orgId, null, meta, (door) => door.requestAssist(barcode233, ask));
  }

  readAssist(orgId: OrgId, barcode233: string, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<readonly AssistRequest[]>> {
    return callIssue("readAssist", this.env, orgId, null, meta, (door) => door.readAssist(barcode233));
  }

  amendAssist(
    orgId: OrgId,
    barcode233: string,
    requestId: string,
    ask: AssistAmend,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<AssistRequest>> {
    return callIssue("amendAssist", this.env, orgId, null, meta, (door) => door.amendAssist(barcode233, requestId, ask));
  }

  cancelAssist(orgId: OrgId, barcode233: string, requestId: string, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<AssistRequest>> {
    return callIssue("cancelAssist", this.env, orgId, null, meta, (door) => door.cancelAssist(barcode233, requestId));
  }

  quoteChange(
    orgId: OrgId,
    request: ChangeQuoteRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<ChangeQuote>> {
    return callIssue("quoteChange", this.env, orgId, request, meta, (door) => door.quoteChange(request));
  }

  quoteRefund(
    orgId: OrgId,
    request: RefundQuoteRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<RefundQuote>> {
    return callIssue("quoteRefund", this.env, orgId, request, meta, (door) => door.quoteRefund(request));
  }

  orderStatus(orgId: OrgId, reconcileKey: string, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<OrderStatus>> {
    return Hera.rpcMethod({
      name: "orderStatus",
      service: service.name,
      handler: () => Effect.flatMap(openIssueFor(orgId, this.env), (door) => door.orderStatus(reconcileKey)),
    })(reconcileKey, meta);
  }

  collectOrder(orgId: OrgId, request: CollectOrderRequest, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<CollectedOrder>> {
    return Hera.rpcMethod({
      name: "collectOrder",
      service: service.name,
      handler: () => Effect.flatMap(openIssueFor(orgId, this.env), (door) => door.collectOrder(request)),
    })(request, meta);
  }

  recoveryQueue(orgId: OrgId, meta?: HeraRpcInvokeMeta): Promise<HeraRpcResult<RecoveryQueue>> {
    return Hera.rpcMethod({
      name: "recoveryQueue",
      service: service.name,
      handler: () => Effect.flatMap(openRecoveryFor(orgId, this.env), (door) => door.queue()),
    })(undefined, meta);
  }

  resolveOrder(
    orgId: OrgId,
    request: Attested<ResolveOrderRequest>,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<ResolvedOrder>> {
    return Hera.rpcMethod({
      name: "resolveOrder",
      service: service.name,
      input: ResolveOrder,
      handler: (input) => Effect.flatMap(openRecoveryFor(orgId, this.env), (door) => door.resolve(input)),
    })(request, meta);
  }

  exportNightlyLennon(
    orgId: OrgId,
    request: ExportNightlyLennonRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<LennonNightlyExport>> {
    return Hera.rpcMethod({
      name: "exportNightlyLennon",
      service: service.name,
      input: ExportNightlyLennon,
      handler: (input) => Effect.flatMap(openIssueFor(orgId, this.env), (door) => door.exportNightlyLennon(input)),
    })(request, meta);
  }

  fulfilEticket(
    request: FulfilEticketRpcRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<FulfilledEticketBundle>> {
    return Hera.rpcMethod({
      name: "fulfilEticket",
      service: service.name,
      handler: () => Effect.flatMap(openIssue(this.env), (door) => door.fulfilEticket(request)),
    })(request, meta);
  }

  verifyEticket(
    barcode233: string,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<Rsps3001DecodedBarcode>> {
    return Hera.rpcMethod({
      name: "verifyEticket",
      service: service.name,
      handler: () => Effect.flatMap(openIssue(this.env), (door) => door.verifyEticket(barcode233)),
    })(barcode233, meta);
  }
}

/**
 * Least-privilege Delay Repay RPC entrypoint bound by `open-gbr-darwin-ingest`.
 * Exposes `delayRepay` exclusively for Darwin delay events so passenger claims, ticket issuance, and LENNON export stay unreachable here.
 */
export class TisDelayRepayEntrypoint
  extends WorkerEntrypoint<TisEnv>
  implements TisDelayRepayBinding
{
  delayRepay(
    orgId: OrgId,
    request: Attested<DarwinDelayEventClaimRequest>,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<DarwinDelayRepayBatchReceipt>> {
    return Hera.rpcMethod({
      name: "delayRepay",
      service: service.name,
      input: DarwinClaim,
      handler: (input) =>
        Effect.andThen(servesTenant(orgId), tis.dispatch("delayRepay", { env: this.env, org: null }, input)),
    })(request, meta);
  }
}

export default Hera.worker(
  {
    fetch(request: Request, env: TisEnv): Response {
      const url = new URL(request.url);
      if (url.pathname === "/healthz") {
        return Response.json({
          ok: true,
          service: service.name,
          mode: "test-unaccredited",
          ledgerBound: Boolean(env.TisLedger),
          outboxQueueBound: Boolean(env.EVENTS),
          attestationConfigured: isAttestationKeyConfigured(env.TIS_ATTESTATION_KEY),
          reviewAlertEmailConfigured: alertEmailRoute(env) !== null,
        });
      }
      return Response.json(
        {
          ok: true,
          service: service.name,
          mode: "test-unaccredited",
          doors: [issueDoor.door, delayRepayDoor.door, changeDoor.door, refundDoor.door, recoveryDoor.door, reviewAlertsDoorSpec.door],
        },
        { status: 200 },
      );
    },
    queue: (batch: MessageBatch, env: TisEnv, ctx: ExecutionContext) => reviewAlertsDoor(batch, env, ctx),
  },
  { service: service.name },
);

export { TisLedger };
