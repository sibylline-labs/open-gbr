import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, spyOn, test } from "bun:test";
import { Effect } from "effect";
import type { ReviewAlertEnv, TisEventEnvelope } from "../src/review-alerts.ts";
import type { TisEnv } from "../src/tis-ledger.ts";

const { HeraError } = await import("@sibylline-labs/hera");
const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const { OPEN_GBR_DEFAULT_ORG_ID } = await import("../src/contract.ts");
const {
  handleReviewAlert,
  makeTisLogger,
  REVIEW_ALERT_EMAIL_RETRY_SECONDS,
  REVIEW_ALERT_LEASE_MS,
} = await import("../src/review-alerts.ts");
const tisIndex = await import("../src/index.ts");
const { TisLedger } = tisIndex;
const tisWorker = tisIndex.default;

const SECRET_RECONCILE_KEY = "sale:sensitive-reconcile-key-987654321";

const makeEnvelope = (overrides: Partial<TisEventEnvelope> = {}): TisEventEnvelope => ({
  id: "evt-review-001",
  orgId: OPEN_GBR_DEFAULT_ORG_ID,
  type: "tis.order.needs_review@1",
  payload: { reconcileKey: SECRET_RECONCILE_KEY, kind: "ticket_issue", errorCode: "transient_unavailable" },
  requestId: "req-1",
  createdAt: 1_700_000_000_000,
  ...overrides,
});

function setup(options: { readonly emailConfigured?: boolean; readonly send?: () => Promise<unknown> } = {}) {
  const sent: Array<Record<string, unknown>> = [];
  const logs: string[] = [];
  const mailer = {
    async send(message: Record<string, unknown>) {
      if (options.send) await options.send();
      sent.push(message);
      return { messageId: `msg-${sent.length}` };
    },
  } as unknown as SendEmail;

  const env: ReviewAlertEnv =
    options.emailConfigured === false
      ? {}
      : {
          EMAIL: mailer,
          EMAIL_FROM: "opengbr@open-gbr.example",
          OPERATOR_ALERT_EMAIL: "ops@open-gbr.example",
        };

  const harness = HeraTest.makeTestTenantDoHarness(TisLedger, {
    orgId: OPEN_GBR_DEFAULT_ORG_ID,
    env: { TIS_ATTESTATION_KEY: "test-attestation-key" } as unknown as TisEnv,
  });
  const doInstance = harness.instance;
  const ledger = {
    claim: (eventId: string) =>
      Effect.promise(() => doInstance.claimReviewAlertRpc(eventId)).pipe(
        Effect.flatMap((res) => (res.ok ? Effect.succeed(res.value) : Effect.fail(HeraError.serviceUnavailable(res.message)))),
      ),
    markSent: (eventId: string, leaseToken: number) =>
      Effect.promise(() => doInstance.markReviewAlertSentRpc(eventId, leaseToken)).pipe(
        Effect.flatMap((res) => (res.ok ? Effect.succeed(res.value) : Effect.fail(HeraError.serviceUnavailable(res.message)))),
      ),
    markFailed: (eventId: string, leaseToken: number) =>
      Effect.promise(() => doInstance.failReviewAlertRpc(eventId, leaseToken)).pipe(
        Effect.flatMap((res) => (res.ok ? Effect.succeed(res.value) : Effect.fail(HeraError.serviceUnavailable(res.message)))),
      ),
  };
  const log = makeTisLogger((line) => logs.push(line));
  const deliver = (envelope: TisEventEnvelope) =>
    Effect.runPromise(handleReviewAlert({ env, envelope, ledger, log }));
  return { sent, logs, harness, doInstance, deliver, env };
}

function makeQueueBatch(bodies: readonly unknown[]) {
  const outcomes: Array<Record<string, unknown>> = [];
  const batch = {
    queue: "tis-events",
    messages: bodies.map((body, idx) => ({
      id: `msg-${idx}`,
      timestamp: new Date(),
      attempts: 1,
      body,
    })),
    ackAll() {
      outcomes.push({ kind: "ackAll" });
    },
    retryAll(options?: QueueRetryOptions) {
      outcomes.push(options === undefined ? { kind: "retryAll" } : { kind: "retryAll", ...options });
    },
  } as unknown as MessageBatch;
  return { batch, outcomes };
}

