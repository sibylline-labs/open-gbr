import { makeDstRandom } from "@sibylline-labs/hera/dst";

/**
 * Pure browser-safe deterministic Rail Twins (`RARS2`, `RCS`, `ToD`, `RSP` test signer, `LENNON`).
 *
 * Imports zero `node:*`, `cloudflare:*`, or `effect` runtime modules so the same twins back
 * both `apps/tis` (`FinancialWorker`) tests/dev mode and browser-based DST Seed Labs.
 */

export interface TocWeightShare {
  readonly tocCode: string;
  readonly weight: number;
}

export interface TocRevenueAllocation {
  readonly tocCode: string;
  readonly pence: number;
}

/**
 * Splits `totalFarePence` across train operating companies (TOCs) in exact integer pence
 * using largest-remainder apportionment (`BigInt` arithmetic, zero floating-point drift).
 * Ties break deterministically by `tocCode` ascending, then index ascending.
 */
export function allocateMultiTocRevenuePence(
  totalFarePence: number,
  shares: readonly TocWeightShare[],
): readonly TocRevenueAllocation[] {
  if (!Number.isSafeInteger(totalFarePence) || totalFarePence < 0) {
    throw new RangeError(`totalFarePence must be a non-negative safe integer, got ${String(totalFarePence)}`);
  }
  if (shares.length === 0) {
    throw new RangeError("shares must contain at least one TOC allocation weight");
  }

  let totalWeight = 0n;
  for (const share of shares) {
    if (!/^[A-Z0-9]{2}$/.test(share.tocCode)) {
      throw new RangeError(`invalid 2-char TOC code: ${share.tocCode}`);
    }
    if (!Number.isSafeInteger(share.weight) || share.weight <= 0) {
      throw new RangeError(`weight for TOC ${share.tocCode} must be a positive safe integer`);
    }
    totalWeight += BigInt(share.weight);
  }

  const totalBig = BigInt(totalFarePence);
  const buckets = shares.map((share, index) => {
    const numerator = totalBig * BigInt(share.weight);
    const floor = Number(numerator / totalWeight);
    const remainder = numerator % totalWeight;
    return { index, tocCode: share.tocCode, floor, remainder };
  });

  const floorSum = buckets.reduce((acc, b) => acc + b.floor, 0);
  const leftover = totalFarePence - floorSum;

  const ranked = buckets.toSorted((a, b) => {
    if (a.remainder !== b.remainder) return a.remainder > b.remainder ? -1 : 1;
    if (a.tocCode !== b.tocCode) return a.tocCode < b.tocCode ? -1 : 1;
    return a.index - b.index;
  });

  const bonus = new Set<number>();
  for (let i = 0; i < leftover; i++) {
    const pick = ranked[i];
    if (pick) bonus.add(pick.index);
  }

  return buckets.map((b) => ({
    tocCode: b.tocCode,
    pence: b.floor + (bonus.has(b.index) ? 1 : 0),
  }));
}

export type TwinFaultCode =
  | "timeout_after_mutation"
  | "transient_unavailable"
  | "quota_exhausted"
  | "channel_revoked";

export interface TwinFaultState {
  timeoutAfterMutation: boolean;
  transientUnavailable: boolean;
  quotaExhausted: boolean;
  channelRevoked: boolean;
  nextOneShotFault: TwinFaultCode | null;
}

function makeFaultState(initial?: Partial<Omit<TwinFaultState, "nextOneShotFault">>): TwinFaultState {
  return {
    timeoutAfterMutation: initial?.timeoutAfterMutation ?? false,
    transientUnavailable: initial?.transientUnavailable ?? false,
    quotaExhausted: initial?.quotaExhausted ?? false,
    channelRevoked: initial?.channelRevoked ?? false,
    nextOneShotFault: null,
  };
}

function consumeOneShotFault(state: TwinFaultState, match: TwinFaultCode): boolean {
  if (state.nextOneShotFault === match) {
    state.nextOneShotFault = null;
    return true;
  }
  return false;
}

export type TwinResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: string; readonly retryable: boolean; readonly message: string };

// ---------------------------------------------------------------------------
// 1. RARS2 Seat Quota Twin
// ---------------------------------------------------------------------------

