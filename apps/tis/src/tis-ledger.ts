import { Effect, type Layer } from "effect";
import {
  Hera,
  HeraError,
  TenantDurableObject,
  type HeraErrorStatus,
  type HeraMigration,
  type HeraRpcResult,
  type HeraSqlClient,
  type HeraWireErrorCode,
} from "@sibylline-labs/hera";
import { verifier, type Minted } from "@sibylline-labs/hera/v1";
import {
  addPence,
  buildTestRsps3001Header,
  calculateDelayRepay,
  mintPence,
  type Pence,
} from "../../../packages/rail-core/src/index.ts";
import {
  createRailTwinSuite,
  type LennonJournalLine,
  type LennonSettledBatch,
  type RspSignedBarcode,
  type TocRevenueAllocation,
} from "../../../packages/rail-twins/src/index.ts";
import type {
  DarwinDelayEventClaimRequest,
  DarwinDelayRepayBatchReceipt,
  DelayRepayClaimReceipt,
  DelayRepayClaimRequest,
  ExportNightlyLennonRequest,
  IssuedTicketPayload,
  IssueTicketRequest,
  LennonNightlyExport,
  QuotedTicketInput,
  ReservedSettlementPayload,
  TisLedgerSummary,
  TocSettlementSummary,
  VerifiedSpendMandate,
} from "./contract.ts";
import { makeTestSignerTisPortsLayer } from "./eticket.ts";
import {
  assertDoubleEntryBalanced,
  buildDelayRepayJournal,
  buildTicketSaleJournal,
  formatLennonNightlyExport,
  LennonAllocationError,
  LennonBalanceError,
} from "./lennon.ts";
import {
  LennonExportPort,
  LennonExportPortError,
  Rars2Port,
  Rars2PortError,
  RcsPort,
  RcsPortError,
  RspSigningPort,
  RspSigningPortError,
  TisLedgerError,
  TisMandateError,
  TisValidationError,
  TodPort,
  TodPortError,
  type TisPorts,
} from "./ports.ts";

export type {
  DarwinDelayEventClaimRequest,
  DarwinDelayRepayBatchReceipt,
  DelayRepayClaimReceipt,
  DelayRepayClaimRequest,
  ExportNightlyLennonRequest,
  IssuedTicketPayload,
  IssueTicketRequest,
  QuotedTicketInput,
  ReservedSettlementPayload,
  TisLedgerSummary,
  VerifiedSpendMandate,
};

const CRS_CODE_RE = /^[A-Z]{3}$/;
const TOC_CODE_RE = /^[A-Z0-9]{2}$/;

function toTisRpcFailure(err: unknown): HeraRpcResult<never> {
  if (err instanceof TisValidationError || err instanceof LennonAllocationError) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      error: "invalid_request",
      message: err.publicMessage,
      fields: { reason: err.reason },
    };
  }
  if (err instanceof TisMandateError) {
    return {
      ok: false,
      status: 403,
      code: "forbidden",
      error: "forbidden",
      message: err.publicMessage,
      fields: { reason: err.reason },
    };
  }
  if (err instanceof TisLedgerError) {
    return {
      ok: false,
      status: 409,
      code: "conflict",
      error: "conflict",
      message: err.publicMessage,
      fields: { reason: err.reason },
    };
  }
  if (err instanceof LennonBalanceError) {
    return {
      ok: false,
      status: 500,
      code: "internal_error",
      error: "internal_error",
      message: err.publicMessage,
      fields: { debitPence: err.debitPence, creditPence: err.creditPence },
    };
  }
  if (
    err instanceof Rars2PortError ||
    err instanceof RcsPortError ||
    err instanceof TodPortError ||
    err instanceof RspSigningPortError ||
    err instanceof LennonExportPortError
  ) {
    const code: HeraWireErrorCode = "tis_unavailable";
    return {
      ok: false,
      status: 503,
      code,
      error: code,
      message: err.publicMessage,
      fields: { reasonCode: err.reasonCode, retryable: err.retryable },
    };
  }
  if (HeraError.is(err)) {
    const status: HeraErrorStatus = err.status;
    const code: HeraWireErrorCode = err.code;
    return {
      ok: false,
      status,
      code,
      error: code,
      message: err.publicMessage,
    };
  }
  return {
    ok: false,
    status: 503,
    code: "tis_unavailable",
    error: "tis_unavailable",
    message: "TIS ledger unavailable",
  };
}

export interface TisEnv {
  /** @pragma:key srn:secret:open-gbr-tis/TIS_ATTESTATION_KEY */
  readonly TIS_ATTESTATION_KEY: string;
  readonly TisLedger: DurableObjectNamespace<TisLedger>;
  readonly EVENTS?: Queue;
}

const DATE_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Anchored Hera verifier that validates mandate cap + double-entry balance and mints a
 * `Minted<ReservedSettlementPayload, "reserved">` value with zero type casts.
 */
export const reserveTicketSettlement = verifier(
  {
    name: "reserve-ticket-settlement",
    from: ["srn:obj:tis/ticket#quoted", "srn:obj:tis/mandate#verified"],
    to: "srn:obj:tis/settlement#reserved",
    anchor: { srn: "srn:secret:open-gbr-tis/TIS_ATTESTATION_KEY" },
  },
  (input: {
    readonly batchId: string;
    readonly reconcileKey: string;
    readonly businessDate: string;
    readonly lines: readonly LennonJournalLine[];
    readonly mandate: VerifiedSpendMandate;
    readonly originCrs?: string;
    readonly destinationCrs?: string;
  }) =>
    Effect.gen(function* () {
      if (!DATE_ISO_RE.test(input.businessDate)) {
        return yield* new TisValidationError({ reason: "businessDate must be YYYY-MM-DD" });
      }
      if (!input.mandate.mandateId || !Number.isSafeInteger(input.mandate.maxPence) || input.mandate.maxPence <= 0) {
        return yield* new TisMandateError({ reason: "mandate missing positive integer maxPence" });
      }
      if (
        input.originCrs &&
        input.destinationCrs &&
        (input.originCrs !== input.mandate.allowedOriginCrs ||
          input.destinationCrs !== input.mandate.allowedDestinationCrs)
      ) {
        return yield* new TisMandateError({ reason: "CRS route does not match verified mandate predicate" });
      }
      const { totalDebitPence } = yield* assertDoubleEntryBalanced(input.lines);
      if (totalDebitPence > input.mandate.maxPence) {
        return yield* new TisMandateError({
          reason: `reserved amount ${totalDebitPence}p exceeds mandate cap ${input.mandate.maxPence}p`,
        });
      }
      return {
        batchId: input.batchId,
        reconcileKey: input.reconcileKey,
        businessDate: input.businessDate,
        totalPence: totalDebitPence,
        lines: input.lines,
      } satisfies ReservedSettlementPayload;
    }),
);

