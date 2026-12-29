import * as Schema from "effect/Schema";
import { HeraError, HeraSchema, fn as heraFn } from "@sibylline-labs/hera/core";

/** 3-letter National Rail CRS station code (e.g. PAD, CDF, KGX, EDB). */
export const CrsCode = HeraSchema.brandedId("CrsCode", /^[A-Z]{3}$/);
export type CrsCode = typeof CrsCode.Type;

/** Non-negative integer GBP minor units (pence). Floating-point money is forbidden. */
export type Pence = number & { readonly _brand: "Pence" };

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

/** Reads an unsigned decimal digit string (an RSPS pence field) as `Pence`; `null` for anything else. */
export function parsePenceDigits(digits: string): Pence | null {
  if (!/^\d+$/.test(digits)) return null;
  const amount = Number(digits);
  return Number.isSafeInteger(amount) ? (amount as Pence) : null;
}

export function addPence(a: Pence, b: Pence): Pence {
  return (a + b) as Pence;
}

/** Formats integer pence as GBP using exact string slicing (zero float division). */
export function formatGbp(pence: Pence): string {
  const digits = String(pence).padStart(3, "0");
  return `£${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