export interface Rars2Hold {
  readonly holdId: string;
  readonly trainKey: string;
  readonly seats: number;
  readonly active: boolean;
}

export interface Rars2ReserveInput {
  readonly holdId: string;
  readonly trainKey: string;
  readonly seats: number;
}

export interface Rars2ReserveOutcome {
  readonly holdId: string;
  readonly trainKey: string;
  readonly seats: number;
  readonly remaining: number;
  readonly duplicate: boolean;
}

export interface Rars2Twin {
  reserve(input: Rars2ReserveInput): TwinResult<Rars2ReserveOutcome>;
  release(holdId: string): TwinResult<{ readonly holdId: string; readonly released: boolean; readonly remaining: number }>;
  getHold(holdId: string): Rars2Hold | null;
  allocatedSeats(trainKey: string): number;
  activeHolds(): readonly Rars2Hold[];
  setFault(fault: Partial<Omit<TwinFaultState, "nextOneShotFault">>): void;
  failNextCall(code: TwinFaultCode): void;
  resetFaults(): void;
}

export function createRars2Twin(options?: {
  readonly defaultCapacity?: number;
  readonly capacities?: Readonly<Record<string, number>>;
  readonly faults?: Partial<Omit<TwinFaultState, "nextOneShotFault">>;
}): Rars2Twin {
  const defaultCapacity = options?.defaultCapacity ?? 32;
  const capacities = new Map<string, number>(Object.entries(options?.capacities ?? {}));
  const usedByTrain = new Map<string, number>();
  const holds = new Map<string, Rars2Hold>();
  const faultState = makeFaultState(options?.faults);

  const capacityOf = (trainKey: string): number => capacities.get(trainKey) ?? defaultCapacity;

  return {
    reserve(input) {
      if (faultState.transientUnavailable || consumeOneShotFault(faultState, "transient_unavailable")) {
        return { ok: false, code: "rars2_unavailable", retryable: true, message: "RARS2 reservation host temporarily unavailable" };
      }
      if (!Number.isSafeInteger(input.seats) || input.seats <= 0) {
        return { ok: false, code: "invalid_seat_count", retryable: false, message: "Seat count must be a positive safe integer" };
      }
      const cap = capacityOf(input.trainKey);
      const existing = holds.get(input.holdId);
      const used = usedByTrain.get(input.trainKey) ?? 0;

      // A released hold is gone: reserving its id again takes seats afresh.
      if (existing?.active) {
        return {
          ok: true,
          value: {
            holdId: existing.holdId,
            trainKey: existing.trainKey,
            seats: existing.seats,
            remaining: cap - (usedByTrain.get(existing.trainKey) ?? 0),
            duplicate: true,
          },
        };
      }

      if (faultState.quotaExhausted || consumeOneShotFault(faultState, "quota_exhausted") || used + input.seats > cap) {
        return { ok: false, code: "quota_exhausted", retryable: false, message: "RARS2 seat quota exhausted for requested bucket" };
      }

      const nextUsed = used + input.seats;
      usedByTrain.set(input.trainKey, nextUsed);
      holds.set(input.holdId, {
        holdId: input.holdId,
        trainKey: input.trainKey,
        seats: input.seats,
        active: true,
      });

      if (faultState.timeoutAfterMutation || consumeOneShotFault(faultState, "timeout_after_mutation")) {
        return {
          ok: false,
          code: "timeout_after_mutation",
          retryable: true,
          message: "RARS2 timed out after committing seat hold",
        };
      }

      return {
        ok: true,
        value: {
          holdId: input.holdId,
          trainKey: input.trainKey,
          seats: input.seats,
          remaining: cap - nextUsed,
          duplicate: false,
        },
      };
    },

    release(holdId) {
      if (faultState.transientUnavailable || consumeOneShotFault(faultState, "transient_unavailable")) {
        return { ok: false, code: "rars2_unavailable", retryable: true, message: "RARS2 reservation host temporarily unavailable" };
      }
      const existing = holds.get(holdId);
      if (!existing) {
        return { ok: true, value: { holdId, released: false, remaining: defaultCapacity } };
      }
      const cap = capacityOf(existing.trainKey);
      const used = usedByTrain.get(existing.trainKey) ?? 0;
      if (!existing.active) {
        return { ok: true, value: { holdId, released: false, remaining: cap - used } };
      }
      const nextUsed = used - existing.seats;
      usedByTrain.set(existing.trainKey, nextUsed);
      holds.set(holdId, { ...existing, active: false });
      return { ok: true, value: { holdId, released: true, remaining: cap - nextUsed } };
    },

    getHold(holdId) {
      return holds.get(holdId) ?? null;
    },

    allocatedSeats(trainKey) {
      return usedByTrain.get(trainKey) ?? 0;
    },

    activeHolds() {
      return [...holds.values()].filter((h) => h.active);
    },

    setFault(patch) {
      Object.assign(faultState, patch);
    },

    failNextCall(code) {
      faultState.nextOneShotFault = code;
    },

    resetFaults() {
      faultState.timeoutAfterMutation = false;
      faultState.transientUnavailable = false;
      faultState.quotaExhausted = false;
      faultState.channelRevoked = false;
      faultState.nextOneShotFault = null;
    },
  };
}

