import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { ReviewAlertEnv, TisEventEnvelope } from "../src/review-alerts.ts";
import type { TisEnv } from "../src/tis-ledger.ts";

const { HeraError } = await import("@sibylline-labs/hera");
const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const { OPEN_GBR_DEFAULT_ORG_ID } = await import("../src/contract.ts");
const { handleReviewAlert, makeTisLogger, REVIEW_ALERT_LEASE_MS } = await import("../src/review-alerts.ts");
const { TisLedger } = await import("../src/index.ts");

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
    markSent: (eventId: string) =>
      Effect.promise(() => doInstance.markReviewAlertSentRpc(eventId)).pipe(
        Effect.flatMap((res) => (res.ok ? Effect.void : Effect.fail(HeraError.serviceUnavailable(res.message)))),
      ),
    markFailed: (eventId: string) =>
      Effect.promise(() => doInstance.failReviewAlertRpc(eventId)).pipe(
        Effect.flatMap((res) => (res.ok ? Effect.void : Effect.fail(HeraError.serviceUnavailable(res.message)))),
      ),
  };
  const log = makeTisLogger((line) => logs.push(line));
  const deliver = (envelope: TisEventEnvelope) =>
    Effect.runPromise(handleReviewAlert({ env, envelope, ledger, log }));
  return { sent, logs, harness, doInstance, deliver };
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
      `INSERT INTO tis_review_alerts (event_id, status, updated_at) VALUES ('${staleId}', 'sending', ${0 - REVIEW_ALERT_LEASE_MS})`,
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
});
