/** Random values and peppered HMAC-SHA-256 hashing for email addresses, codes, and verification tokens. */
import { setting } from "./env.ts";

const MIN_PEPPER_LENGTH = 32;
const CODES = 1_000_000;
/** The largest multiple of `CODES` under 2^32 so no modulo bias favours lower codes. */
const DRAW_LIMIT = Math.floor(2 ** 32 / CODES) * CODES;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const encoder = new TextEncoder();
const base64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

/** 256 random bits as 43 base64url characters. */
export const randomSecret = (): string => base64Url(crypto.getRandomValues(new Uint8Array(32)));

/** A uniform 6-digit numeric verification code. */
export function drawCode(): string {
  const [draw = DRAW_LIMIT] = crypto.getRandomValues(new Uint32Array(1));
  return draw < DRAW_LIMIT ? String(draw % CODES).padStart(6, "0") : drawCode();
}

/** A sortable ULID for public signatory rows. */
export function mintId(now: number): string {
  let time = "";
  for (let rest = now; time.length < 10; rest = Math.floor(rest / 32)) time = CROCKFORD.charAt(rest % 32) + time;
  const random = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => CROCKFORD.charAt(byte % 32));
  return time + random.join("");
}

export function usablePepper(pepper: string | undefined): string | null {
  const value = setting(pepper);
  return value !== null && value.length >= MIN_PEPPER_LENGTH ? value : null;
}

/** Domain-separated HMAC-SHA-256 hex digest using the Worker's pepper. */
export async function hmacHex(pepper: string, domain: string, value: string): Promise<string> {
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("raw", encoder.encode(pepper), algorithm, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${domain}:${value}`)));
  return Array.from(mac, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