// ---------------------------------------------------------------------------
// 2. RCS (RSPS2001) Retailer Control Service Twin
// ---------------------------------------------------------------------------

export type FulfilmentMethod = "eticket" | "tod" | "smartcard";

export interface RcsCheckInput {
  readonly originCrs: string;
  readonly destinationCrs: string;
  readonly ticketType: string;
  readonly fulfilmentMethod: FulfilmentMethod;
  readonly retailerId: string;
}

export interface RcsCheckOutcome {
  readonly permitted: boolean;
  readonly fulfilmentMethod: FulfilmentMethod;
  readonly ruleRef: string;
  readonly reason?: string;
}

export interface RcsTwin {
  checkFulfilment(input: RcsCheckInput): TwinResult<RcsCheckOutcome>;
  setFault(fault: Partial<Omit<TwinFaultState, "nextOneShotFault">>): void;
  failNextCall(code: TwinFaultCode): void;
  resetFaults(): void;
}

export function createRcsTwin(options?: {
  readonly disallowedFlows?: ReadonlySet<string>;
  readonly faults?: Partial<Omit<TwinFaultState, "nextOneShotFault">>;
}): RcsTwin {
  const disallowed = options?.disallowedFlows ?? new Set<string>();
  const faultState = makeFaultState(options?.faults);

  return {
    checkFulfilment(input) {
      if (faultState.transientUnavailable || consumeOneShotFault(faultState, "transient_unavailable")) {
        return { ok: false, code: "rcs_unavailable", retryable: true, message: "RCS fulfilment service temporarily unavailable" };
      }
      if (faultState.channelRevoked || consumeOneShotFault(faultState, "channel_revoked")) {
        return {
          ok: true,
          value: {
            permitted: false,
            fulfilmentMethod: input.fulfilmentMethod,
            ruleRef: "RSPS2001:channel-revoked",
            reason: `Retailer ${input.retailerId} channel revoked for ${input.fulfilmentMethod}`,
          },
        };
      }
      const flowKey = `${input.originCrs}->${input.destinationCrs}:${input.ticketType}:${input.fulfilmentMethod}`;
      if (disallowed.has(flowKey)) {
        return {
          ok: true,
          value: {
            permitted: false,
            fulfilmentMethod: input.fulfilmentMethod,
            ruleRef: `RSPS2001:blocked:${flowKey}`,
            reason: "Flow disallowed under RSPS2001 fulfilment matrix",
          },
        };
      }
      return {
        ok: true,
        value: {
          permitted: true,
          fulfilmentMethod: input.fulfilmentMethod,
          ruleRef: `RSPS2001:${input.ticketType}:${input.fulfilmentMethod}`,
        },
      };
    },

    setFault(patch) {
      Object.assign(faultState, patch);
    },

    failNextCall(code) {
      faultState.nextOneShotFault = code;
    },

    resetFaults() {
      faultState.timeoutAfterMutation = false;
      faultState.transientUnavailable = false;
      faultState.quotaExhausted = false;
      faultState.channelRevoked = false;
      faultState.nextOneShotFault = null;
    },
  };
}

