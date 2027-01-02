export type { TwinFaultCode, TwinFaultState, TwinResult } from "./twin-faults.ts";
export * from "./twins.ts";
export * from "./passenger-assist-twin.ts";
export * from "./rars2-twin.ts";
export * from "./delay-repay-dst.ts";
export * from "./lennon-dst.ts";
export * from "./aftercare-dst.ts";
export * from "./recovery-dst.ts";
export * from "./review-alert-dst.ts";

import { AFTERCARE_NEGATIVE_MUTANTS, runAftercareDst } from "./aftercare-dst.ts";
import { DELAY_REPAY_NEGATIVE_MUTANTS, runDelayRepayDst } from "./delay-repay-dst.ts";
import { LENNON_NEGATIVE_MUTANTS, runLennonValueConservationDst } from "./lennon-dst.ts";
import { RARS2_NEGATIVE_MUTANTS, runRars2QuotaDst } from "./rars2-twin.ts";
import { RECOVERY_NEGATIVE_MUTANTS, runRecoveryDst } from "./recovery-dst.ts";
import { REVIEW_ALERT_NEGATIVE_MUTANTS, runReviewAlertDst } from "./review-alert-dst.ts";

export interface RailDstSuiteCatalogEntry {
  readonly id:
    | "rars2-seat-quota-no-oversell"
    | "delay-repay-no-double-payout"
    | "lennon-double-entry-value-conservation"
    | "aftercare-payout-and-seat-conservation"
    | "order-recovery-value-conservation"
    | "review-alert-once-per-event";
  readonly defaultSeeds: number;
  readonly negativeMutants: readonly string[];
}

export const RAIL_DST_SUITE_CATALOG: readonly RailDstSuiteCatalogEntry[] = [
  {
    id: "rars2-seat-quota-no-oversell",
    defaultSeeds: 1_000,
    negativeMutants: RARS2_NEGATIVE_MUTANTS,
  },
  {
    id: "delay-repay-no-double-payout",
    defaultSeeds: 1_000,
    negativeMutants: DELAY_REPAY_NEGATIVE_MUTANTS,
  },
  {
    id: "lennon-double-entry-value-conservation",
    defaultSeeds: 1_000,
    negativeMutants: LENNON_NEGATIVE_MUTANTS,
  },
  {
    id: "aftercare-payout-and-seat-conservation",
    defaultSeeds: 1_000,
    negativeMutants: AFTERCARE_NEGATIVE_MUTANTS,
  },
  {
    id: "order-recovery-value-conservation",
    defaultSeeds: 1_000,
    negativeMutants: RECOVERY_NEGATIVE_MUTANTS,
  },
  {
    id: "review-alert-once-per-event",
    defaultSeeds: 1_000,
    negativeMutants: REVIEW_ALERT_NEGATIVE_MUTANTS,
  },
];

/** Runs all canonical Open GBR DST suites in pure browser-safe JS (default 1,000 seeds each). */
export function runAllRailDstSuites(options?: { readonly startSeed?: number; readonly count?: number }) {
  const startSeed = options?.startSeed ?? 1;
  const count = options?.count ?? 1_000;
  return {
    rars2: runRars2QuotaDst({ startSeed, count }),
    delayRepay: runDelayRepayDst({ startSeed, count }),
    lennon: runLennonValueConservationDst({ startSeed, count }),
    aftercare: runAftercareDst({ startSeed, count }),
    recovery: runRecoveryDst({ startSeed, count }),
    reviewAlert: runReviewAlertDst({ startSeed, count }),
  };
}
