/**
 * The sign-in flows. Each proves an identity, finds or claims its user, then opens a session in that user's vault.
 *
 * Invariants:
 *  - A code or challenge is spent before a session opens, so a proof used twice opens at most one. A failure after that
 *    costs the passenger a restart, never a second session.
 *  - The bearer exists only in the answer. The vault is given its hash.
 */
import { Hera } from "@sibylline-labs/hera";
import { sha256Hex } from "@sibylline-labs/hera/core";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Clock, Effect } from "effect";
import {
  AccountsCodes,
  type EmailStartFrom,
  type EmailStarted,
  type EmailVerifyFrom,
  type PasskeyAssertion,
  type PasskeyEnrolment,
  type PasskeyRegistration,
  type Presented,
  type SignInMethods,
  UserId,
  formatBearer,
  offerKnown,
} from "./contract.ts";
import { type AccountsEnv, setting } from "./env.ts";
import { log, misconfigured } from "./log.ts";
import { codeRoute, sendCode } from "./mail.ts";
import { ceremony, identity, vault } from "./namer.ts";
import { relyingParty, verifyRegistration } from "./passkeys.ts";
import { randomSecret, usablePepper, userHandle } from "./secrets.ts";

const identityOf = (...args: Parameters<typeof identity>) => Effect.promise(() => identity(...args));
const newUserId = Effect.map(Clock.currentTimeMillis, (now) => UserId.make(HeraSchema.mintUlid(now)));

const mintBearer = (userId: UserId) =>
  Effect.promise(async () => {
    const credential = formatBearer(userId, randomSecret());
    return { credential, hash: await sha256Hex(credential) };
  });

const signedIn = (userId: UserId, credential: string, expiresAt: number) => ({
  userId,
  credential,
  expiresAt: new Date(expiresAt).toISOString(),
});

/** What a sign-in page may offer. It names no setting. */
export const signInMethods = (env: AccountsEnv, mailer: SendEmail | undefined) =>
  Effect.succeed({
    passkey: setting(env.PASSKEY_RP_ID) !== null && setting(env.PASSKEY_ORIGIN) !== null,
    email: codeRoute(env, mailer) !== null && usablePepper(env.OTP_PEPPER) !== null,
  } satisfies SignInMethods);

/** Sends a code. The answer is the same whether or not the address has an account. */
export const startEmail = Hera.fn("accounts.startEmail")(function* (
  env: AccountsEnv,
  mailer: SendEmail | undefined,
  { email, network = "", known }: typeof EmailStartFrom.Type,
) {
  const route = codeRoute(env, mailer);
  if (route === null) return yield* misconfigured("EMAIL_FROM");
  const address = yield* identityOf(env, "email", email);
  const { id, code } = yield* offerKnown(known, (offered) => address.issueCode({ network, ...offered }));
  if (route.via === "caller") return { sent: true, attempt: id, devCode: code } satisfies EmailStarted;
  yield* sendCode(route.mailer, route.from, email, code).pipe(
    Effect.catch((name: string) =>
      Effect.gen(function* () {
        yield* log.error("accounts.email_failed", { error_name: name });
        yield* address.withdrawCode({ id });
        return yield* AccountsCodes.make("unavailable");
      }),
    ),
  );
  return { sent: true, attempt: id } satisfies EmailStarted;
});

/**
 * An account erased between the claim and the open would come back to life here with nothing pointing at it. The address
 * is let go before the vault is emptied, so reading its owner again after the open catches that, and erases it. If this
 * call dies first, the vault finds out by itself.
 */
export const verifyEmail = Hera.fn("accounts.verifyEmail")(function* (
  env: AccountsEnv,
  { email, code, attempt, network = "" }: typeof EmailVerifyFrom.Type,
) {
  const address = yield* identityOf(env, "email", email);
  yield* address.redeemCode({ code, network, ...(attempt === undefined ? {} : { attempt }) });
  const userId = yield* address.claim({ userId: yield* newUserId });
  const { credential, hash } = yield* mintBearer(userId);
  const { expiresAt } = yield* vault(env, userId).openWithEmail({ hash, email });
  if ((yield* address.owner()) !== userId) {
    yield* vault(env, userId).erase({ hash });
    return yield* AccountsCodes.make("sign_in_refused");
  }
  // The passenger is in by now. Without this they only lose the codes kept for a known browser.
  const known = yield* address.knownBrowser({ userId }).pipe(Effect.catch(() => Effect.succeed(null)));
  return { ...signedIn(userId, credential, expiresAt), ...(known === null ? {} : { known }) };
});