// ---------------------------------------------------------------------------
// 3. ToD (Ticket on Departure / CTR) Twin
// ---------------------------------------------------------------------------

const CTR_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export interface TodRecord {
  readonly reconcileKey: string;
  readonly ctr: string;
  readonly utn: string;
  readonly originCrs: string;
  readonly destinationCrs: string;
  readonly farePence: number;
  readonly status: "issued" | "cancelled";
}

export interface TodIssueInput {
  readonly reconcileKey: string;
  readonly utn: string;
  readonly originCrs: string;
  readonly destinationCrs: string;
  readonly farePence: number;
}

export interface TodTwin {
  issueCtr(input: TodIssueInput): TwinResult<TodRecord & { readonly duplicate: boolean }>;
  cancelCtr(reconcileKey: string): TwinResult<TodRecord>;
  lookupCtr(reconcileKey: string): TodRecord | null;
  setFault(fault: Partial<Omit<TwinFaultState, "nextOneShotFault">>): void;
  failNextCall(code: TwinFaultCode): void;
  resetFaults(): void;
}

function deriveDeterministicCtr(seed: number, reconcileKey: string): string {
  let hash = (seed ^ 0x811c9dc5) >>> 0;
  for (let i = 0; i < reconcileKey.length; i++) {
    hash ^= reconcileKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const rng = makeDstRandom(hash === 0 ? 1 : hash);
  let ctr = "";
  for (let i = 0; i < 8; i++) {
    ctr += CTR_ALPHABET[rng.int(0, CTR_ALPHABET.length - 1)]!;
  }
  return ctr;
}

export function createTodTwin(options?: {
  readonly seed?: number;
  readonly faults?: Partial<Omit<TwinFaultState, "nextOneShotFault">>;
}): TodTwin {
  const seed = options?.seed ?? 2026069;
  const records = new Map<string, TodRecord>();
  const faultState = makeFaultState(options?.faults);

  return {
    issueCtr(input) {
      if (faultState.transientUnavailable || consumeOneShotFault(faultState, "transient_unavailable")) {
        return { ok: false, code: "tod_unavailable", retryable: true, message: "ToD CTR host temporarily unavailable" };
      }
      const existing = records.get(input.reconcileKey);
      // A cancelled reference is gone: asking for it again issues it afresh.
      if (existing?.status === "issued") {
        return { ok: true, value: { ...existing, duplicate: true } };
      }
      const record: TodRecord = {
        reconcileKey: input.reconcileKey,
        ctr: deriveDeterministicCtr(seed, input.reconcileKey),
        utn: input.utn,
        originCrs: input.originCrs,
        destinationCrs: input.destinationCrs,
        farePence: input.farePence,
        status: "issued",
      };
      records.set(input.reconcileKey, record);

      if (faultState.timeoutAfterMutation || consumeOneShotFault(faultState, "timeout_after_mutation")) {
        return { ok: false, code: "timeout_after_mutation", retryable: true, message: "ToD timed out after issuing CTR" };
      }

      return { ok: true, value: { ...record, duplicate: false } };
    },

    cancelCtr(reconcileKey) {
      if (faultState.transientUnavailable || consumeOneShotFault(faultState, "transient_unavailable")) {
        return { ok: false, code: "tod_unavailable", retryable: true, message: "ToD CTR host temporarily unavailable" };
      }
      const existing = records.get(reconcileKey);
      if (!existing) {
        return { ok: false, code: "ctr_not_found", retryable: false, message: "CTR reconcile key not found" };
      }
      const cancelled: TodRecord = { ...existing, status: "cancelled" };
      records.set(reconcileKey, cancelled);
      return { ok: true, value: cancelled };
    },

    lookupCtr(reconcileKey) {
      return records.get(reconcileKey) ?? null;
    },

    setFault(patch) {
      Object.assign(faultState, patch);
    },

    failNextCall(code) {
      faultState.nextOneShotFault = code;
    },

    resetFaults() {
      faultState.timeoutAfterMutation = false;
      faultState.transientUnavailable = false;
      faultState.quotaExhausted = false;
      faultState.channelRevoked = false;
      faultState.nextOneShotFault = null;
    },
  };
}

// ---------------------------------------------------------------------------
// 4. RSP RSPS3001 Test-Key Signing Twin (ALWAYS watermarked TEST / UNACCREDITED)
// ---------------------------------------------------------------------------

export const TEST_RSP_ISSUING_SYSTEM_ID = "ZZ" as const;
export const TEST_RSP_WATERMARK = "TEST / UNACCREDITED ISSUER" as const;

export interface RspSignInput {
  readonly utn: string;
  readonly issuingSystemId: string;
  readonly originCrs: string;
  readonly destinationCrs: string;
  readonly farePence: number;
  readonly validDate: string;
  readonly travelClass?: "standard" | "first";
  /** 3-character fares feed ticket code, such as `SOS`. */
  readonly ticketCode?: string;
}

export interface RspSignedBarcode {
  readonly barcodeType: "06";
  readonly utn: string;
  readonly issuingSystemId: typeof TEST_RSP_ISSUING_SYSTEM_ID;
  readonly keyId: string;
  readonly signatureHex: string;
  readonly payload: string;
  readonly unaccreditedTestWatermark: typeof TEST_RSP_WATERMARK;
}

export type HotlistReason = "refunded" | "exchanged";

export interface RspSigningTwin {
  signType06(input: RspSignInput): TwinResult<RspSignedBarcode>;
  /** Stops a UTN ever scanning again. Repeating it changes nothing and keeps the first reason. */
  hotlistBarcode(utn: string, reason: HotlistReason): TwinResult<{ readonly utn: string; readonly duplicate: boolean }>;
  isHotlisted(utn: string): boolean;
  setFault(fault: Partial<Omit<TwinFaultState, "nextOneShotFault">>): void;
  failNextCall(code: TwinFaultCode): void;
  resetFaults(): void;
}

function deterministicTestDigestHex(keyId: string, payload: string): string {
  // Deterministic 128-bit (32-hex) pure-JS unaccredited test MAC (never valid at rail barriers).
  const lanes = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b];
  const combined = `${keyId}|${TEST_RSP_WATERMARK}|${payload}`;
  for (let i = 0; i < combined.length; i++) {
    const ch = combined.charCodeAt(i);
    for (let l = 0; l < 4; l++) {
      let h = (lanes[l]! ^ (ch + l * 31 + i)) >>> 0;
      h = Math.imul(h, 0x01000193) >>> 0;
      h = ((h << 7) | (h >>> 25)) >>> 0;
      lanes[l] = h;
    }
  }
  return lanes.map((v) => v.toString(16).padStart(8, "0")).join("");
}