/**
 * Anchored Hera verifier that transitions a reserved settlement into a minted `RailTicket#issued`.
 */
export const mintIssuedTicket = verifier(
  {
    name: "mint-issued-ticket",
    from: ["srn:obj:tis/settlement#reserved"],
    to: "srn:obj:tis/ticket#issued",
    anchor: { srn: "srn:secret:open-gbr-tis/TIS_ATTESTATION_KEY" },
  },
  (payload: IssuedTicketPayload) => Effect.succeed(payload),
);

// ---------------------------------------------------------------------------
// FinancialWorker Reconcile-Before-Move-Money Helpers
// ---------------------------------------------------------------------------

/**
 * Persists a reconcile key in SQLite atomically BEFORE any money-moving external call
 * (`FinancialWorker` `mustPrecede` invariant).
 */
export function writeReconcileKey(
  db: HeraSqlClient,
  input: {
    readonly reconcileKey: string;
    readonly kind: "ticket_issue" | "delay_repay" | "lennon_export";
    readonly amountPence: Pence;
    readonly payloadJson: string;
    readonly createdAtMs: number;
  },
) {
  return db.transactSync(function* (tx) {
    yield* tx.exec(
      `INSERT OR IGNORE INTO tis_reconcile_keys
       (reconcile_key, kind, amount_pence, status, payload_json, created_at)
       VALUES (?, ?, ?, 'pending', ?, ?)`,
      [input.reconcileKey, input.kind, input.amountPence, input.payloadJson, input.createdAtMs],
    );
  });
}

/**
 * Submits a minted, reserved settlement batch to `LennonExportPort` (`maxRetries: 0`).
 * On `timeout_after_mutation`, reconciles via `findBatchByReconcileKey` instead of re-sending
 * under a new key so clearinghouse totals never double-settle.
 */
export function executePaymentRail(
  reserved: Minted<ReservedSettlementPayload, "reserved">,
): Effect.Effect<LennonSettledBatch & { readonly duplicate: boolean }, TisLedgerError, LennonExportPort> {
  return Effect.gen(function* () {
    const lennonPort = yield* LennonExportPort;
    const submitted = yield* lennonPort
      .submitSettlementBatch({
        batchId: reserved.batchId,
        reconcileKey: reserved.reconcileKey,
        businessDate: reserved.businessDate,
        lines: reserved.lines,
      })
      .pipe(
        Effect.catch((err) =>
          Effect.gen(function* () {
            if (err.reasonCode === "timeout_after_mutation") {
              const found = yield* lennonPort.findBatchByReconcileKey(reserved.reconcileKey).pipe(
                Effect.mapError((lookupErr) => new TisLedgerError({ reason: lookupErr.reasonCode })),
              );
              if (found) {
                return { ...found, duplicate: true };
              }
            }
            return yield* new TisLedgerError({ reason: err.reasonCode });
          }),
        ),
      );
    return submitted;
  });
}

// ---------------------------------------------------------------------------
// TisLedger Durable Object SQLite Schema Migrations
// ---------------------------------------------------------------------------

export const TIS_LEDGER_MIGRATIONS: ReadonlyArray<HeraMigration> = [
  {
    version: 1,
    name: "001_tis_ledger_core",
    sql: `
      CREATE TABLE tis_reconcile_keys (
        reconcile_key TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        amount_pence INTEGER NOT NULL,
        status TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE tis_tickets (
        utn TEXT PRIMARY KEY,
        reconcile_key TEXT NOT NULL UNIQUE,
        mandate_id TEXT NOT NULL,
        origin_crs TEXT NOT NULL,
        destination_crs TEXT NOT NULL,
        total_pence INTEGER NOT NULL,
        is_return INTEGER NOT NULL,
        delay_repay_scheme TEXT NOT NULL,
        rars2_hold_id TEXT,
        tod_ctr TEXT,
        barcode_json TEXT NOT NULL,
        allocations_json TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE tis_delay_repay_claims (
        claim_reconcile_key TEXT PRIMARY KEY,
        utn TEXT NOT NULL,
        leg_index INTEGER NOT NULL,
        delay_minutes INTEGER NOT NULL,
        band_minutes INTEGER NOT NULL,
        delta_pence INTEGER NOT NULL,
        cumulative_paid_pence INTEGER NOT NULL,
        delayed_toc TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE tis_lennon_journal (
        posting_id TEXT PRIMARY KEY,
        batch_id TEXT,
        reconcile_key TEXT NOT NULL,
        entry_kind TEXT NOT NULL,
        toc_code TEXT NOT NULL,
        account TEXT NOT NULL,
        side TEXT NOT NULL,
        amount_pence INTEGER NOT NULL,
        utn TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE tis_lennon_batches (
        batch_id TEXT PRIMARY KEY,
        reconcile_key TEXT NOT NULL UNIQUE,
        business_date TEXT NOT NULL,
        total_debit_pence INTEGER NOT NULL,
        total_credit_pence INTEGER NOT NULL,
        line_count INTEGER NOT NULL,
        status TEXT NOT NULL,
        external_ref TEXT,
        exported_at INTEGER
      );
    `,
  },
];

interface TicketRow {
  readonly utn: string;
  readonly reconcile_key: string;
  readonly origin_crs: string;
  readonly destination_crs: string;
  readonly total_pence: number;
  readonly is_return: number;
  readonly delay_repay_scheme: string;
  readonly rars2_hold_id: string | null;
  readonly tod_ctr: string | null;
  readonly barcode_json: string;
  readonly allocations_json: string;
}

interface JournalRow {
  readonly posting_id: string;
  readonly entry_kind: string;
  readonly toc_code: string;
  readonly account: string;
  readonly side: string;
  readonly amount_pence: number;
  readonly utn: string;
}

