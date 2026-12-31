/**
 * `open-gbr-accounts`: who a passenger is, and the vault that holds their data. It has one entrypoint, which only the
 * gateway's service binding reaches, and answers 404 to any HTTP request.
 *
 * Every prototype method of an entrypoint is callable over its binding, so helpers are module functions.
 */
import { Hera, type HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { WorkerEntrypoint } from "cloudflare:workers";
import {
  type AccountsBinding,
  ConsentRecord,
  EmailStart,
  EmailVerify,
  PasskeyAssertion,
  PasskeyEnrolment,
  PasskeyRegistration,
  Presented,
  TicketImportRequest,
} from "./contract.ts";
import { type AccountsEnv, SERVICE } from "./env.ts";
import { vault } from "./namer.ts";
import { answer, answerBare } from "./rpc.ts";
import * as signIn from "./sign-in.ts";

export { CeremonyDO } from "./ceremony-do.ts";
export { IdentityDO } from "./identity-do.ts";
export { PassengerVaultDO } from "./vault-do.ts";

type Input<K extends keyof AccountsBinding> = AccountsBinding[K] extends (
  input: infer I,
  meta?: HeraRpcInvokeMeta,
) => unknown
  ? I
  : never;

/** `srn:door:open-gbr-accounts/passenger`. */
export class AccountsEntrypoint extends WorkerEntrypoint<AccountsEnv> implements AccountsBinding {
  signInMethods(meta?: HeraRpcInvokeMeta) {
    return answerBare("signInMethods", () => signIn.signInMethods(this.env), meta);
  }
  startEmail(input: Input<"startEmail">, meta?: HeraRpcInvokeMeta) {
    return answer("startEmail", EmailStart, input, (body) => signIn.startEmail(this.env, body), meta);
  }
  verifyEmail(input: Input<"verifyEmail">, meta?: HeraRpcInvokeMeta) {
    return answer("verifyEmail", EmailVerify, input, (body) => signIn.verifyEmail(this.env, body), meta);
  }
  startPasskeyRegister(meta?: HeraRpcInvokeMeta) {
    return answerBare("startPasskeyRegister", () => signIn.startPasskeyRegister(this.env), meta);
  }
  finishPasskeyRegister(input: Input<"finishPasskeyRegister">, meta?: HeraRpcInvokeMeta) {
    return answer("finishPasskeyRegister", PasskeyRegistration, input, (body) =>
      signIn.finishPasskeyRegister(this.env, body), meta);
  }
  startPasskeySignIn(meta?: HeraRpcInvokeMeta) {
    return answerBare("startPasskeySignIn", () => signIn.startPasskeySignIn(this.env), meta);
  }
  verifyPasskeySignIn(input: Input<"verifyPasskeySignIn">, meta?: HeraRpcInvokeMeta) {
    return answer("verifyPasskeySignIn", PasskeyAssertion, input, (body) =>
      signIn.verifyPasskeySignIn(this.env, body), meta);
  }
  startPasskeyEnrolment(input: Input<"startPasskeyEnrolment">, meta?: HeraRpcInvokeMeta) {
    return answer("startPasskeyEnrolment", Presented, input, (presented) =>
      signIn.startPasskeyEnrolment(this.env, presented), meta);
  }
  finishPasskeyEnrolment(input: Input<"finishPasskeyEnrolment">, meta?: HeraRpcInvokeMeta) {
    return answer("finishPasskeyEnrolment", PasskeyEnrolment, input, (body) =>
      signIn.finishPasskeyEnrolment(this.env, body), meta);
  }
  signOut(input: Input<"signOut">, meta?: HeraRpcInvokeMeta) {
    return answer("signOut", Presented, input, ({ userId, credentialHash: hash }) =>
      vault(this.env, userId).signOut({ hash }), meta);
  }
  account(input: Input<"account">, meta?: HeraRpcInvokeMeta) {
    return answer("account", Presented, input, ({ userId, credentialHash: hash }) =>
      vault(this.env, userId).account({ hash }), meta);
  }
  recordConsent(input: Input<"recordConsent">, meta?: HeraRpcInvokeMeta) {
    return answer("recordConsent", ConsentRecord, input, ({ presented, change }) =>
      vault(this.env, presented.userId).recordConsent({ hash: presented.credentialHash, change }), meta);
  }
  consents(input: Input<"consents">, meta?: HeraRpcInvokeMeta) {
    return answer("consents", Presented, input, ({ userId, credentialHash: hash }) =>
      vault(this.env, userId).consents({ hash }), meta);
  }
  tickets(input: Input<"tickets">, meta?: HeraRpcInvokeMeta) {
    return answer("tickets", Presented, input, ({ userId, credentialHash: hash }) =>
      vault(this.env, userId).tickets({ hash }), meta);
  }
  importTickets(input: Input<"importTickets">, meta?: HeraRpcInvokeMeta) {
    return answer("importTickets", TicketImportRequest, input, ({ presented, import: batch }) =>
      vault(this.env, presented.userId).saveTickets({ hash: presented.credentialHash, tickets: batch.tickets }), meta);
  }
  passkeySigners(input: Input<"passkeySigners">, meta?: HeraRpcInvokeMeta) {
    return answer("passkeySigners", Presented, input, ({ userId, credentialHash: hash }) =>
      vault(this.env, userId).passkeySigners({ hash }), meta);
  }
  deleteAccount(input: Input<"deleteAccount">, meta?: HeraRpcInvokeMeta) {
    return answer("deleteAccount", Presented, input, ({ userId, credentialHash: hash }) =>
      vault(this.env, userId).erase({ hash }), meta);
  }
}

export default Hera.worker({ fetch: () => new Response(null, { status: 404 }) }, { service: SERVICE });
