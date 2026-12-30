import { WorkerEntrypoint } from "cloudflare:workers";
import { Effect } from "effect";
import {
  Hera,
  HeraError,
  getTenantStub,
  type HeraRpcInvokeMeta,
  type HeraRpcResult,
  type OrgId,
} from "@sibylline-labs/hera";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import type { Rsps3001DecodedBarcode } from "../../../packages/rail-core/src/index.ts";
import type {
  DarwinDelayEventClaimRequest,
  DarwinDelayRepayBatchReceipt,
  DelayRepayClaimReceipt,
  DelayRepayClaimRequest,
  ExportNightlyLennonRequest,
  FulfilEticketRpcRequest,
  FulfilledEticketBundle,
  IssuedTicketPayload,
  IssueTicketRequest,
  LennonNightlyExport,
  TisBinding,
  TisDelayRepayBinding,
} from "./contract.ts";
import { fulfilIssuedEticket, verifyEticketBarcode } from "./eticket.ts";
import { TisLedger, type TisEnv } from "./tis-ledger.ts";

export * from "./contract.ts";
export * from "./ports.ts";
export * from "./lennon.ts";
export * from "./eticket.ts";
export * from "./tis-ledger.ts";

const SERVICE = "open-gbr-tis";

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

/** Local workerd's jurisdiction error prefix (jurisdictions are a Cloudflare production runtime feature). */
const LOCAL_WORKERD_VAR = "HERA_LOCAL_WORKERD";
const LOCAL_WORKERD_ON = "1";
const WORKERD_JURISDICTION_UNIMPLEMENTED = "Jurisdiction restrictions are not implemented";

/**
 * Pins every `TisLedger` Durable Object namespace lookup to US jurisdiction (`NFR-RETAIN-1` /
 * `FinancialWorker` `requireWrapper: usNamespace`).
 *
 * Always invokes `.jurisdiction("us")` first. Falls back to the bare namespace ONLY when
 * local `workerd` throws its unimplemented-jurisdiction error AND `env.HERA_LOCAL_WORKERD === "1"`
 * (never declared in `cloudflare.config.ts`; injected strictly by the local workerd test runtime).
 */
export function usNamespace<T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
  env?: object,
): DurableObjectNamespace<T> {
  try {
    return namespace.jurisdiction("us");
  } catch (err) {
    const unimplemented =
      err instanceof Error && err.message.includes(WORKERD_JURISDICTION_UNIMPLEMENTED);
    if (unimplemented && env !== undefined && Reflect.get(env, LOCAL_WORKERD_VAR) === LOCAL_WORKERD_ON) {
      return namespace;
    }
    throw err;
  }
}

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
      });
    }
    return result.value;
  });
}

function isDarwinDelayEventRequest(
  request: DelayRepayClaimRequest | DarwinDelayEventClaimRequest,
): request is DarwinDelayEventClaimRequest {
  return "kind" in request && request.kind === "darwin_event";
}

function invokeDelayRepay(
  env: TisEnv,
  orgId: OrgId,
  request: DelayRepayClaimRequest | DarwinDelayEventClaimRequest,
  meta?: HeraRpcInvokeMeta,
): Promise<HeraRpcResult<DelayRepayClaimReceipt | DarwinDelayRepayBatchReceipt>> {
  return Hera.rpcMethod({
    name: "delayRepay",
    service: SERVICE,
    handler: (): Effect.Effect<DelayRepayClaimReceipt | DarwinDelayRepayBatchReceipt, HeraError> => {
      if (!env.TisLedger) {
        return Effect.fail(HeraError.serviceUnavailable("TIS ledger binding is not configured"));
      }
      const stub = getTisLedgerStub(env, orgId);
      if (isDarwinDelayEventRequest(request)) {
        return unwrapDoRpcResult(() => stub.processDarwinDelayEventRpc(request));
      }
      return unwrapDoRpcResult(() => stub.claimDelayRepayRpc(request));
    },
  })(request, meta);
}

