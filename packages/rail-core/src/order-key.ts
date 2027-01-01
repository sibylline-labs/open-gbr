import type { CouponType } from "./rsps3001.ts";

/** How much of the proof's digest a key holds: 24 base64url characters, 144 bits, which nobody can guess. */
const DIGEST_CHARS = 24;

/**
 * The key of a sale. The gateway and the page that sends the order both work it out from the signed proof, so a page
 * whose reply was lost still knows what to ask about. Whoever holds it may read the order, so it is never shown.
 */
export const saleReconcileKey = ({ chainDigest, crsRoute, farePence, couponType }: {
  readonly chainDigest: string;
  readonly crsRoute: string;
  readonly farePence: number;
  readonly couponType: CouponType;
}): string => `sale:${chainDigest.slice(0, DIGEST_CHARS)}:${crsRoute}:${farePence}:${couponType}`;