export function createRspSigningTwin(options?: {
  readonly keyId?: string;
  readonly faults?: Partial<Omit<TwinFaultState, "nextOneShotFault">>;
}): RspSigningTwin {
  const keyId = options?.keyId ?? "zz-test-key-01";
  const hotlist = new Map<string, HotlistReason>();
  const faultState = makeFaultState(options?.faults);

  return {
    signType06(input) {
      if (faultState.transientUnavailable || consumeOneShotFault(faultState, "transient_unavailable")) {
        return { ok: false, code: "rsp_signing_unavailable", retryable: true, message: "RSP signing service temporarily unavailable" };
      }
      if (input.issuingSystemId !== TEST_RSP_ISSUING_SYSTEM_ID || !input.utn.startsWith(TEST_RSP_ISSUING_SYSTEM_ID)) {
        return {
          ok: false,
          code: "unaccredited_issuer_mismatch",
          retryable: false,
          message: "Unaccredited test signer refuses any IssuingSystemID other than ZZ",
        };
      }
      if (!Number.isSafeInteger(input.farePence) || input.farePence < 0) {
        return { ok: false, code: "invalid_fare_pence", retryable: false, message: "Fare must be non-negative integer pence" };
      }
      const payload = `06|${input.utn}|${input.originCrs}|${input.destinationCrs}|${input.farePence}|${input.validDate}|${TEST_RSP_WATERMARK}`;
      return {
        ok: true,
        value: {
          barcodeType: "06",
          utn: input.utn,
          issuingSystemId: TEST_RSP_ISSUING_SYSTEM_ID,
          keyId,
          signatureHex: deterministicTestDigestHex(keyId, payload),
          payload,
          unaccreditedTestWatermark: TEST_RSP_WATERMARK,
        },
      };
    },

    hotlistBarcode(utn, reason) {
      if (faultState.transientUnavailable || consumeOneShotFault(faultState, "transient_unavailable")) {
        return { ok: false, code: "rsp_signing_unavailable", retryable: true, message: "RSP hotlist service temporarily unavailable" };
      }
      const duplicate = hotlist.has(utn);
      if (!duplicate) hotlist.set(utn, reason);
      if (faultState.timeoutAfterMutation || consumeOneShotFault(faultState, "timeout_after_mutation")) {
        return { ok: false, code: "timeout_after_mutation", retryable: true, message: "RSP timed out after hotlisting the barcode" };
      }
      return { ok: true, value: { utn, duplicate } };
    },

    isHotlisted(utn) {
      return hotlist.has(utn);
    },

    setFault(patch) {
      Object.assign(faultState, patch);
    },

    failNextCall(code) {
      faultState.nextOneShotFault = code;
    },

    resetFaults() {
      faultState.timeoutAfterMutation = false;
      faultState.transientUnavailable = false;
      faultState.quotaExhausted = false;
      faultState.channelRevoked = false;
      faultState.nextOneShotFault = null;
    },
  };
}

