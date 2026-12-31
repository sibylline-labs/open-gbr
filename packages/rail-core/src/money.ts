import * as Schema from "effect/Schema";
import { HeraError, HeraSchema, fn as heraFn } from "@sibylline-labs/hera/core";

/** 3-letter National Rail CRS station code (e.g. PAD, CDF, KGX, EDB). */
export const CrsCode = HeraSchema.brandedId("CrsCode", /^[A-Z]{3}$/u).annotate({
  description: "A station's three-letter CRS code, such as PAD",
});
export type CrsCode = typeof CrsCode.Type;

/** Non-negative integer GBP minor units (pence). Floating-point money is forbidden. */
export type Pence = number & { readonly _brand: "Pence" };

export class InvalidPenceError extends HeraError.define("InvalidPenceError", {
  code: "invalid_request",
  status: 400,
  publicMessage: "Monetary amounts must be non-negative integer pence",
  fields: { value: Schema.Number },
}) {}

/** True for a non-negative safe integer, the only values that may be `Pence`. */
export function isPence(amount: unknown): amount is Pence {
  return typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0;
}

/** Synchronous `Pence` constructor for constants and exact arithmetic; throws `InvalidPenceError`. */
export function pence(amount: number): Pence {
  if (!isPence(amount)) throw new InvalidPenceError({ value: amount });
  return amount;
}

/** Zero pence, for exact integer arithmetic and £0 booking-fee guarantees. */
export const ZERO_PENCE: Pence = pence(0);

export const mintPence = heraFn("RailCore.mintPence")(function* (amount: number) {
  if (!isPence(amount)) {
    return yield* new InvalidPenceError({ value: amount });
  }
  return amount;
});

/** Reads an unsigned decimal digit string (an RSPS pence field) as `Pence`; `null` for anything else. */
export function parsePenceDigits(digits: string): Pence | null {
  if (!/^\d+$/.test(digits)) return null;
  const amount = Number(digits);
  return isPence(amount) ? amount : null;
}

export function addPence(a: Pence, b: Pence): Pence {
  return pence(a + b);
}

/** Saturating integer-pence subtraction (`max(0, a - b)`). */
export function subtractPence(a: Pence, b: Pence): Pence {
  return pence(a > b ? a - b : 0);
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
): Pence {
  const clamped = Math.max(0, Math.min(1000, Math.trunc(permille)));
  const retained = 1000 - clamped;
  if (roundDownTo5p) {
    return pence(Math.floor((farePence * retained) / 5000) * 5);
  }
  return pence(Math.floor((farePence * retained) / 1000));
}

/**
 * Enforces a minimum fare floor in exact integer pence without ever exceeding the original
 * undiscounted adult fare.
 */
export function clampMinimumFare(
  discountedPence: Pence,
  originalPence: Pence,
  minimumPence: Pence,
): Pence {
  const cap = minimumPence < originalPence ? minimumPence : originalPence;
  return discountedPence < cap ? cap : discountedPence;
}

/** Formats integer pence as GBP using exact string slicing (zero float division). */
export function formatGbp(amount: Pence): string {
  const digits = String(amount).padStart(3, "0");
  return `£${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