function makeWorkerEnv(
  stub: unknown,
  mailer?: SendEmail,
  options: { readonly emailConfigured?: boolean } = {},
): TisEnv {
  const namespace = {
    jurisdiction: () => namespace,
    idFromName: (name: string) => ({ toString: () => name }),
    get: () => stub,
  } as unknown as DurableObjectNamespace<InstanceType<typeof TisLedger>>;
  return {
    TisLedger: namespace,
    HERA_LOCAL_WORKERD: "true",
    TIS_ATTESTATION_KEY: "test-attestation-key",
    ...(options.emailConfigured === false
      ? {}
      : {
          EMAIL: mailer,
          EMAIL_FROM: "opengbr@open-gbr.example",
          OPERATOR_ALERT_EMAIL: "ops@open-gbr.example",
        }),
  } as unknown as TisEnv;
}

describe("tis-events review alerts", () => {
  // admits: integration: spans TisEventEnvelope decode, TisLedger SQLite REVIEW_ALERTS machine, SendEmail formatting, and structured logging; verifies reconcileKey is absent everywhere and duplicate delivery does not re-alert.
  test("alerts once per event_id and leaves reconcileKey out of email and log", async () => {
    const { sent, logs, deliver } = setup();
    const envelope = makeEnvelope();

    await deliver(envelope);
    await deliver(envelope);

    expect(sent).toHaveLength(1);
    const serializedEmail = JSON.stringify(sent[0]);
    expect(serializedEmail).not.toContain(SECRET_RECONCILE_KEY);
    expect(serializedEmail).toContain("evt-review-001");
    expect(serializedEmail).toContain("ticket_issue");
    expect(serializedEmail).toContain("transient_unavailable");

    const reviewLogs = logs.filter((line) => line.includes("tis.order_needs_review"));
    expect(reviewLogs).toHaveLength(1);
    expect(reviewLogs[0]).not.toContain(SECRET_RECONCILE_KEY);
    expect(reviewLogs[0]).toContain('"emailed":true');
  });

  // admits: integration: exercises sending -> failed -> sending -> sent and stale sending lease expiry across real SQLite DO storage.
  test("retries after a transient email failure and re-claims a stale sending lease", async () => {
    let attempts = 0;
    const { sent, logs, harness, deliver } = setup({
      send: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("smtp_down");
      },
    });

    const first = makeEnvelope({ id: "evt-retry-001" });
    await expect(deliver(first)).rejects.toMatchObject({ httpStatus: 503 });
    expect(sent).toHaveLength(0);
    await deliver(first);
    expect(sent).toHaveLength(1);
    expect(logs.filter((line) => line.includes("tis.order_needs_review"))).toHaveLength(1);

    // Simulate a sender that claimed the event and died before marking failed or sent.
    const staleId = "evt-stale-001";
    harness.sqliteDb.exec(
      `INSERT INTO tis_review_alerts (event_id, status, lease_token, updated_at) VALUES ('${staleId}', 'sending', 1, ${0 - REVIEW_ALERT_LEASE_MS})`,
    );
    await deliver(makeEnvelope({ id: staleId }));
    expect(sent).toHaveLength(2);
  });

  // admits: algorithmic: verifies in_progress branch returns a retryable error without double-sending inside the active lease window.
  test("does not double-send when an event is already in flight within the lease", async () => {
    const { sent, harness, doInstance, deliver } = setup();
    await doInstance.claimReviewAlertRpc("evt-inflight-001");
    expect(harness.sqliteDb.prepare("SELECT status FROM tis_review_alerts WHERE event_id = 'evt-inflight-001'").all()).toEqual([
      { status: "sending" },
    ]);

    await expect(deliver(makeEnvelope({ id: "evt-inflight-001" }))).rejects.toMatchObject({ httpStatus: 503 });
    expect(sent).toHaveLength(0);
  });

  // admits: boundary-io: verifies missing email config logs once without reconcileKey and acks cleanly instead of retrying to DLQ.
  test("logs once without reconcileKey and acks when email is unconfigured", async () => {
    const { sent, logs, deliver } = setup({ emailConfigured: false });
    const envelope = makeEnvelope({ id: "evt-log-only-001" });

    await deliver(envelope);
    await deliver(envelope);

    expect(sent).toHaveLength(0);
    const reviewLogs = logs.filter((line) => line.includes("tis.order_needs_review"));
    expect(reviewLogs).toHaveLength(1);
    expect(reviewLogs[0]).not.toContain(SECRET_RECONCILE_KEY);
    expect(reviewLogs[0]).toContain('"emailed":false');
  });

  // admits: algorithmic: verifies non-review outbox events ack cleanly without touching tis_review_alerts or sending mail.
  test("ignores non-review tis-events messages without claiming or alerting", async () => {
    const { sent, logs, harness, deliver } = setup();

    await deliver(makeEnvelope({ id: "evt-issued-001", type: "tis.ticket.issued@1", payload: { utn: "ZZ000000001" } }));

    expect(sent).toHaveLength(0);
    expect(logs).toEqual([]);
    expect(harness.instance.isInitialized()).toBe(false);
  });

  // admits: boundary-io: verifies malformed needs_review payloads log only eventId and ack without echoing raw fields.
  test("drops invalid needs_review payloads without logging raw fields", async () => {
    const { sent, logs, deliver } = setup();

    await deliver(
      makeEnvelope({
        id: "evt-bad-001",
        payload: { reconcileKey: SECRET_RECONCILE_KEY, kind: "unknown", errorCode: "BAD CODE WITH SPACES" },
      }),
    );

    expect(sent).toHaveLength(0);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("tis.review_alert_invalid");
    expect(logs[0]).toContain("evt-bad-001");
    expect(logs[0]).not.toContain(SECRET_RECONCILE_KEY);
  });

  // admits: integration: exercises real tisWorker.queue settlement for in_progress, email failure, and DO unavailable so Hera attaches delaySeconds instead of 0s retryAll hot-looping to DLQ.
  test("worker queue handler returns delayed retryAll for in-flight, email failure, and DO errors", async () => {
    const baseTime = 1_700_000_000_000;
    const { doInstance, harness } = setup();
    harness.setClock(baseTime);
    const failingMailer = {
      async send() {
        throw new Error("smtp_down");
      },
    } as unknown as SendEmail;
    const env = makeWorkerEnv(doInstance, failingMailer);

    // 1) In-flight sending row at t0 + 500ms waits past the remaining 60s lease.
    const ctx = { waitUntil() {} } as unknown as ExecutionContext;
    await doInstance.claimReviewAlertRpc("evt-crashed-1");
    harness.setClock(baseTime + 500);
    const inFlight = makeQueueBatch([makeEnvelope({ id: "evt-crashed-1" })]);
    await tisWorker.queue(inFlight.batch, env, ctx);
    expect(inFlight.outcomes).toEqual([{ kind: "retryAll", delaySeconds: 61 }]);

    // 2) Transient email failure retries after the email retry delay.
    const smtpDown = makeQueueBatch([makeEnvelope({ id: "evt-smtp-down-1" })]);
    await tisWorker.queue(smtpDown.batch, env, ctx);
    expect(smtpDown.outcomes).toEqual([
      { kind: "retryAll", delaySeconds: REVIEW_ALERT_EMAIL_RETRY_SECONDS },
    ]);

    // 3) DO RPC error retries with delay instead of burning retries immediately.
    const brokenStub = {
      claimReviewAlertRpc: async () => {
        throw new Error("do_restarting");
      },
    };
    const doErr = makeQueueBatch([makeEnvelope({ id: "evt-do-err-1" })]);
    await tisWorker.queue(doErr.batch, makeWorkerEnv(brokenStub, failingMailer), ctx);
    expect(doErr.outcomes).toEqual([
      { kind: "retryAll", delaySeconds: REVIEW_ALERT_EMAIL_RETRY_SECONDS },
    ]);
  });

  // admits: integration: replays stale sender A failing after B reclaims the expired lease; verifies monotonic fencing prevents A from clobbering B's lease and causing a double alert.
  test("stale sender failure cannot clobber a newer sending lease or trigger a second alert", async () => {
    const t0 = 1_000_000;
    const sentBy: string[] = [];
    const logs: string[] = [];
    const log = makeTisLogger((line) => logs.push(line));
    const { doInstance, harness } = setup();
    harness.setClock(t0);

    let aEnteredSend!: () => void;
    const aSendStarted = new Promise<void>((resolve) => {
      aEnteredSend = resolve;
    });
    let rejectASend!: (reason?: unknown) => void;
    const aSendGate = new Promise<void>((_, reject) => {
      rejectASend = reject;
    });

    let bEnteredMark!: () => void;
    const bMarkStarted = new Promise<void>((resolve) => {
      bEnteredMark = resolve;
    });
    let releaseBMark!: () => void;
    const bMarkGate = new Promise<void>((resolve) => {
      releaseBMark = resolve;
    });

    const baseLedger = {
      claim: (id: string) =>
        Effect.promise(() => doInstance.claimReviewAlertRpc(id)).pipe(
          Effect.flatMap((res) =>
            res.ok ? Effect.succeed(res.value) : Effect.fail(HeraError.serviceUnavailable(res.message)),
          ),
        ),
      markSent: (id: string, leaseToken: number) =>
        Effect.promise(() => doInstance.markReviewAlertSentRpc(id, leaseToken)).pipe(
          Effect.flatMap((res) =>
            res.ok ? Effect.succeed(res.value) : Effect.fail(HeraError.serviceUnavailable(res.message)),
          ),
        ),
      markFailed: (id: string, leaseToken: number) =>
        Effect.promise(() => doInstance.failReviewAlertRpc(id, leaseToken)).pipe(
          Effect.flatMap((res) =>
            res.ok ? Effect.succeed(res.value) : Effect.fail(HeraError.serviceUnavailable(res.message)),
          ),
        ),
    };

    const ledgerB = {
      ...baseLedger,
      markSent: (id: string, leaseToken: number) =>
        Effect.promise(async () => {
          bEnteredMark();
          await bMarkGate;
        }).pipe(Effect.andThen(baseLedger.markSent(id, leaseToken))),
    };

    const envA: ReviewAlertEnv = {
      EMAIL: {
        async send() {
          aEnteredSend();
          await aSendGate;
          sentBy.push("A");
          return { messageId: "msg-A" };
        },
      } as unknown as SendEmail,
      EMAIL_FROM: "opengbr@open-gbr.example",
      OPERATOR_ALERT_EMAIL: "ops@open-gbr.example",
    };
    const makeOkEnv = (actor: string): ReviewAlertEnv => ({
      EMAIL: {
        async send() {
          sentBy.push(actor);
          return { messageId: `msg-${actor}` };
        },
      } as unknown as SendEmail,
      EMAIL_FROM: "opengbr@open-gbr.example",
      OPERATOR_ALERT_EMAIL: "ops@open-gbr.example",
    });

    const eventId = "evt-fenced-001";
    const envelope = makeEnvelope({ id: eventId });

    // A claims at t0 and stalls inside SendEmail.
    const runA = Effect.runPromise(handleReviewAlert({ env: envA, envelope, ledger: baseLedger, log }));
    await aSendStarted;

    // B re-claims after the 60s lease expires, sends, and pauses right before markSent.
    harness.setClock(t0 + 61_000);
    const runB = Effect.runPromise(handleReviewAlert({ env: makeOkEnv("B"), envelope, ledger: ledgerB, log }));
    await bMarkStarted;

    // A's delayed timeout rejects and tries to fail the row using its stale leaseToken (1).
    harness.setClock(t0 + 61_500);
    rejectASend(new Error("smtp_timeout"));
    await expect(runA).rejects.toMatchObject({ httpStatus: 503, fields: { retryable: true } });
    expect(
      harness.sqliteDb.prepare("SELECT status, lease_token FROM tis_review_alerts WHERE event_id = ?").all(eventId),
    ).toEqual([{ status: "sending", lease_token: 2 }]);

    // B finishes markSent with its current leaseToken (2).
    harness.setClock(t0 + 61_600);
    releaseBMark();
    await runB;

    // Retry C sees already_sent and does not alert again.
    harness.setClock(t0 + 61_700);
    await Effect.runPromise(handleReviewAlert({ env: makeOkEnv("C"), envelope, ledger: baseLedger, log }));

    expect(sentBy).toEqual(["B"]);
    expect(logs.filter((line) => line.includes("tis.order_needs_review"))).toHaveLength(1);
    expect(
      harness.sqliteDb.prepare("SELECT status, lease_token FROM tis_review_alerts WHERE event_id = ?").all(eventId),
    ).toEqual([{ status: "sent", lease_token: 2 }]);
  });

  // admits: boundary-io: verifies reviewAlertsDoor.onInvalid isolates a malformed outer envelope so valid alerts later in the same batch are delivered and acked.
  test("malformed outer envelope does not abort valid alerts in the same queue batch", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const mailer = {
      async send(message: Record<string, unknown>) {
        sent.push(message);
        return { messageId: `msg-${sent.length}` };
      },
    } as unknown as SendEmail;
    const { doInstance } = setup();
    const { batch, outcomes } = makeQueueBatch([
      { broken: "envelope", reconcileKey: SECRET_RECONCILE_KEY },
      makeEnvelope({ id: "evt-valid-after-bad-001" }),
    ]);

    const ctx = { waitUntil() {} } as unknown as ExecutionContext;
    await tisWorker.queue(batch, makeWorkerEnv(doInstance, mailer), ctx);

    expect(outcomes).toEqual([{ kind: "ackAll" }]);
    expect(sent).toHaveLength(1);
    const serialized = JSON.stringify(sent[0]);
    expect(serialized).toContain("evt-valid-after-bad-001");
    expect(serialized).not.toContain(SECRET_RECONCILE_KEY);
  });

  // admits: integration: spans queueDoor, TisEventEnvelope decode, handleReviewAlert, createHeraLogger, and TisLedger stub; verifies a foreign orgId logs tis.review_alert_invalid without reconcileKey or refused orgId, leaves the ledger uninitialized, sends no email, and acks cleanly.
  test("rejects a foreign orgId on tisWorker.queue without opening the ledger, emailing, or logging body fields", async () => {
    const foreignOrgId = "org_01JOTHER000000000000000000";
    const sent: Array<Record<string, unknown>> = [];
    const warnings: string[] = [];
    const warnSpy = spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    });
    const mailer = {
      async send(message: Record<string, unknown>) {
        sent.push(message);
        return { messageId: `msg-${sent.length}` };
      },
    } as unknown as SendEmail;
    const { doInstance, harness } = setup();
    const { batch, outcomes } = makeQueueBatch([
      makeEnvelope({ id: "evt-foreign-org-001", orgId: foreignOrgId }),
    ]);

    try {
      const ctx = { waitUntil() {} } as unknown as ExecutionContext;
      await tisWorker.queue(batch, makeWorkerEnv(doInstance, mailer), ctx);
    } finally {
      warnSpy.mockRestore();
    }

    expect(outcomes).toEqual([{ kind: "ackAll" }]);
    expect(sent).toHaveLength(0);
    expect(harness.instance.isInitialized()).toBe(false);
    const invalidLogs = warnings.filter((line) => line.includes("tis.review_alert_invalid"));
    expect(invalidLogs).toHaveLength(1);
    expect(invalidLogs[0]).toContain("evt-foreign-org-001");
    expect(invalidLogs[0]).toContain("org_mismatch");
    expect(invalidLogs[0]).not.toContain(SECRET_RECONCILE_KEY);
    expect(invalidLogs[0]).not.toContain(foreignOrgId);
  });
});
