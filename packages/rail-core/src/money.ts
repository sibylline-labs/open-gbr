import * as Schema from "effect/Schema";
import { HeraError, HeraSchema, fn as heraFn } from "@sibylline-labs/hera/core";

/** 3-letter National Rail CRS station code (e.g. PAD, CDF, KGX, EDB). */
export const CrsCode = HeraSchema.brandedId("CrsCode", /^[A-Z]{3}$/);
export type CrsCode = typeof CrsCode.Type;

/** Non-negative integer GBP minor units (pence). Floating-point money is forbidden. */
export type Pence = number & { readonly _brand: "Pence" };

/** Nominal brand marking an amount produced by a validated integer-pence mint or exact operation. */
export type Minted<T> = T & { readonly _minted: "Minted" };

/** Zero pence, minted once for exact integer arithmetic and £0 booking-fee guarantees. */
export const ZERO_PENCE: Minted<Pence> = 0 as Minted<Pence>;

export class InvalidPenceError extends HeraError.define("InvalidPenceError", {
  code: "invalid_request",
  status: 400,
  publicMessage: "Monetary amounts must be non-negative integer pence",
  fields: { value: Schema.Number },
}) {}

export const mintPence = heraFn("RailCore.mintPence")(function* (amount: number) {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    return yield* new InvalidPenceError({ value: amount });
  }
  return amount as Pence;
});

/** Mints a non-negative integer amount as a nominal `Minted<Pence>`. */
export const mintMintedPence = heraFn("RailCore.mintMintedPence")(function* (amount: number) {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    return yield* new InvalidPenceError({ value: amount });
  }
  return amount as Minted<Pence>;
});

/** Reads an unsigned decimal digit string (an RSPS pence field) as `Pence`; `null` for anything else. */
export function parsePenceDigits(digits: string): Pence | null {
  if (!/^\d+$/.test(digits)) return null;
  const amount = Number(digits);
  return Number.isSafeInteger(amount) ? (amount as Pence) : null;
}

export function addPence(a: Pence, b: Pence): Minted<Pence> {
  return (a + b) as Minted<Pence>;
}

/** Saturating integer-pence subtraction (`max(0, a - b)`). */
export function subtractPence(a: Pence, b: Pence): Minted<Pence> {
  return (a > b ? a - b : 0) as Minted<Pence>;
}

/**
 * Applies a discount expressed in tenths of a percent (`permille`, e.g. `334` for 33.4%)
 * using exact integer arithmetic (zero floating point).
 *
 * When `roundDownTo5p` is true (default), follows the RSPS7001 / RDG retail rounding rule:
 * compute the exact retained value without intermediate rounding and floor to the next 5p.
 */
export function applyPermilleDiscount(
  farePence: Pence,
  permille: number,
  roundDownTo5p = true,
): Minted<Pence> {
  const clamped = Math.max(0, Math.min(1000, Math.trunc(permille)));
  const retained = 1000 - clamped;
  if (roundDownTo5p) {
    return (Math.floor((farePence * retained) / 5000) * 5) as Minted<Pence>;
  }
  return Math.floor((farePence * retained) / 1000) as Minted<Pence>;
}

/**
 * Enforces a minimum fare floor in exact integer pence without ever exceeding the original
 * undiscounted adult fare.
 */
export function clampMinimumFare(
  discountedPence: Minted<Pence>,
  originalPence: Pence,
  minimumPence: Pence,
): Minted<Pence> {
  const cap = minimumPence < originalPence ? minimumPence : originalPence;
  return (discountedPence < cap ? cap : discountedPence) as Minted<Pence>;
}

/** Formats integer pence as GBP using exact string slicing (zero float division). */
export function formatGbp(pence: Pence): string {
  const digits = String(pence).padStart(3, "0");
  return `£${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