// ---------------------------------------------------------------------------
// 5. LENNON Nightly Settlement Clearinghouse Twin
// ---------------------------------------------------------------------------

export type LedgerSide = "debit" | "credit";

export const LENNON_ENTRY_KINDS = [
  "ticket_sale",
  "delay_repay",
  "ticket_refund",
  "refund_admin_fee",
  "ticket_exchange",
] as const;
export type LennonEntryKind = (typeof LENNON_ENTRY_KINDS)[number];

export interface LennonJournalLine {
  readonly postingId: string;
  readonly account: string;
  readonly tocCode: string;
  readonly side: LedgerSide;
  readonly amountPence: number;
  readonly utn: string;
  readonly entryKind: LennonEntryKind;
}

export interface LennonBatchSubmitInput {
  readonly batchId: string;
  readonly reconcileKey: string;
  readonly businessDate: string;
  readonly lines: readonly LennonJournalLine[];
}

export interface LennonSettledBatch {
  readonly batchId: string;
  readonly reconcileKey: string;
  readonly businessDate: string;
  readonly externalRef: string;
  readonly totalDebitPence: number;
  readonly totalCreditPence: number;
  readonly lineCount: number;
  readonly lines: readonly LennonJournalLine[];
}

export interface LennonTwin {
  submitBatch(input: LennonBatchSubmitInput): TwinResult<LennonSettledBatch & { readonly duplicate: boolean }>;
  findBatchByReconcileKey(reconcileKey: string): LennonSettledBatch | null;
  settledBatches(): readonly LennonSettledBatch[];
  accountNetBalances(): Readonly<Record<string, number>>;
  totalDebitPence(): number;
  totalCreditPence(): number;
  setFault(fault: Partial<Omit<TwinFaultState, "nextOneShotFault">>): void;
  failNextCall(code: TwinFaultCode): void;
  resetFaults(): void;
}

