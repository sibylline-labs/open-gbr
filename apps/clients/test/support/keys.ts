/** Keys and JWTs, as an app or its platform would make them. */
const encode = (value: string | Uint8Array): string => Buffer.from(value).toString("base64url");

const CURVE = { name: "ECDSA", namedCurve: "P-256" };
const RSA = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };

export interface TestKey {
  readonly jwk: Readonly<Record<string, string>>;
  readonly pkcs8: string;
  /** Signs `claims` as they are given. `header` can say something else than the truth. */
  readonly sign: (claims: object, header?: object) => Promise<string>;
}

export async function makeKey(kid: string, alg: "ES256" | "RS256" = "ES256"): Promise<TestKey> {
  const pair = (await crypto.subtle.generateKey(alg === "ES256" ? CURVE : RSA, true, ["sign", "verify"])) as CryptoKeyPair;
  const { kty, crv, x, y, n, e } = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, string>;
  const members = alg === "ES256" ? { kty, crv, x, y, kid } : { kty, n, e, kid, alg, use: "sig", x5t: "not read" };
  return {
    jwk: members as Record<string, string>,
    pkcs8: Buffer.from((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer).toString("hex"),
    sign: async (claims, header = {}) => {
      const signed = `${encode(JSON.stringify({ alg, kid, typ: "JWT", ...header }))}.${encode(JSON.stringify(claims))}`;
      const how = alg === "ES256" ? { name: "ECDSA", hash: "SHA-256" } : RSA;
      return `${signed}.${encode(new Uint8Array(await crypto.subtle.sign(how, pair.privateKey, Buffer.from(signed))))}`;
    },
  };
}

export const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/** What a JWT says, unchecked. */
export const read = (jwt: string): Record<string, any> => JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString());

export const s256 = async (verifier: string): Promise<string> =>
  encode(new Uint8Array(await crypto.subtle.digest("SHA-256", Buffer.from(verifier))));