/** The id of an account that exists only once a passkey made for this challenge comes back. */
export const startPasskeyRegister = Hera.fn("accounts.startPasskeyRegister")(function* (env: AccountsEnv) {
  const { rpId } = yield* relyingParty(env);
  const userId = yield* newUserId;
  const challenge = randomSecret();
  yield* ceremony(env, challenge).open({ purpose: "sign_up", userId });
  return { challenge, rpId, userHandle: userHandle(userId), excludeCredentials: [] };
});

export const finishPasskeyRegister = Hera.fn("accounts.finishPasskeyRegister")(function* (
  env: AccountsEnv,
  registration: PasskeyRegistration,
) {
  const rp = yield* relyingParty(env);
  const { userId } = yield* ceremony(env, registration.challenge).redeem({ purpose: "sign_up" });
  if (userId === null) return yield* AccountsCodes.make("sign_in_refused");
  const passkey = yield* verifyRegistration(rp, registration);
  const pointer = yield* identityOf(env, "passkey", passkey.id);
  if ((yield* pointer.claim({ userId })) !== userId) return yield* AccountsCodes.make("sign_in_refused");
  const { credential, hash } = yield* mintBearer(userId);
  const { expiresAt } = yield* vault(env, userId).openWithNewPasskey({ hash, passkey });
  return signedIn(userId, credential, expiresAt);
});

export const startPasskeySignIn = Hera.fn("accounts.startPasskeySignIn")(function* (env: AccountsEnv) {
  const { rpId } = yield* relyingParty(env);
  const challenge = randomSecret();
  yield* ceremony(env, challenge).open({ purpose: "sign_in" });
  return { challenge, rpId };
});

export const verifyPasskeySignIn = Hera.fn("accounts.verifyPasskeySignIn")(function* (
  env: AccountsEnv,
  assertion: PasskeyAssertion,
) {
  const { matched } = yield* ceremony(env, assertion.challenge).redeem({ purpose: "sign_in" });
  if (!matched) return yield* AccountsCodes.make("sign_in_refused");
  const pointer = yield* identityOf(env, "passkey", assertion.id);
  const userId = yield* pointer.owner();
  if (userId === null) return yield* AccountsCodes.make("sign_in_refused");
  const { credential, hash } = yield* mintBearer(userId);
  const { expiresAt } = yield* vault(env, userId).openWithPasskey({ hash, assertion });
  return signedIn(userId, credential, expiresAt);
});

export const startPasskeyEnrolment = Hera.fn("accounts.startPasskeyEnrolment")(function* (
  env: AccountsEnv,
  { userId, credentialHash: hash }: Presented,
) {
  const { rpId } = yield* relyingParty(env);
  const excludeCredentials = yield* vault(env, userId).passkeyRoom({ hash });
  const challenge = randomSecret();
  yield* ceremony(env, challenge).open({ purpose: "enrolment", userId });
  return { challenge, rpId, userHandle: userHandle(userId), excludeCredentials };
});

/**
 * The vault checks the session and its room before the credential id is claimed, so a refused caller claims nothing. A
 * claim the vault then refuses is left alone, since another enrolment may be using it: the identity lets go of it by
 * itself when the vault turns out not to hold it.
 *
 * The same passkey may have been removed a moment ago, and the release of it may land after the claim. The vault refuses
 * it until that release has been answered, so a second claim, made once the vault holds it, is one no release can undo.
 */
export const finishPasskeyEnrolment = Hera.fn("accounts.finishPasskeyEnrolment")(function* (
  env: AccountsEnv,
  { presented, registration }: typeof PasskeyEnrolment.Type,
) {
  const { userId, credentialHash: hash } = presented;
  const rp = yield* relyingParty(env);
  const own = vault(env, userId);
  const held = yield* own.passkeyRoom({ hash });
  const { matched } = yield* ceremony(env, registration.challenge).redeem({ purpose: "enrolment", userId });
  if (!matched) return yield* AccountsCodes.make("sign_in_refused");
  const passkey = yield* verifyRegistration(rp, registration);
  if (held.includes(passkey.id)) return yield* AccountsCodes.make("already_linked");
  const pointer = yield* identityOf(env, "passkey", passkey.id);
  if ((yield* pointer.claim({ userId })) !== userId) return yield* AccountsCodes.make("already_linked");
  const added = yield* own.addPasskey({ hash, passkey });
  if ((yield* pointer.claim({ userId })) !== userId) {
    // A vault from before the fence has no `createdAt` to give, and refuses a fence it does not know: ask again with the id alone.
    const createdAt: number | undefined = added.createdAt;
    const fence = createdAt === undefined ? { id: passkey.id } : { id: passkey.id, createdAt, publicKey: passkey.publicKey };
    yield* own
      .dropPasskey(fence)
      .pipe(Effect.catch((error) => (error.code === "invalid_rpc_input" ? own.dropPasskey({ id: passkey.id }) : Effect.fail(error))));
    return yield* AccountsCodes.make("already_linked");
  }
  return { enrolled: added.enrolled };
});
