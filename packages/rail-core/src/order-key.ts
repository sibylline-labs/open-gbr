import type { CouponType } from "./rsps3001.ts";

/** How much of the proof's digest a key holds: 24 base64url characters, 144 bits, which nobody can guess. */
const DIGEST_CHARS = 24;

/**
 * The key of a sale. The gateway and the page that sends the order both work it out from the signed proof, so a page
 * whose reply was lost still knows what to ask about. The accounts and the operator see it too, so it opens no ticket.
 */
export const saleReconcileKey = ({ chainDigest, crsRoute, farePence, couponType }: {
  readonly chainDigest: string;
  readonly crsRoute: string;
  readonly farePence: number;
  readonly couponType: CouponType;
}): string => `sale:${chainDigest.slice(0, DIGEST_CHARS)}:${crsRoute}:${farePence}:${couponType}`;

const sha256 = async (text: string): Promise<string> => {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return btoa(String.fromCharCode(...digest)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};

/**
 * What collects an order's ticket: only someone with the signed proof can work it out. It takes the whole digest, and
 * the key shows a part, so the key does not give it away. It goes in a request's body, never in an address or a log.
 */
export const orderPickupSecret = ({ chainDigest, reconcileKey }: { readonly chainDigest: string; readonly reconcileKey: string }): Promise<string> =>
  sha256(`open-gbr:order-pickup:v1:${chainDigest}:${reconcileKey}`);

/** All that the ledger keeps of a pickup secret. */
export const orderPickupHash = (pickupSecret: string): Promise<string> => sha256(`open-gbr:order-pickup-hash:v1:${pickupSecret}`);