/** Service-binding RPC entrypoint invoked by `open-gbr-gateway`. */
export class TisEntrypoint extends WorkerEntrypoint<TisEnv> implements TisBinding {
  issue(
    orgId: OrgId,
    request: IssueTicketRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<IssuedTicketPayload>> {
    return Hera.rpcMethod({
      name: "issue",
      service: SERVICE,
      handler: () => {
        if (!this.env.TisLedger) {
          return Effect.fail(HeraError.serviceUnavailable("TIS ledger binding is not configured"));
        }
        const stub = getTisLedgerStub(this.env, orgId);
        return unwrapDoRpcResult(() => stub.issueTicketRpc(request));
      },
    })(request, meta);
  }

  delayRepay(
    orgId: OrgId,
    request: DelayRepayClaimRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<DelayRepayClaimReceipt>>;
  delayRepay(
    orgId: OrgId,
    request: DarwinDelayEventClaimRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<DarwinDelayRepayBatchReceipt>>;
  delayRepay(
    orgId: OrgId,
    request: DelayRepayClaimRequest | DarwinDelayEventClaimRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<DelayRepayClaimReceipt | DarwinDelayRepayBatchReceipt>> {
    return invokeDelayRepay(this.env, orgId, request, meta);
  }

  exportNightlyLennon(
    orgId: OrgId,
    request: ExportNightlyLennonRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<LennonNightlyExport>> {
    return Hera.rpcMethod({
      name: "exportNightlyLennon",
      service: SERVICE,
      handler: () => {
        if (!this.env.TisLedger) {
          return Effect.fail(HeraError.serviceUnavailable("TIS ledger binding is not configured"));
        }
        const stub = getTisLedgerStub(this.env, orgId);
        return unwrapDoRpcResult(() => stub.exportNightlyLennonRpc(request));
      },
    })(request, meta);
  }

  fulfilEticket(
    request: FulfilEticketRpcRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<FulfilledEticketBundle>> {
    return Hera.rpcMethod({
      name: "fulfilEticket",
      service: SERVICE,
      handler: () => fulfilIssuedEticket(request),
    })(request, meta);
  }

  verifyEticket(
    barcode233: string,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<Rsps3001DecodedBarcode>> {
    return Hera.rpcMethod({
      name: "verifyEticket",
      service: SERVICE,
      handler: () => verifyEticketBarcode({ barcode233 }),
    })(barcode233, meta);
  }
}

/**
 * Least-privilege Delay Repay RPC entrypoint bound by `open-gbr-darwin-ingest`.
 * Exposes `delayRepay` exclusively so Darwin ingestion cannot reach ticket issuance or LENNON export.
 */
export class TisDelayRepayEntrypoint
  extends WorkerEntrypoint<TisEnv>
  implements TisDelayRepayBinding
{
  delayRepay(
    orgId: OrgId,
    request: DarwinDelayEventClaimRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<DarwinDelayRepayBatchReceipt>>;
  delayRepay(
    orgId: OrgId,
    request: DelayRepayClaimRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<DelayRepayClaimReceipt>>;
  delayRepay(
    orgId: OrgId,
    request: DarwinDelayEventClaimRequest | DelayRepayClaimRequest,
    meta?: HeraRpcInvokeMeta,
  ): Promise<HeraRpcResult<DarwinDelayRepayBatchReceipt | DelayRepayClaimReceipt>> {
    return invokeDelayRepay(this.env, orgId, request, meta);
  }
}

export default Hera.worker<TisEnv, { fetch(request: Request, env: TisEnv): Response }>(
  {
    fetch(request, env) {
      const url = new URL(request.url);
      if (url.pathname === "/healthz") {
        return Response.json({
          ok: true,
          service: SERVICE,
          mode: "test-unaccredited",
          ledgerBound: Boolean(env.TisLedger),
          outboxQueueBound: Boolean(env.EVENTS),
          attestationConfigured: Boolean(env.TIS_ATTESTATION_KEY),
        });
      }
      return Response.json(
        {
          ok: true,
          service: SERVICE,
          mode: "test-unaccredited",
          doors: [issueDoor.door, delayRepayDoor.door],
        },
        { status: 200 },
      );
    },
  },
  { service: SERVICE },
);

export { TisLedger };
