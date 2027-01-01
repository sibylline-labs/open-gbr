/** Random values and the keyed hash of an emailed code or a network. No state. */
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { UserId } from "./contract.ts";
import { setting } from "./env.ts";

const MIN_PEPPER_LENGTH = 32;
const CODES = 1_000_000;
/** The largest multiple of `CODES` under 2^32. A draw at or above it would favour the low codes. */
const DRAW_LIMIT = Math.floor(2 ** 32 / CODES) * CODES;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const encoder = new TextEncoder();
const base64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

/** 256 random bits as 43 base64url characters. */
export const randomSecret = (): string => base64Url(crypto.getRandomValues(new Uint8Array(32)));

/** A user's id as the WebAuthn user handle. */
export const userHandle = (userId: UserId): string => base64Url(encoder.encode(userId));

/** A uniform 6-digit code. */
export function drawCode(): string {
  const [draw = DRAW_LIMIT] = crypto.getRandomValues(new Uint32Array(1));
  return draw < DRAW_LIMIT ? String(draw % CODES).padStart(6, "0") : drawCode();
}

/** A fresh user id: a ULID, 48 bits of milliseconds then 80 random bits. */
export function mintUserId(now: number): UserId {
  let time = "";
  for (let rest = now; time.length < 10; rest = Math.floor(rest / 32)) time = CROCKFORD.charAt(rest % 32) + time;
  const random = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => CROCKFORD.charAt(byte % 32));
  return HeraSchema.decodeSync(UserId, time + random.join(""));
}

export function usablePepper(pepper: string | undefined): string | null {
  const value = setting(pepper);
  return value !== null && value.length >= MIN_PEPPER_LENGTH ? value : null;
}

/** HMAC-SHA-256 of a code or a network. `subject` is the object's name, so one code sent to two addresses has two hashes. */
export async function keyedHash(pepper: string, subject: string, text: string): Promise<string> {
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("raw", encoder.encode(pepper), algorithm, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${subject}:${text}`)));
  return Array.from(mac, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
