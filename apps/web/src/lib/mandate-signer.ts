/**
 * Signs the Mandate that the gateway asks for before it issues a ticket or pays a claim.
 *
 * `test` signs with a key made in this page and thrown away. It proves nothing about who is there,
 * and is enough only because every ticket here is an unaccredited test ticket. `passkey` asks the
 * device to verify the passenger, as a real shop would.
 */
import {
  base64UrlDecode,
  base64UrlEncode,
  exportPublicJwk,
  generateP256KeyPair,
  isP256PublicJwk,
  MANDATE_OFFLINE_PROOF_VERSION,
  p1363ToDer,
  printScope,
  rootRequestDigest,
  sha256,
  utf8Encode,
  type MandateOfflineProof,
  type MandateOfflineWebAuthn,
  type P256PublicJwk,
} from "@sibylline-labs/mandate";
import type { Pence } from "@open-gbr/rail-core";
import { ApiError } from "./api.ts";
import { fetchSigners } from "./account.ts";

/** `vault` is a passkey on the passenger's account, made for this site. */
export type SignerKind = "test" | "passkey" | "vault";

const LIFETIME_SECONDS = 600;
/** Allows for a device clock a little ahead of the server's. */
const CLOCK_SKEW_SECONDS = 30;
const USER_PRESENT_AND_VERIFIED = 0x05;
const PASSKEY_STORE = "open-gbr:passkey:v1";
const ES256 = -7;

/** Leave to buy tickets on these routes, up to this much for each. */
export const issueScope = (routes: readonly string[], maxPence: Pence): string =>
  printScope({
    domain: "rail",
    action: "ticket_issue",
    params: [
      ["crs_route", [...new Set(routes)].toSorted().join(",")],
      ["max_pence", String(maxPence)],
    ],
  });

const ticketScope = (action: string, utn: string, maxPence: Pence, route?: string): string =>
  printScope({
    domain: "rail",
    action,
    params: [...(route === undefined ? [] : [["crs_route", route] as const]), ["max_pence", String(maxPence)], ["ticket_utn", utn]],
  });

export const claimScope = (utn: string, maxPence: Pence): string => ticketScope("delay_repay", utn, maxPence);

/** Leave to hand one ticket back, for up to this much. */
export const refundScope = (utn: string, maxPence: Pence): string => ticketScope("ticket_refund", utn, maxPence);

/** Leave to move one ticket to another train on its route, paying up to this much. */
export const changeScope = (utn: string, route: string, maxPence: Pence): string => ticketScope("ticket_change", utn, maxPence, route);

interface Signed {
  readonly publicKey: P256PublicJwk;
  readonly webauthn: MandateOfflineWebAuthn;
}

function concat(...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const joined = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}

async function signWithTestKey(challenge: string): Promise<Signed> {
  const { publicKey, privateKey } = await generateP256KeyPair();
  const rpId = window.location.hostname;
  const signCount = new Uint8Array([0, 0, 0, 1]);
  const authenticatorData = concat(await sha256(rpId), new Uint8Array([USER_PRESENT_AND_VERIFIED]), signCount);
  const clientData = utf8Encode(
    JSON.stringify({ type: "webauthn.get", challenge, origin: window.location.origin }),
  );
  const raw = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    concat(authenticatorData, await sha256(clientData)),
  );
  const signature = p1363ToDer(new Uint8Array(raw));
  if (signature === null) throw new Error("The test key produced an unreadable signature");
  return {
    publicKey: await exportPublicJwk(publicKey),
    webauthn: {
      rpId,
      credentialId: base64UrlEncode(crypto.getRandomValues(new Uint8Array(16))),
      authenticatorData: base64UrlEncode(authenticatorData),
      clientDataJSON: base64UrlEncode(clientData),
      signature: base64UrlEncode(signature),
    },
  };
}

interface StoredPasskey {
  readonly credentialId: string;
  readonly publicKey: P256PublicJwk;
}

function readPasskey(): StoredPasskey | null {
  try {
    const saved = JSON.parse(localStorage.getItem(PASSKEY_STORE) ?? "null") as Partial<StoredPasskey> | null;
    return typeof saved?.credentialId === "string" && isP256PublicJwk(saved.publicKey)
      ? { credentialId: saved.credentialId, publicKey: saved.publicKey }
      : null;
  } catch {
    return null;
  }
}

