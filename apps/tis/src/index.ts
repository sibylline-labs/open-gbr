import { WorkerEntrypoint } from "cloudflare:workers";
import { Effect } from "effect";
import { Hera, getTenantStub, type OrgId } from "@sibylline-labs/hera";
import { defineDoor } from "@sibylline-labs/hera/v1/descriptors";
import { createRailTwinSuite } from "../../../packages/rail-twins/src/index.ts";
import {
  fulfilIssuedEticket,
  makeTestSignerTisPortsLayer,
  verifyEticketBarcode,
  type FulfilEticketRequest,
} from "./eticket.ts";
import {
  TisLedger,
  type DelayRepayClaimRequest,
  type ExportNightlyLennonRequest,
  type IssueTicketRequest,
  type TisEnv,
} from "./tis-ledger.ts";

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
  accepts: ["srn:obj:tis/ticket#issued", "srn:obj:tis/mandate#verified"],
});

/**
 * Pins every `TisLedger` Durable Object namespace lookup to US jurisdiction (`NFR-RETAIN-1` /
 * `FinancialWorker` `requireWrapper: usNamespace`).
 */
export function usNamespace<T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
): DurableObjectNamespace<T> {
  return namespace.jurisdiction("us");
}

/** Resolves the verified org's `TisLedger` stub through `usNamespace(...)`. */
export function getTisLedgerStub(env: TisEnv, orgId: OrgId): DurableObjectStub<TisLedger> {
  return getTenantStub(usNamespace(env.TisLedger), orgId, {
    useOrgPrefix: true,
  });
}

/** Service-binding RPC entrypoint invoked by `open-gbr-gateway` and `open-gbr-darwin-ingest`. */
export class TisEntrypoint extends WorkerEntrypoint<TisEnv> {
  issue(orgId: OrgId, request: IssueTicketRequest) {
    const stub = getTisLedgerStub(this.env, orgId);
    const portsLayer = makeTestSignerTisPortsLayer(createRailTwinSuite());
    return stub.issueTicket(request, portsLayer);
  }

  delayRepay(orgId: OrgId, request: DelayRepayClaimRequest) {
    const stub = getTisLedgerStub(this.env, orgId);
    return stub.claimDelayRepay(request);
  }

  exportNightlyLennon(orgId: OrgId, request: ExportNightlyLennonRequest) {
    const stub = getTisLedgerStub(this.env, orgId);
    const portsLayer = makeTestSignerTisPortsLayer(createRailTwinSuite());
    return stub.exportNightlyLennon(request, portsLayer);
  }

  fulfilEticket(request: FulfilEticketRequest) {
    return Effect.runPromise(fulfilIssuedEticket(request));
  }

  verifyEticket(barcode233: string) {
    return Effect.runPromise(verifyEticketBarcode({ barcode233 }));
  }
}

export default Hera.worker<TisEnv, { fetch(request: Request, env: TisEnv): Response }>(
  {
    fetch(request, env) {
      const url = new URL(request.url);
      if (url.pathname === "/healthz") {
        return Response.json({
          ok: true,
          service: "open-gbr-tis",
          mode: "test-unaccredited",
          ledgerBound: Boolean(env.TisLedger),
          attestationConfigured: Boolean(env.TIS_ATTESTATION_KEY),
        });
      }
      return Response.json(
        {
          ok: true,
          service: "open-gbr-tis",
          mode: "test-unaccredited",
          doors: [issueDoor.door, delayRepayDoor.door],
        },
        { status: 200 },
      );
    },
  },
  { service: "open-gbr-tis" },
);

export { TisLedger };