export function createLennonTwin(options?: {
  readonly faults?: Partial<Omit<TwinFaultState, "nextOneShotFault">>;
}): LennonTwin {
  const byReconcileKey = new Map<string, LennonSettledBatch>();
  const faultState = makeFaultState(options?.faults);
  let seq = 0;

  return {
    submitBatch(input) {
      if (faultState.transientUnavailable || consumeOneShotFault(faultState, "transient_unavailable")) {
        return { ok: false, code: "lennon_unavailable", retryable: true, message: "LENNON clearinghouse temporarily unavailable" };
      }

      const existing = byReconcileKey.get(input.reconcileKey);
      if (existing) {
        return { ok: true, value: { ...existing, duplicate: true } };
      }

      if (input.lines.length === 0) {
        return { ok: false, code: "empty_settlement_batch", retryable: false, message: "LENNON settlement batch must contain at least one posting line" };
      }

      let debits = 0;
      let credits = 0;
      for (const line of input.lines) {
        if (!Number.isSafeInteger(line.amountPence) || line.amountPence <= 0) {
          return { ok: false, code: "invalid_minor_unit_amount", retryable: false, message: "LENNON posting amount must be a positive safe integer in pence" };
        }
        if (line.side === "debit") debits += line.amountPence;
        else credits += line.amountPence;
      }

      if (debits !== credits) {
        return {
          ok: false,
          code: "unbalanced_double_entry_batch",
          retryable: false,
          message: `LENNON batch out of balance: debits=${debits}p != credits=${credits}p`,
        };
      }

      seq += 1;
      const settled: LennonSettledBatch = {
        batchId: input.batchId,
        reconcileKey: input.reconcileKey,
        businessDate: input.businessDate,
        externalRef: `LENNON-${input.businessDate.replaceAll("-", "")}-${String(seq).padStart(6, "0")}`,
        totalDebitPence: debits,
        totalCreditPence: credits,
        lineCount: input.lines.length,
        lines: [...input.lines],
      };
      byReconcileKey.set(input.reconcileKey, settled);

      if (faultState.timeoutAfterMutation || consumeOneShotFault(faultState, "timeout_after_mutation")) {
        return {
          ok: false,
          code: "timeout_after_mutation",
          retryable: true,
          message: "LENNON timed out after settling nightly batch",
        };
      }

      return { ok: true, value: { ...settled, duplicate: false } };
    },

    findBatchByReconcileKey(reconcileKey) {
      return byReconcileKey.get(reconcileKey) ?? null;
    },

    settledBatches() {
      return [...byReconcileKey.values()];
    },

    accountNetBalances() {
      const balances: Record<string, number> = {};
      for (const batch of byReconcileKey.values()) {
        for (const line of batch.lines) {
          const prev = balances[line.account] ?? 0;
          balances[line.account] = line.side === "debit" ? prev + line.amountPence : prev - line.amountPence;
        }
      }
      return balances;
    },

    totalDebitPence() {
      let sum = 0;
      for (const batch of byReconcileKey.values()) sum += batch.totalDebitPence;
      return sum;
    },

    totalCreditPence() {
      let sum = 0;
      for (const batch of byReconcileKey.values()) sum += batch.totalCreditPence;
      return sum;
    },

    setFault(patch) {
      Object.assign(faultState, patch);
    },

    failNextCall(code) {
      faultState.nextOneShotFault = code;
    },

    resetFaults() {
      faultState.timeoutAfterMutation = false;
      faultState.transientUnavailable = false;
      faultState.quotaExhausted = false;
      faultState.channelRevoked = false;
      faultState.nextOneShotFault = null;
    },
  };
}

export interface RailTwinSuite {
  readonly rars2: Rars2Twin;
  readonly rcs: RcsTwin;
  readonly tod: TodTwin;
  readonly rspSigning: RspSigningTwin;
  readonly lennon: LennonTwin;
}

export function createRailTwinSuite(options?: {
  readonly defaultRars2Capacity?: number;
  readonly rars2Capacities?: Readonly<Record<string, number>>;
  readonly disallowedRcsFlows?: ReadonlySet<string>;
  readonly todSeed?: number;
  readonly rspKeyId?: string;
}): RailTwinSuite {
  const rars2Opts: Parameters<typeof createRars2Twin>[0] = {
    ...(options?.defaultRars2Capacity !== undefined ? { defaultCapacity: options.defaultRars2Capacity } : {}),
    ...(options?.rars2Capacities !== undefined ? { capacities: options.rars2Capacities } : {}),
  };
  return {
    rars2: createRars2Twin(rars2Opts),
    rcs: createRcsTwin(
      options?.disallowedRcsFlows !== undefined ? { disallowedFlows: options.disallowedRcsFlows } : undefined,
    ),
    tod: createTodTwin(options?.todSeed !== undefined ? { seed: options.todSeed } : undefined),
    rspSigning: createRspSigningTwin(options?.rspKeyId !== undefined ? { keyId: options.rspKeyId } : undefined),
    lennon: createLennonTwin(),
  };
}
