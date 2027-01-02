/**
 * A software passkey. Mandate's authenticator signs assertions; this adds the registration it does not make, with `none`
 * attestation. The Worker's own verifier checks the bytes.
 */
import { createSoftAuthenticator } from "@sibylline-labs/mandate/testing";

export interface Site {
  readonly origin: string;
  readonly rpId: string;
}

const utf8 = new TextEncoder();
const b64u = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");
const point = (value: string): Uint8Array => new Uint8Array(Buffer.from(value, "base64url"));
const concat = (...parts: readonly Uint8Array[]): Uint8Array => new Uint8Array(Buffer.concat(parts));

type Cbor = number | string | Uint8Array | ReadonlyArray<readonly [Cbor, Cbor]>;

/** The CBOR head for `major` and a value under 2^16. */
const head = (major: number, n: number): Uint8Array =>
  n < 24
    ? Uint8Array.of((major << 5) | n)
    : n < 256
      ? Uint8Array.of((major << 5) | 24, n)
      : Uint8Array.of((major << 5) | 25, n >> 8, n & 0xff);

function cbor(value: Cbor): Uint8Array {
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") return concat(head(3, value.length), utf8.encode(value));
  if (value instanceof Uint8Array) return concat(head(2, value.length), value);
  return concat(head(5, value.length), ...value.flatMap(([key, item]) => [cbor(key), cbor(item)]));
}

const FLAGS = 0x01 | 0x04 | 0x40; // user present, user verified, credential attached

/** A passkey with a fresh key pair, under `credentialId` when given: two authenticators can report one id. */
export async function softPasskey(site: Site, credentialId?: string) {
  const rawId = credentialId === undefined ? crypto.getRandomValues(new Uint8Array(16)) : point(credentialId);
  const id = b64u(rawId);
  const authenticator = await createSoftAuthenticator({ ...site, credentialId: id });
  const { x, y } = authenticator.publicKeyJwk;
  return {
    id,
    /** Signs a Mandate, as a page at `at` would ask it to. */
    prove: (request: Parameters<typeof authenticator.signRootProof>[0], at: Site = site) => authenticator.signRootProof(request, at),
    async register(challenge: string, at: Site = site) {
      const rpIdHash = new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(at.rpId)));
      const cose = cbor([[1, 2], [3, -7], [-1, 1], [-2, point(x)], [-3, point(y)]]);
      const authData = concat(
        rpIdHash,
        Uint8Array.of(FLAGS),
        new Uint8Array(4 + 16), // counter 0, no AAGUID
        Uint8Array.of(0, rawId.length),
        rawId,
        cose,
      );
      const client = { type: "webauthn.create", challenge, origin: at.origin, crossOrigin: false };
      return {
        challenge,
        id,
        clientDataJSON: b64u(utf8.encode(JSON.stringify(client))),
        attestationObject: b64u(cbor([["fmt", "none"], ["attStmt", []], ["authData", authData]])),
      };
    },
    async assert(challenge: string, signCount: number, at: Site = site) {
      const signed = await authenticator.signChallenge(challenge, { ...at, signCount });
      const { authenticatorData, clientDataJSON, signature } = signed;
      return { challenge, id, authenticatorData, clientDataJSON, signature };
    },
  };
}
export type SoftPasskey = Awaited<ReturnType<typeof softPasskey>>;
