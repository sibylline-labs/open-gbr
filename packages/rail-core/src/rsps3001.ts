/**
 * RSPS3001 (v03-00) Type 06 eTicket header & Unique eTicket Number (UTN) primitives.
 * Test-key / unaccredited reference only — NEVER valid at National Rail barriers.
 */

export const TEST_ISSUING_SYSTEM_ID = "ZZ" as const;

export type CouponType = "single" | "season" | "outward" | "return";

export interface Rsps3001Header {
  readonly barcodeType: "06";
  readonly utn: string;
  readonly issuingSystemId: string;
  readonly couponType: CouponType;
  readonly unaccreditedTestWatermark: "TEST / UNACCREDITED ISSUER";
}

const UTN_SEQ_RE = /^[A-Z0-9]{9}$/;

export function buildTestRsps3001Header(input: {
  readonly sequence9: string;
  readonly couponType: CouponType;
}): Rsps3001Header {
  const seq = input.sequence9.toUpperCase();
  if (!UTN_SEQ_RE.test(seq)) {
    throw new RangeError("RSPS3001 UTN sequence must be exactly 9 alphanumeric characters");
  }
  return {
    barcodeType: "06",
    utn: `${TEST_ISSUING_SYSTEM_ID}${seq}`,
    issuingSystemId: TEST_ISSUING_SYSTEM_ID,
    couponType: input.couponType,
    unaccreditedTestWatermark: "TEST / UNACCREDITED ISSUER",
  };
}