interface ClaimRow {
  readonly claim_reconcile_key: string;
  readonly utn: string;
  readonly band_minutes: number;
  readonly delta_pence: number;
  readonly cumulative_paid_pence: number;
}

interface BatchRow {
  readonly batch_id: string;
  readonly reconcile_key: string;
  readonly business_date: string;
  readonly status: string;
  readonly external_ref: string | null;
}

/**
 * `TisLedger` — `FinancialWorker` tenant-scoped SQLite Durable Object (`OrgTenant`, US jurisdiction).
 *
 * Owns atomic ticket issuance, Delay Repay 15/30 compensation tracking, double-entry `LENNON`
 * journal postings, reconcile-before-move-money key persistence, and nightly LENNON export.
 */
export class TisLedger extends TenantDurableObject.configure<TisEnv>({
  service: "open-gbr-tis",
  migrations: TIS_LEDGER_MIGRATIONS,
}) {
  private defaultPortsLayer: Layer.Layer<TisPorts> | undefined;

  /** Lazily initializes the twin-backed RSPS3001 test-signer ports layer (`NFR-FAILCLOSED-6`). */
  private resolvePortsLayer(portsLayer?: Layer.Layer<TisPorts>): Layer.Layer<TisPorts> {
    if (portsLayer !== undefined) return portsLayer;
    this.defaultPortsLayer ??= makeTestSignerTisPortsLayer(createRailTwinSuite());
    return this.defaultPortsLayer;
  }

  private issueTicketEffect(request: IssueTicketRequest, portsLayer?: Layer.Layer<TisPorts>) {
    const db = this.db;
    const isInit = () => this.isInitialized();
    const resolvedPorts = this.resolvePortsLayer(portsLayer);

    return Hera.fn("TisLedger.issueTicket")(function* () {
        const { quote, mandate } = request;
        if (!quote.reconcileKey || quote.legs.length === 0) {
          return yield* new TisValidationError({ reason: "reconcileKey and at least one journey leg are required" });
        }

        // Fast idempotent replay if ticket was already issued under this reconcileKey.
        if (isInit()) {
          const existingRows = yield* db.query<TicketRow>(
            `SELECT utn, reconcile_key, origin_crs, destination_crs, total_pence, is_return,
                    delay_repay_scheme, rars2_hold_id, tod_ctr, barcode_json, allocations_json
             FROM tis_tickets WHERE reconcile_key = ?`,
            [quote.reconcileKey],
          );
          const existing = existingRows[0];
          if (existing) {
            const mintedTotal = yield* mintPence(existing.total_pence);
            return {
              utn: existing.utn,
              reconcileKey: existing.reconcile_key,
              originCrs: existing.origin_crs,
              destinationCrs: existing.destination_crs,
              totalPence: mintedTotal,
              tocAllocations: JSON.parse(existing.allocations_json) as readonly TocRevenueAllocation[],
              rars2HoldId: existing.rars2_hold_id,
              todCtr: existing.tod_ctr,
              barcode: JSON.parse(existing.barcode_json) as RspSignedBarcode,
            } satisfies IssuedTicketPayload;
          }
        }

        const firstLeg = quote.legs[0]!;
        const lastLeg = quote.legs[quote.legs.length - 1]!;
        const originCrs = firstLeg.originCrs;
        const destinationCrs = lastLeg.destinationCrs;

        // 1. Validate RSPS3001 test header (strictly unaccredited ZZ issuer).
        let header;
        try {
          header = buildTestRsps3001Header({
            sequence9: quote.sequence9,
            couponType: quote.couponType,
          });
        } catch {
          return yield* new TisValidationError({
            reason: "RSPS3001 UTN sequence9 must be exactly 9 alphanumeric characters",
          });
        }

        // 2. Check RCS (RSPS2001) retailer fulfilment permissions.
        const rcsPort = yield* RcsPort;
        const rcs = yield* rcsPort.checkFulfilmentEligibility({
          originCrs,
          destinationCrs,
          ticketType: firstLeg.ticketType,
          fulfilmentMethod: quote.fulfilmentMethod,
          retailerId: quote.retailerId,
        });
        if (!rcs.permitted) {
          return yield* new TisLedgerError({
            reason: rcs.reason ?? `RCS denied fulfilment (${rcs.ruleRef})`,
          });
        }

        // 3. Build balanced multi-TOC split-ticket double-entry LENNON journal lines.
        const saleJournal = yield* buildTicketSaleJournal({
          utn: header.utn,
          reconcileKey: quote.reconcileKey,
          legs: quote.legs,
        });

        // 4. Mint Minted<ReservedSettlementPayload, "reserved"> through anchored verifier (checks mandate cap & route).
        const reserved: Minted<ReservedSettlementPayload, "reserved"> = yield* reserveTicketSettlement({
          batchId: `sale:${quote.reconcileKey}`,
          reconcileKey: quote.reconcileKey,
          businessDate: quote.validDate,
          lines: saleJournal.lines,
          mandate,
          originCrs,
          destinationCrs,
        });

        // 5. Persist reconcile key atomically before external rail reservations/issuance.
        const nowMs = yield* Effect.sync(() => Date.now());
        yield* writeReconcileKey(db, {
          reconcileKey: reserved.reconcileKey,
          kind: "ticket_issue",
          amountPence: reserved.totalPence,
          payloadJson: JSON.stringify({ utn: header.utn, originCrs, destinationCrs }),
          createdAtMs: nowMs,
        });

        // 6. Reserve RARS2 seat quota if requested (reconciling timeout-after-mutation via getHold,
        // and releasing the hold on downstream signing/ToD failure).
        const rars2Port = yield* Rars2Port;
        let rars2HoldId: string | null = null;
        if (quote.seatReservation) {
          const seatReq = quote.seatReservation;
          const hold = yield* rars2Port.reserveSeat(seatReq).pipe(
            Effect.catch((err) =>
              Effect.gen(function* () {
                if (err.reasonCode === "timeout_after_mutation") {
                  const found = yield* rars2Port.getHold(seatReq.holdId);
                  if (found && found.active) {
                    return {
                      holdId: found.holdId,
                      trainKey: found.trainKey,
                      seats: found.seats,
                      remaining: 0,
                      duplicate: true,
                    };
                  }
                }
                return yield* Effect.fail(err);
              }),
            ),
          );
          rars2HoldId = hold.holdId;
        }

        const releaseHoldIfNeeded = () =>
          rars2HoldId !== null
            ? rars2Port.releaseSeat(rars2HoldId).pipe(Effect.ignore)
            : Effect.void;

        // 7. Sign unaccredited RSPS3001 Type 06 barcode via RspSigningPort.
        const rspSigningPort = yield* RspSigningPort;
        const barcode = yield* rspSigningPort
          .signType06Barcode({
            utn: header.utn,
            issuingSystemId: header.issuingSystemId,
            originCrs,
            destinationCrs,
            farePence: reserved.totalPence,
            validDate: quote.validDate,
            ...(quote.travelClass === undefined ? {} : { travelClass: quote.travelClass }),
            ...(quote.ticketCode === undefined ? {} : { ticketCode: quote.ticketCode }),
          })
          .pipe(Effect.tapError(releaseHoldIfNeeded));

        // 8. Issue 8-char station CTR via TodPort when fulfilment method is ToD
        // (reconciling timeout-after-mutation via lookupCollectionRef).
        let todCtr: string | null = null;
        if (quote.fulfilmentMethod === "tod") {
          const todPort = yield* TodPort;
          const ctrRecord = yield* todPort
            .issueCollectionRef({
              reconcileKey: reserved.reconcileKey,
              utn: header.utn,
              originCrs,
              destinationCrs,
              farePence: reserved.totalPence,
            })
            .pipe(
              Effect.catch((err) =>
                Effect.gen(function* () {
                  if (err.reasonCode === "timeout_after_mutation") {
                    const found = yield* todPort.lookupCollectionRef(reserved.reconcileKey);
                    if (found && found.status === "issued") {
                      return { ...found, duplicate: true };
                    }
                  }
                  return yield* Effect.fail(err);
                }),
              ),
              Effect.tapError(releaseHoldIfNeeded),
            );
          todCtr = ctrRecord.ctr;
        }

        // 9. Mint issued ticket state & commit ticket + double-entry LENNON journal + outbox atomically.
        const issued: Minted<IssuedTicketPayload, "issued"> = yield* mintIssuedTicket({
          utn: header.utn,
          reconcileKey: reserved.reconcileKey,
          originCrs,
          destinationCrs,
          totalPence: reserved.totalPence,
          tocAllocations: saleJournal.perToc,
          rars2HoldId,
          todCtr,
          barcode,
        });

        yield* db.transactWithOutbox(function* (tx) {
          yield* tx.exec(
            `INSERT INTO tis_tickets
             (utn, reconcile_key, mandate_id, origin_crs, destination_crs, total_pence, is_return,
              delay_repay_scheme, rars2_hold_id, tod_ctr, barcode_json, allocations_json, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'issued', ?)`,
            [
              issued.utn,
              issued.reconcileKey,
              mandate.mandateId,
              issued.originCrs,
              issued.destinationCrs,
              issued.totalPence,
              quote.isReturnTicket ? 1 : 0,
              quote.delayRepayScheme,
              issued.rars2HoldId,
              issued.todCtr,
              JSON.stringify(issued.barcode),
              JSON.stringify(issued.tocAllocations),
              nowMs,
            ],
          );

          for (const line of saleJournal.lines) {
            yield* tx.exec(
              `INSERT INTO tis_lennon_journal
               (posting_id, batch_id, reconcile_key, entry_kind, toc_code, account, side, amount_pence, utn, created_at)
               VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                line.postingId,
                issued.reconcileKey,
                line.entryKind,
                line.tocCode,
                line.account,
                line.side,
                line.amountPence,
                line.utn,
                nowMs,
              ],
            );
          }

          yield* tx.exec(
            `UPDATE tis_reconcile_keys SET status = 'completed' WHERE reconcile_key = ?`,
            [issued.reconcileKey],
          );

          yield* tx.enqueueOutbox({
            type: "tis.ticket.issued@1",
            payload: {
              utn: issued.utn,
              reconcileKey: issued.reconcileKey,
              originCrs: issued.originCrs,
              destinationCrs: issued.destinationCrs,
              totalPence: issued.totalPence,
            },
          });
        });

        return issued;
      })().pipe(Effect.provide(resolvedPorts));
  }

  issueTicket(
    request: IssueTicketRequest,
    portsLayer?: Layer.Layer<TisPorts>,
  ): Promise<IssuedTicketPayload> {
    return this.runWithTenantCtx(this.issueTicketEffect(request, portsLayer));
  }

  issueTicketRpc(request: IssueTicketRequest): Promise<HeraRpcResult<IssuedTicketPayload>> {
    return this.runWithTenantCtx(
      this.issueTicketEffect(request).pipe(
        Effect.map((value): HeraRpcResult<IssuedTicketPayload> => ({ ok: true, value })),
        Effect.catch((err) => Effect.succeed(toTisRpcFailure(err))),
      ),
    );
  }

  private claimDelayRepayEffect(request: DelayRepayClaimRequest) {
    const db = this.db;
    const isInit = () => this.isInitialized();

    return Hera.fn("TisLedger.claimDelayRepay")(function* () {
        if (!isInit()) {
          return yield* new TisLedgerError({ reason: "ticket_not_found" });
        }
        if (!request.claimReconcileKey) {
          return yield* new TisValidationError({ reason: "claimReconcileKey is required" });
        }
        if (!request.mandate.mandateId || !Number.isSafeInteger(request.mandate.maxPence) || request.mandate.maxPence <= 0) {
          return yield* new TisMandateError({ reason: "verified mandate requires positive integer maxPence" });
        }

        // Idempotent replay by claimReconcileKey.
        const existingClaims = yield* db.query<ClaimRow>(
          `SELECT claim_reconcile_key, utn, band_minutes, delta_pence, cumulative_paid_pence
           FROM tis_delay_repay_claims WHERE claim_reconcile_key = ?`,
          [request.claimReconcileKey],
        );
        const existingClaim = existingClaims[0];
        if (existingClaim) {
          const delta = yield* mintPence(existingClaim.delta_pence);
          const cumulative = yield* mintPence(existingClaim.cumulative_paid_pence);
          return {
            claimReconcileKey: existingClaim.claim_reconcile_key,
            utn: existingClaim.utn,
            eligible: delta > 0,
            bandMinutes: existingClaim.band_minutes as 0 | 15 | 30 | 60 | 120,
            deltaPence: delta,
            cumulativePaidPence: cumulative,
            duplicate: true,
          } satisfies DelayRepayClaimReceipt;
        }

        const ticketRows = yield* db.query<TicketRow>(
          `SELECT utn, reconcile_key, origin_crs, destination_crs, total_pence, is_return,
                  delay_repay_scheme, rars2_hold_id, tod_ctr, barcode_json, allocations_json
           FROM tis_tickets WHERE utn = ?`,
          [request.utn],
        );
        const ticket = ticketRows[0];
        if (!ticket) {
          return yield* new TisLedgerError({ reason: "ticket_not_found" });
        }

        const isReturn = ticket.is_return === 1;
        if (request.legIndex === 1 && !isReturn) {
          return yield* new TisValidationError({ reason: "single ticket has no return leg" });
        }
        const [legOrigin, legDestination] =
          request.legIndex === 0
            ? [ticket.origin_crs, ticket.destination_crs]
            : [ticket.destination_crs, ticket.origin_crs];
        if (
          request.mandate.allowedOriginCrs !== legOrigin ||
          request.mandate.allowedDestinationCrs !== legDestination
        ) {
          return yield* new TisMandateError({ reason: "claim route is not the ticket's route for that leg" });
        }

        const singleLegBase = isReturn ? Math.floor((ticket.total_pence + 1) / 2) : ticket.total_pence;
        const singleLegPence = yield* mintPence(singleLegBase);
        const calc = calculateDelayRepay({
          delayMinutes: request.delayMinutes,
          singleLegPence,
          isReturnTicket: isReturn,
          scheme: ticket.delay_repay_scheme === "dr30" ? "dr30" : "dr15",
        });

        const priorRows = yield* db.query<{ readonly total_paid: number | null; readonly leg_paid: number | null }>(
          `SELECT
             COALESCE(SUM(delta_pence), 0) AS total_paid,
             COALESCE(SUM(CASE WHEN leg_index = ? THEN delta_pence ELSE 0 END), 0) AS leg_paid
           FROM tis_delay_repay_claims WHERE utn = ?`,
          [request.legIndex, ticket.utn],
        );
        const priorTotalPaid = priorRows[0]?.total_paid ?? 0;
        const priorLegPaid = priorRows[0]?.leg_paid ?? 0;

        const maxCapPence = ticket.total_pence;
        let rawDelta: number;
        if (!calc.eligible) {
          rawDelta = 0;
        } else if (calc.bandMinutes === 120) {
          rawDelta = Math.max(0, maxCapPence - priorTotalPaid);
        } else {
          const legRemaining = Math.max(0, calc.refundPence - priorLegPaid);
          const ticketRemaining = Math.max(0, maxCapPence - priorTotalPaid);
          rawDelta = Math.min(legRemaining, ticketRemaining);
        }

        const deltaPence = yield* mintPence(rawDelta);
        const cumulativePaidPence = yield* mintPence(priorTotalPaid + deltaPence);

        if (deltaPence === 0) {
          return {
            claimReconcileKey: request.claimReconcileKey,
            utn: ticket.utn,
            eligible: false,
            bandMinutes: calc.bandMinutes,
            deltaPence,
            cumulativePaidPence,
            duplicate: false,
          } satisfies DelayRepayClaimReceipt;
        }

        if (deltaPence > request.mandate.maxPence) {
          return yield* new TisMandateError({
            reason: `Delay Repay payout ${deltaPence}p exceeds mandate cap ${request.mandate.maxPence}p`,
          });
        }

        const drJournal = yield* buildDelayRepayJournal({
          utn: ticket.utn,
          claimReconcileKey: request.claimReconcileKey,
          delayedToc: request.delayedToc,
          deltaPence,
        });

        const nowMs = yield* Effect.sync(() => Date.now());
        yield* writeReconcileKey(db, {
          reconcileKey: request.claimReconcileKey,
          kind: "delay_repay",
          amountPence: deltaPence,
          payloadJson: JSON.stringify({ utn: ticket.utn, legIndex: request.legIndex, bandMinutes: calc.bandMinutes }),
          createdAtMs: nowMs,
        });

        yield* db.transactWithOutbox(function* (tx) {
          yield* tx.exec(
            `INSERT INTO tis_delay_repay_claims
             (claim_reconcile_key, utn, leg_index, delay_minutes, band_minutes, delta_pence,
              cumulative_paid_pence, delayed_toc, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              request.claimReconcileKey,
              ticket.utn,
              request.legIndex,
              request.delayMinutes,
              calc.bandMinutes,
              deltaPence,
              cumulativePaidPence,
              request.delayedToc,
              nowMs,
            ],
          );

          for (const line of drJournal.lines) {
            yield* tx.exec(
              `INSERT INTO tis_lennon_journal
               (posting_id, batch_id, reconcile_key, entry_kind, toc_code, account, side, amount_pence, utn, created_at)
               VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                line.postingId,
                request.claimReconcileKey,
                line.entryKind,
                line.tocCode,
                line.account,
                line.side,
                line.amountPence,
                line.utn,
                nowMs,
              ],
            );
          }

          yield* tx.exec(
            `UPDATE tis_reconcile_keys SET status = 'completed' WHERE reconcile_key = ?`,
            [request.claimReconcileKey],
          );

          yield* tx.enqueueOutbox({
            type: "tis.delay_repay.settled@1",
            payload: {
              utn: ticket.utn,
              claimReconcileKey: request.claimReconcileKey,
              deltaPence,
              cumulativePaidPence,
              bandMinutes: calc.bandMinutes,
            },
          });
        });

        return {
          claimReconcileKey: request.claimReconcileKey,
          utn: ticket.utn,
          eligible: true,
          bandMinutes: calc.bandMinutes,
          deltaPence,
          cumulativePaidPence,
          duplicate: false,
        } satisfies DelayRepayClaimReceipt;
      })();
  }

  claimDelayRepay(request: DelayRepayClaimRequest): Promise<DelayRepayClaimReceipt> {
    return this.runWithTenantCtx(this.claimDelayRepayEffect(request));
  }

  claimDelayRepayRpc(request: DelayRepayClaimRequest): Promise<HeraRpcResult<DelayRepayClaimReceipt>> {
    return this.runWithTenantCtx(
      this.claimDelayRepayEffect(request).pipe(
        Effect.map((value): HeraRpcResult<DelayRepayClaimReceipt> => ({ ok: true, value })),
        Effect.catch((err) => Effect.succeed(toTisRpcFailure(err))),
      ),
    );
  }

  private processDarwinDelayEventEffect(request: DarwinDelayEventClaimRequest) {
    const db = this.db;
    const isInit = () => this.isInitialized();

    return Hera.fn("TisLedger.processDarwinDelayEvent")(function* () {
      if (!request.eventId || request.eventId.trim().length === 0) {
        return yield* new TisValidationError({ reason: "eventId is required" });
      }
      if (!CRS_CODE_RE.test(request.boardingCrs)) {
        return yield* new TisValidationError({ reason: "boardingCrs must be a 3-letter CRS code" });
      }
      if (request.alightingCrs !== null && !CRS_CODE_RE.test(request.alightingCrs)) {
        return yield* new TisValidationError({ reason: "alightingCrs must be a 3-letter CRS code or null" });
      }
      if (!Number.isSafeInteger(request.delayMinutes) || request.delayMinutes < 0) {
        return yield* new TisValidationError({ reason: "delayMinutes must be a non-negative integer" });
      }

      const zero = yield* mintPence(0);
      if (!isInit()) {
        return {
          eventId: request.eventId,
          boardingCrs: request.boardingCrs,
          alightingCrs: request.alightingCrs,
          delayMinutes: request.delayMinutes,
          matchedTickets: 0,
          settledCount: 0,
          duplicateCount: 0,
          totalDeltaPence: zero,
          receipts: [],
        } satisfies DarwinDelayRepayBatchReceipt;
      }

      const targetDestinations = new Set<string>();
      if (request.alightingCrs !== null) targetDestinations.add(request.alightingCrs);
      for (const crs of request.callingCrs ?? []) {
        if (!CRS_CODE_RE.test(crs)) {
          return yield* new TisValidationError({ reason: "callingCrs entries must be 3-letter CRS codes" });
        }
        targetDestinations.add(crs);
      }

      const originTickets = yield* db.query<TicketRow>(
        `SELECT utn, reconcile_key, origin_crs, destination_crs, total_pence, is_return,
                delay_repay_scheme, rars2_hold_id, tod_ctr, barcode_json, allocations_json
         FROM tis_tickets
         WHERE status = 'issued' AND origin_crs = ?
         ORDER BY created_at ASC, utn ASC`,
        [request.boardingCrs],
      );
      const matchingTickets =
        targetDestinations.size > 0
          ? originTickets.filter((t) => targetDestinations.has(t.destination_crs))
          : originTickets;

      const receipts: DelayRepayClaimReceipt[] = [];
      let settledCount = 0;
      let duplicateCount = 0;
      let totalDeltaPence = zero;

      for (const ticket of matchingTickets) {
        const claimReconcileKey = `${request.eventId}:${ticket.utn}`;

        const existingClaims = yield* db.query<ClaimRow>(
          `SELECT claim_reconcile_key, utn, band_minutes, delta_pence, cumulative_paid_pence
           FROM tis_delay_repay_claims WHERE claim_reconcile_key = ?`,
          [claimReconcileKey],
        );
        const existingClaim = existingClaims[0];
        if (existingClaim) {
          const delta = yield* mintPence(existingClaim.delta_pence);
          const cumulative = yield* mintPence(existingClaim.cumulative_paid_pence);
          duplicateCount += 1;
          receipts.push({
            claimReconcileKey: existingClaim.claim_reconcile_key,
            utn: existingClaim.utn,
            eligible: delta > 0,
            bandMinutes: existingClaim.band_minutes as 0 | 15 | 30 | 60 | 120,
            deltaPence: delta,
            cumulativePaidPence: cumulative,
            duplicate: true,
          });
          continue;
        }

        const isReturn = ticket.is_return === 1;
        const singleLegBase = isReturn ? Math.floor((ticket.total_pence + 1) / 2) : ticket.total_pence;
        const singleLegPence = yield* mintPence(singleLegBase);
        const calc = calculateDelayRepay({
          delayMinutes: request.delayMinutes,
          singleLegPence,
          isReturnTicket: isReturn,
          scheme: ticket.delay_repay_scheme === "dr30" ? "dr30" : "dr15",
        });

        const priorRows = yield* db.query<{ readonly total_paid: number | null; readonly leg_paid: number | null }>(
          `SELECT
             COALESCE(SUM(delta_pence), 0) AS total_paid,
             COALESCE(SUM(CASE WHEN leg_index = 0 THEN delta_pence ELSE 0 END), 0) AS leg_paid
           FROM tis_delay_repay_claims WHERE utn = ?`,
          [ticket.utn],
        );
        const priorTotalPaid = priorRows[0]?.total_paid ?? 0;
        const priorLegPaid = priorRows[0]?.leg_paid ?? 0;

        const maxCapPence = ticket.total_pence;
        let rawDelta: number;
        if (!calc.eligible) {
          rawDelta = 0;
        } else if (calc.bandMinutes === 120) {
          rawDelta = Math.max(0, maxCapPence - priorTotalPaid);
        } else {
          const legRemaining = Math.max(0, calc.refundPence - priorLegPaid);
          const ticketRemaining = Math.max(0, maxCapPence - priorTotalPaid);
          rawDelta = Math.min(legRemaining, ticketRemaining);
        }

        const deltaPence = yield* mintPence(rawDelta);
        const cumulativePaidPence = yield* mintPence(priorTotalPaid + deltaPence);

        if (deltaPence === 0) {
          receipts.push({
            claimReconcileKey,
            utn: ticket.utn,
            eligible: false,
            bandMinutes: calc.bandMinutes,
            deltaPence,
            cumulativePaidPence,
            duplicate: false,
          });
          continue;
        }

        const allocations = JSON.parse(ticket.allocations_json) as readonly TocRevenueAllocation[];
        const fallbackToc = allocations[0]?.tocCode ?? "ZZ";
        const candidateToc = request.delayedToc?.toUpperCase() ?? "";
        const delayedToc = TOC_CODE_RE.test(candidateToc) ? candidateToc : fallbackToc;

        const drJournal = yield* buildDelayRepayJournal({
          utn: ticket.utn,
          claimReconcileKey,
          delayedToc,
          deltaPence,
        });

        const nowMs = yield* Effect.sync(() => Date.now());
        yield* writeReconcileKey(db, {
          reconcileKey: claimReconcileKey,
          kind: "delay_repay",
          amountPence: deltaPence,
          payloadJson: JSON.stringify({
            eventId: request.eventId,
            utn: ticket.utn,
            legIndex: 0,
            bandMinutes: calc.bandMinutes,
          }),
          createdAtMs: nowMs,
        });

        yield* db.transactWithOutbox(function* (tx) {
          yield* tx.exec(
            `INSERT INTO tis_delay_repay_claims
             (claim_reconcile_key, utn, leg_index, delay_minutes, band_minutes, delta_pence,
              cumulative_paid_pence, delayed_toc, created_at)
             VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)`,
            [
              claimReconcileKey,
              ticket.utn,
              request.delayMinutes,
              calc.bandMinutes,
              deltaPence,
              cumulativePaidPence,
              delayedToc,
              nowMs,
            ],
          );

          for (const line of drJournal.lines) {
            yield* tx.exec(
              `INSERT INTO tis_lennon_journal
               (posting_id, batch_id, reconcile_key, entry_kind, toc_code, account, side, amount_pence, utn, created_at)
               VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                line.postingId,
                claimReconcileKey,
                line.entryKind,
                line.tocCode,
                line.account,
                line.side,
                line.amountPence,
                line.utn,
                nowMs,
              ],
            );
          }

          yield* tx.exec(
            `UPDATE tis_reconcile_keys SET status = 'completed' WHERE reconcile_key = ?`,
            [claimReconcileKey],
          );

          yield* tx.enqueueOutbox({
            type: "tis.delay_repay.settled@1",
            payload: {
              eventId: request.eventId,
              utn: ticket.utn,
              claimReconcileKey,
              deltaPence,
              cumulativePaidPence,
              bandMinutes: calc.bandMinutes,
            },
          });
        });

        settledCount += 1;
        totalDeltaPence = addPence(totalDeltaPence, deltaPence);
        receipts.push({
          claimReconcileKey,
          utn: ticket.utn,
          eligible: true,
          bandMinutes: calc.bandMinutes,
          deltaPence,
          cumulativePaidPence,
          duplicate: false,
        });
      }

      return {
        eventId: request.eventId,
        boardingCrs: request.boardingCrs,
        alightingCrs: request.alightingCrs,
        delayMinutes: request.delayMinutes,
        matchedTickets: matchingTickets.length,
        settledCount,
        duplicateCount,
        totalDeltaPence,
        receipts,
      } satisfies DarwinDelayRepayBatchReceipt;
    })();
  }

  processDarwinDelayEvent(request: DarwinDelayEventClaimRequest): Promise<DarwinDelayRepayBatchReceipt> {
    return this.runWithTenantCtx(this.processDarwinDelayEventEffect(request));
  }

  processDarwinDelayEventRpc(
    request: DarwinDelayEventClaimRequest,
  ): Promise<HeraRpcResult<DarwinDelayRepayBatchReceipt>> {
    return this.runWithTenantCtx(
      this.processDarwinDelayEventEffect(request).pipe(
        Effect.map((value): HeraRpcResult<DarwinDelayRepayBatchReceipt> => ({ ok: true, value })),
        Effect.catch((err) => Effect.succeed(toTisRpcFailure(err))),
      ),
    );
  }

  private exportNightlyLennonEffect(
    request: ExportNightlyLennonRequest,
    portsLayer?: Layer.Layer<TisPorts>,
  ) {
    const db = this.db;
    const isInit = () => this.isInitialized();
    const resolvedPorts = this.resolvePortsLayer(portsLayer);

    return Hera.fn("TisLedger.exportNightlyLennon")(function* () {
        if (!isInit()) {
          return yield* new TisLedgerError({ reason: "no_unexported_journal_entries" });
        }

        // 1. Check if this reconcileKey already created a batch (supports crash/timeout recovery!).
        const existingBatches = yield* db.query<BatchRow>(
          `SELECT batch_id, reconcile_key, business_date, status, external_ref
           FROM tis_lennon_batches WHERE reconcile_key = ?`,
          [request.reconcileKey],
        );
        const existingBatch = existingBatches[0];

        let batchId = request.batchId;
        let businessDate = request.businessDate;
        let lines: LennonJournalLine[];

        if (existingBatch) {
          batchId = existingBatch.batch_id;
          businessDate = existingBatch.business_date;
          const rows = yield* db.query<JournalRow>(
            `SELECT posting_id, entry_kind, toc_code, account, side, amount_pence, utn
             FROM tis_lennon_journal WHERE batch_id = ? ORDER BY posting_id ASC`,
            [batchId],
          );
          lines = rows.map((r) => ({
            postingId: r.posting_id,
            entryKind: r.entry_kind === "delay_repay" ? "delay_repay" : "ticket_sale",
            tocCode: r.toc_code,
            account: r.account,
            side: r.side === "debit" ? "debit" : "credit",
            amountPence: r.amount_pence,
            utn: r.utn,
          }));
          if (existingBatch.status === "settled" && existingBatch.external_ref) {
            return yield* formatLennonNightlyExport({
              batchId,
              reconcileKey: request.reconcileKey,
              businessDate,
              externalRef: existingBatch.external_ref,
              lines,
            });
          }
        } else {
          // Freeze all unexported journal lines into this batch atomically.
          const unexportedRows = yield* db.query<JournalRow>(
            `SELECT posting_id, entry_kind, toc_code, account, side, amount_pence, utn
             FROM tis_lennon_journal WHERE batch_id IS NULL ORDER BY posting_id ASC`,
            [],
          );
          if (unexportedRows.length === 0) {
            return yield* new TisLedgerError({ reason: "no_unexported_journal_entries" });
          }
          lines = unexportedRows.map((r) => ({
            postingId: r.posting_id,
            entryKind: r.entry_kind === "delay_repay" ? "delay_repay" : "ticket_sale",
            tocCode: r.toc_code,
            account: r.account,
            side: r.side === "debit" ? "debit" : "credit",
            amountPence: r.amount_pence,
            utn: r.utn,
          }));
        }

        // 2. Mint Minted<ReservedSettlementPayload, "reserved"> through anchored verifier.
        const reserved: Minted<ReservedSettlementPayload, "reserved"> = yield* reserveTicketSettlement({
          batchId,
          reconcileKey: request.reconcileKey,
          businessDate,
          lines,
          mandate: request.mandate,
        });

        // 3. Persist reconcile key + frozen pending batch BEFORE calling executePaymentRail.
        const nowMs = yield* Effect.sync(() => Date.now());
        yield* writeReconcileKey(db, {
          reconcileKey: reserved.reconcileKey,
          kind: "lennon_export",
          amountPence: reserved.totalPence,
          payloadJson: JSON.stringify({ batchId: reserved.batchId, businessDate: reserved.businessDate }),
          createdAtMs: nowMs,
        });

        if (!existingBatch) {
          yield* db.transactSync(function* (tx) {
            yield* tx.exec(
              `INSERT INTO tis_lennon_batches
               (batch_id, reconcile_key, business_date, total_debit_pence, total_credit_pence,
                line_count, status, external_ref, exported_at)
               VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, NULL)`,
              [
                reserved.batchId,
                reserved.reconcileKey,
                reserved.businessDate,
                reserved.totalPence,
                reserved.totalPence,
                reserved.lines.length,
              ],
            );
            for (const line of reserved.lines) {
              yield* tx.exec(
                `UPDATE tis_lennon_journal SET batch_id = ? WHERE posting_id = ? AND batch_id IS NULL`,
                [reserved.batchId, line.postingId],
              );
            }
          });
        }

        // 4. Move money / export nightly settlement batch ONLY with Minted reserved value.
        const settled = yield* executePaymentRail(reserved);

        // 5. Mark batch settled and emit outbox event atomically.
        yield* db.transactWithOutbox(function* (tx) {
          yield* tx.exec(
            `UPDATE tis_lennon_batches SET status = 'settled', external_ref = ?, exported_at = ?
             WHERE batch_id = ?`,
            [settled.externalRef, nowMs, reserved.batchId],
          );
          yield* tx.exec(
            `UPDATE tis_reconcile_keys SET status = 'completed' WHERE reconcile_key = ?`,
            [reserved.reconcileKey],
          );
          yield* tx.enqueueOutbox({
            type: "tis.lennon.batch_settled@1",
            payload: {
              batchId: reserved.batchId,
              reconcileKey: reserved.reconcileKey,
              externalRef: settled.externalRef,
              totalDebitPence: settled.totalDebitPence,
              totalCreditPence: settled.totalCreditPence,
            },
          });
        });

        return yield* formatLennonNightlyExport({
          batchId: reserved.batchId,
          reconcileKey: reserved.reconcileKey,
          businessDate: reserved.businessDate,
          externalRef: settled.externalRef,
          lines: reserved.lines,
        });
      })().pipe(Effect.provide(resolvedPorts));
  }

  exportNightlyLennon(
    request: ExportNightlyLennonRequest,
    portsLayer?: Layer.Layer<TisPorts>,
  ): Promise<LennonNightlyExport> {
    return this.runWithTenantCtx(this.exportNightlyLennonEffect(request, portsLayer));
  }

  exportNightlyLennonRpc(
    request: ExportNightlyLennonRequest,
  ): Promise<HeraRpcResult<LennonNightlyExport>> {
    return this.runWithTenantCtx(
      this.exportNightlyLennonEffect(request).pipe(
        Effect.map((value): HeraRpcResult<LennonNightlyExport> => ({ ok: true, value })),
        Effect.catch((err) => Effect.succeed(toTisRpcFailure(err))),
      ),
    );
  }

  getLedgerSummary(): Promise<TisLedgerSummary> {
    const db = this.db;
    const isInit = () => this.isInitialized();

    return this.runWithTenantCtx(
      Hera.fn("TisLedger.getLedgerSummary")(function* () {
        if (!isInit()) {
          return {
            initialized: false,
            ticketCount: 0,
            claimCount: 0,
            settledBatchCount: 0,
            totalDebitPence: 0,
            totalCreditPence: 0,
            balanced: true,
            tocSummaries: [],
          } satisfies TisLedgerSummary;
        }

        const ticketCountRows = yield* db.query<{ readonly cnt: number }>("SELECT COUNT(*) AS cnt FROM tis_tickets", []);
        const claimCountRows = yield* db.query<{ readonly cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM tis_delay_repay_claims",
          [],
        );
        const batchCountRows = yield* db.query<{ readonly cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM tis_lennon_batches WHERE status = 'settled'",
          [],
        );
        const journalRows = yield* db.query<JournalRow>(
          `SELECT posting_id, entry_kind, toc_code, account, side, amount_pence, utn
           FROM tis_lennon_journal ORDER BY posting_id ASC`,
          [],
        );

        let totalDebitPence = 0;
        let totalCreditPence = 0;
        const tocMap = new Map<string, { revenue: number; delayRepay: number }>();

        for (const r of journalRows) {
          if (r.side === "debit") totalDebitPence += r.amount_pence;
          else totalCreditPence += r.amount_pence;
          if (r.account.startsWith("toc:")) {
            const cur = tocMap.get(r.toc_code) ?? { revenue: 0, delayRepay: 0 };
            if (r.entry_kind === "ticket_sale" && r.side === "credit") cur.revenue += r.amount_pence;
            if (r.entry_kind === "delay_repay" && r.side === "debit") cur.delayRepay += r.amount_pence;
            tocMap.set(r.toc_code, cur);
          }
        }

        const tocSummaries: TocSettlementSummary[] = [];
        for (const [tocCode, stat] of [...tocMap.entries()].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
          const rev = yield* mintPence(stat.revenue);
          const dr = yield* mintPence(stat.delayRepay);
          tocSummaries.push({
            tocCode,
            revenueCreditPence: rev,
            delayRepayDebitPence: dr,
            netSettlementPence: rev - dr,
          });
        }

        return {
          initialized: true,
          ticketCount: ticketCountRows[0]?.cnt ?? 0,
          claimCount: claimCountRows[0]?.cnt ?? 0,
          settledBatchCount: batchCountRows[0]?.cnt ?? 0,
          totalDebitPence,
          totalCreditPence,
          balanced: totalDebitPence === totalCreditPence,
          tocSummaries,
        } satisfies TisLedgerSummary;
      })(),
    );
  }
}
