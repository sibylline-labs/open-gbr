/** The public keys an app signs in with. */
import type { PublicJwk } from "./contract.ts";

const ES256 = { name: "ECDSA", namedCurve: "P-256" };

export async function base64UrlSha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return btoa(String.fromCharCode(...digest)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** RFC 7638: the SHA-256 of the key's own members, in this order. */
const thumbprint = ({ crv, kty, x, y }: PublicJwk) => base64UrlSha256(JSON.stringify({ crv, kty, x, y }));

/** The keys, each with a name, or null when one is not a point on the curve or two are alike. */
export async function usableKeys(keys: readonly PublicJwk[]): Promise<readonly PublicJwk[] | null> {
  try {
    const named = await Promise.all(
      keys.map(async (key) => {
        await crypto.subtle.importKey("jwk", { ...key }, ES256, false, ["verify"]);
        return { ...key, kid: key.kid ?? (await thumbprint(key)) };
      }),
    );
    const distinct = (of: (key: PublicJwk) => string | undefined) => new Set(named.map(of)).size === named.length;
    return distinct(({ kid }) => kid) && distinct(({ x, y }) => `${x}.${y}`) ? named : null;
  } catch {
    return null;
  }
}
