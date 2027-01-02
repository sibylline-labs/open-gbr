/** The real ticketing entrypoint over the real ledger class on in-memory SQLite, with a record of what it was asked. */
import "@sibylline-labs/hera/testing/bun-preload";
import type { TisBinding, TisEnv } from "../../../tis/src/index.ts";

const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const { OPEN_GBR_DEFAULT_ORG_ID, TisEntrypoint, TisLedger } = await import("../../../tis/src/index.ts");

export interface RealTisHarness {
  readonly tis: TisBinding;
  readonly ledger: InstanceType<typeof TisLedger>;
  readonly issueCalls: Array<unknown>;
  readonly fulfilCalls: Array<unknown>;
}

export function makeRealTisHarness(options?: {
  readonly failIssue?: boolean;
  /** Loses the reply to this many sales, each of which the ledger has kept. */
  readonly loseReplies?: number;
  readonly failFulfil?: boolean;
}): RealTisHarness {
  const doHarness = HeraTest.makeTestTenantDoHarness(TisLedger, {
    orgId: OPEN_GBR_DEFAULT_ORG_ID,
    env: { TIS_ATTESTATION_KEY: "test-tis-attestation-key" } as unknown as TisEnv,
  });
  const fakeNs = {
    jurisdiction() {
      return this;
    },
    idFromName(name: string) {
      return name as unknown as DurableObjectId;
    },
    get() {
      return doHarness.instance as unknown as DurableObjectStub<InstanceType<typeof TisLedger>>;
    },
  } as unknown as DurableObjectNamespace<InstanceType<typeof TisLedger>>;

  const realEntrypoint = Reflect.construct(TisEntrypoint, [
    {},
    { TIS_ATTESTATION_KEY: "test-tis-attestation-key", TisLedger: fakeNs },
  ]) as InstanceType<typeof TisEntrypoint>;

  const issueCalls: Array<unknown> = [];
  const fulfilCalls: Array<unknown> = [];

  let toLose = options?.loseReplies ?? 0;
  const tis: TisBinding = {
    async issue(orgId, request, meta) {
      issueCalls.push({ orgId, request });
      if (options?.failIssue) {
        return {
          ok: false as const,
          status: 503 as const,
          code: "tis_unavailable" as const,
          error: "tis_unavailable" as const,
          message: "Simulated TIS outage",
        };
      }
      const reply = await realEntrypoint.issue(orgId, request, meta);
      if (toLose-- > 0) throw new Error("Network connection lost.");
      return reply;
    },
    delayRepay(orgId, request, meta) {
      return realEntrypoint.delayRepay(orgId, request, meta);
    },
    exportNightlyLennon(orgId, request, meta) {
      return realEntrypoint.exportNightlyLennon(orgId, request, meta);
    },
    change: (...args) => realEntrypoint.change(...args),
    refund: (...args) => realEntrypoint.refund(...args),
    ticketRecord: (...args) => realEntrypoint.ticketRecord(...args),
    quoteChange: (...args) => realEntrypoint.quoteChange(...args),
    quoteRefund: (...args) => realEntrypoint.quoteRefund(...args),
    orderStatus: (...args) => realEntrypoint.orderStatus(...args),
    collectOrder: (...args) => realEntrypoint.collectOrder(...args),
    recoveryQueue: (...args) => realEntrypoint.recoveryQueue(...args),
    resolveOrder: (...args) => realEntrypoint.resolveOrder(...args),
    requestAssist: (...args) => realEntrypoint.requestAssist(...args),
    readAssist: (...args) => realEntrypoint.readAssist(...args),
    amendAssist: (...args) => realEntrypoint.amendAssist(...args),
    cancelAssist: (...args) => realEntrypoint.cancelAssist(...args),
    fulfilEticket(request, meta) {
      fulfilCalls.push(request);
      if (options?.failFulfil) return Promise.reject(new Error("Network connection lost."));
      return realEntrypoint.fulfilEticket(request, meta);
    },
    verifyEticket(barcode233, meta) {
      return realEntrypoint.verifyEticket(barcode233, meta);
    },
  };

  return { tis, ledger: doHarness.instance, issueCalls, fulfilCalls };
}
