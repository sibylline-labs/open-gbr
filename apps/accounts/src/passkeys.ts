/**
 * WebAuthn verification over `@simplewebauthn/server`.
 *
 * Invariants:
 *  - The relying party and the origin come from config, byte for byte. A blank one is a 503.
 *  - User verification is required, and ES256 is the only algorithm, as `@sibylline-labs/mandate` needs.
 *  - The library refuses by throwing or by answering `verified: false`. Both become one refusal, and only the error's
 *    name is logged: its message repeats the challenge.
 */
import { Hera } from "@sibylline-labs/hera";
import { verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import { Effect } from "effect";
import { AccountsCodes, type PasskeyAssertion, type PasskeyRegistration } from "./contract.ts";
import { type AccountsEnv, setting } from "./env.ts";
import { errorName, log, misconfigured } from "./log.ts";

const ES256 = -7;

export interface RelyingParty {
  readonly rpId: string;
  readonly origin: string;
}

export const relyingParty = Hera.fn("accounts.relyingParty")(function* (env: AccountsEnv) {
  const rpId = setting(env.PASSKEY_RP_ID);
  const origin = setting(env.PASSKEY_ORIGIN);
  if (rpId === null || origin === null) return yield* misconfigured("PASSKEY_RP_ID, PASSKEY_ORIGIN");
  return { rpId, origin };
});

const refuse = (reason: string) =>
  Effect.andThen(
    log.warn("accounts.proof_refused", { proof: "passkey", reason }),
    Effect.fail(AccountsCodes.make("sign_in_refused")),
  );

const attempt = <A>(verify: () => Promise<A>) =>
  Effect.tryPromise({ try: verify, catch: errorName }).pipe(Effect.catch((reason: string) => refuse(reason)));

/** The credential a registration proves, ready to store. */
export const verifyRegistration = Hera.fn("accounts.verifyRegistration")(function* (
  rp: RelyingParty,
  registration: PasskeyRegistration,
) {
  const { id, challenge, clientDataJSON, attestationObject, label } = registration;
  const result = yield* attempt(() =>
    verifyRegistrationResponse({
      response: {
        id,
        rawId: id,
        type: "public-key",
        response: { clientDataJSON, attestationObject },
        clientExtensionResults: {},
      },
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpId,
      requireUserVerification: true,
      supportedAlgorithmIDs: [ES256],
    }),
  );
  if (!result.verified) return yield* refuse("NotVerified");
  const { credential } = result.registrationInfo;
  return {
    id: credential.id,
    publicKey: new Uint8Array(credential.publicKey),
    counter: credential.counter,
    rpId: rp.rpId,
    label: label ?? "Passkey",
  };
});

/** The counter a genuine assertion carries, to store in place of `stored.counter`. */
export const verifyAssertion = Hera.fn("accounts.verifyAssertion")(function* (
  rp: RelyingParty,
  assertion: PasskeyAssertion,
  stored: { readonly publicKey: Uint8Array<ArrayBuffer>; readonly counter: number },
) {
  const { id, challenge, clientDataJSON, authenticatorData, signature } = assertion;
  const result = yield* attempt(() =>
    verifyAuthenticationResponse({
      response: {
        id,
        rawId: id,
        type: "public-key",
        response: { clientDataJSON, authenticatorData, signature },
        clientExtensionResults: {},
      },
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpId,
      requireUserVerification: true,
      credential: { id, publicKey: stored.publicKey, counter: stored.counter },
    }),
  );
  return result.verified ? result.authenticationInfo.newCounter : yield* refuse("NotVerified");
});
