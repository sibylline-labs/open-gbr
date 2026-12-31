import { type Pence, ZERO_PENCE, addPence, pence } from "./money.ts";

export type DelayRepayScheme = "dr15" | "dr30";

export interface DelayRepayResult {
  readonly eligible: boolean;
  readonly bandMinutes: 0 | 15 | 30 | 60 | 120;
  readonly percentage: 0 | 25 | 50 | 100;
  readonly refundPence: Pence;
}

/**
 * Computes UK Delay Repay compensation in exact integer pence (rounded up to the passenger's favour).
 * `singleLegPence` is the single-ticket fare (or half of a return fare for a single delayed leg).
 */
export function calculateDelayRepay(input: {
  readonly delayMinutes: number;
  readonly singleLegPence: Pence;
  readonly isReturnTicket: boolean;
  readonly scheme: DelayRepayScheme;
}): DelayRepayResult {
  const { delayMinutes, singleLegPence, isReturnTicket, scheme } = input;
  if (delayMinutes < 15 || (scheme === "dr30" && delayMinutes < 30)) {
    return { eligible: false, bandMinutes: 0, percentage: 0, refundPence: ZERO_PENCE };
  }
  if (delayMinutes >= 120) {
    const base = isReturnTicket ? addPence(singleLegPence, singleLegPence) : singleLegPence;
    return { eligible: true, bandMinutes: 120, percentage: 100, refundPence: base };
  }
  if (delayMinutes >= 60) {
    return { eligible: true, bandMinutes: 60, percentage: 100, refundPence: singleLegPence };
  }
  if (delayMinutes >= 30) {
    return {
      eligible: true,
      bandMinutes: 30,
      percentage: 50,
      refundPence: pence(Math.floor((singleLegPence + 1) / 2)),
    };
  }
  return {
    eligible: true,
    bandMinutes: 15,
    percentage: 25,
    refundPence: pence(Math.floor((singleLegPence + 3) / 4)),
  };
}