async function createPasskey(): Promise<StoredPasskey> {
  const credential = (await navigator.credentials.create({
    publicKey: {
      rp: { id: window.location.hostname, name: "Open GBR" },
      user: {
        id: crypto.getRandomValues(new Uint8Array(16)),
        name: "open-gbr-test-passenger",
        displayName: "Open GBR test passenger",
      },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: "public-key", alg: ES256 }],
      // Device passkeys are kept by id in localStorage and always named in allowCredentials, so they must not collide with discoverable account sign-in.
      authenticatorSelection: { userVerification: "required", residentKey: "discouraged" },
    },
  })) as PublicKeyCredential | null;
  const spki = (credential?.response as AuthenticatorAttestationResponse | undefined)?.getPublicKey();
  if (!credential || !spki) throw new Error("This device did not create a passkey");
  const key = await crypto.subtle.importKey("spki", spki, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
  const passkey = { credentialId: credential.id, publicKey: await exportPublicJwk(key) };
  try {
    localStorage.setItem(PASSKEY_STORE, JSON.stringify(passkey));
  } catch {
    // Storage blocked: the next purchase makes another passkey.
  }
  return passkey;
}

const encode = (bytes: ArrayBuffer): string => base64UrlEncode(new Uint8Array(bytes));

/** Asks the device to assert with one of `candidates`; `unused` is thrown when none of them was used. */
async function assertWith(
  challenge: string,
  candidates: readonly { readonly id: string; readonly publicKey: P256PublicJwk }[],
  unused: () => Error,
): Promise<Signed> {
  const rpId = window.location.hostname;
  const assertion = (await navigator.credentials.get({
    publicKey: {
      rpId,
      challenge: base64UrlDecode(challenge)!,
      userVerification: "required",
      allowCredentials: candidates.flatMap(({ id }) => {
        const bytes = base64UrlDecode(id);
        return bytes === null ? [] : [{ type: "public-key" as const, id: bytes }];
      }),
    },
  })) as PublicKeyCredential | null;
  const signer = candidates.find(({ id }) => id === assertion?.id);
  if (!assertion || !signer) throw unused();
  const response = assertion.response as AuthenticatorAssertionResponse;
  return {
    publicKey: signer.publicKey,
    webauthn: {
      rpId,
      credentialId: assertion.id,
      authenticatorData: encode(response.authenticatorData),
      clientDataJSON: encode(response.clientDataJSON),
      signature: encode(response.signature),
    },
  };
}

async function signWithPasskey(challenge: string): Promise<Signed> {
  const { credentialId, publicKey } = readPasskey() ?? (await createPasskey());
  return assertWith(challenge, [{ id: credentialId, publicKey }], () => new Error("The passkey was not used"));
}

const vaultUnused = (): ApiError => new ApiError(0, "passkey_unused", "No passkey was used");
const sessionChanged = (): ApiError =>
  new ApiError(0, "session_changed", "Your sign-in changed before this was sent, so nothing happened");

/**
 * Signs with a passkey from the passenger's account. Only a passkey made for this site's own domain is asked for, and
 * the assertion must come from one of them: the gateway holds the proof to the same domain and origin. Nothing goes
 * further once `stillHere` says that the session is over, since whoever holds it now is somebody else.
 */
async function signWithVault(challenge: string, stillHere: () => boolean): Promise<Signed> {
  if (!stillHere()) throw sessionChanged();
  const rpId = window.location.hostname;
  const signers = await fetchSigners();
  if (!stillHere()) throw sessionChanged();
  const here = signers.filter((signer) => signer.rpId === rpId && isP256PublicJwk(signer.publicKey));
  if (here.length === 0) throw new ApiError(0, "no_vault_passkey", "No passkey on this account works on this site");
  const signed = await assertWith(challenge, here, vaultUnused);
  if (!stillHere()) throw sessionChanged();
  return signed;
}

export async function signMandate(
  kind: SignerKind,
  scope: string,
  maxUses: number,
  /** Names the one purchase this is for. The signature covers it. */
  requestId = `req_${crypto.randomUUID().replaceAll("-", "")}`,
  /** Whether the session it is signed in is still the page's. Only `vault` asks. */
  stillHere: () => boolean = () => true,
): Promise<MandateOfflineProof> {
  const now = Math.floor(Date.now() / 1000);
  const request = {
    request_id: requestId,
    iat: now - CLOCK_SKEW_SECONDS,
    exp: now + LIFETIME_SECONDS,
    max_depth: 0,
    max_uses: maxUses,
    scopes: [scope],
    principal: { _tag: "member" as const, member_id: "open_gbr_passenger" },
  };
  const challenge = await rootRequestDigest(request);
  const sign = { test: signWithTestKey, passkey: signWithPasskey, vault: signWithVault }[kind];
  const { publicKey, webauthn } = await sign(challenge, stillHere);
  return {
    version: MANDATE_OFFLINE_PROOF_VERSION,
    root: { request, public_key_jwk: publicKey, webauthn },
    links: [],
  };
}
