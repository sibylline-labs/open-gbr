/** Random values, the keyed hash of an emailed code or a network, and what signs a known browser. No state. */
import { Base64Url, Hex } from "effect/encoding";
import type { UserId } from "./contract.ts";
import { setting } from "./env.ts";

const MIN_PEPPER_LENGTH = 32;
const CODES = 1_000_000;
/** The largest multiple of `CODES` under 2^32. A draw at or above it would favour the low codes. */
const DRAW_LIMIT = Math.floor(2 ** 32 / CODES) * CODES;

const encoder = new TextEncoder();

/** 256 random bits as 43 base64url characters. */
export const randomSecret = (): string => Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));

/** A user's id as the WebAuthn user handle. */
export const userHandle = (userId: UserId): string => Base64Url.encode(encoder.encode(userId));

/** A uniform 6-digit code. */
export function drawCode(): string {
  const [draw = DRAW_LIMIT] = crypto.getRandomValues(new Uint32Array(1));
  return draw < DRAW_LIMIT ? String(draw % CODES).padStart(6, "0") : drawCode();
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
  return Hex.encode(mac);
}

/** Signs what a browser is known by, with a key of its own, so that nothing hashed above can pass for a signature. */
export async function signKnown(pepper: string, address: string, holder: string, until: string): Promise<string> {
  return keyedHash(await keyedHash(pepper, "key", "known-browser-v1"), address, `${holder}:${until}`);
}
