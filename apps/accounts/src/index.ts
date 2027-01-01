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
  AssistSave,
  CommuteRemoval,
  CommuteSave,
  Consented,
  ConsentRecord,
  DelayRepaySave,
  EmailStartFrom,
  EmailVerifyFrom,
  PasskeyAssertion,
  PasskeyEnrolment,
  PasskeyRegistration,
  PasskeyRemoval,
  PasskeyRename,
  Presented,
  RailcardRemoval,
  RailcardSave,
  TicketImportRequest,
} from "./contract.ts";
import { type AccountsEnv, SERVICE } from "./env.ts";
import { passenger } from "./passenger.ts";
import { answer, answerBare } from "./rpc.ts";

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
    return answerBare("signInMethods", () => passenger(this.env, (door) => door.signInMethods()), meta);
  }
  startEmail(input: Input<"startEmail">, meta?: HeraRpcInvokeMeta) {
    return answer("startEmail", EmailStartFrom, input, (body) =>
      passenger(this.env, (door) => door.startEmail(body)), meta);
  }
  verifyEmail(input: Input<"verifyEmail">, meta?: HeraRpcInvokeMeta) {
    return answer("verifyEmail", EmailVerifyFrom, input, (body) =>
      passenger(this.env, (door) => door.verifyEmail(body)), meta);
  }
  startPasskeyRegister(meta?: HeraRpcInvokeMeta) {
    return answerBare("startPasskeyRegister", () => passenger(this.env, (door) => door.startPasskeyRegister()), meta);
  }
  finishPasskeyRegister(input: Input<"finishPasskeyRegister">, meta?: HeraRpcInvokeMeta) {
    return answer("finishPasskeyRegister", PasskeyRegistration, input, (body) =>
      passenger(this.env, (door) => door.finishPasskeyRegister(body)), meta);
  }
  startPasskeySignIn(meta?: HeraRpcInvokeMeta) {
    return answerBare("startPasskeySignIn", () => passenger(this.env, (door) => door.startPasskeySignIn()), meta);
  }
  verifyPasskeySignIn(input: Input<"verifyPasskeySignIn">, meta?: HeraRpcInvokeMeta) {
    return answer("verifyPasskeySignIn", PasskeyAssertion, input, (body) =>
      passenger(this.env, (door) => door.verifyPasskeySignIn(body)), meta);
  }
  startPasskeyEnrolment(input: Input<"startPasskeyEnrolment">, meta?: HeraRpcInvokeMeta) {
    return answer("startPasskeyEnrolment", Presented, input, (body) =>
      passenger(this.env, (door) => door.startPasskeyEnrolment(body)), meta);
  }
  finishPasskeyEnrolment(input: Input<"finishPasskeyEnrolment">, meta?: HeraRpcInvokeMeta) {
    return answer("finishPasskeyEnrolment", PasskeyEnrolment, input, (body) =>
      passenger(this.env, (door) => door.finishPasskeyEnrolment(body)), meta);
  }
  removePasskey(input: Input<"removePasskey">, meta?: HeraRpcInvokeMeta) {
    return answer("removePasskey", PasskeyRemoval, input, (body) =>
      passenger(this.env, (door) => door.removePasskey(body)), meta);
  }
  renamePasskey(input: Input<"renamePasskey">, meta?: HeraRpcInvokeMeta) {
    return answer("renamePasskey", PasskeyRename, input, (body) =>
      passenger(this.env, (door) => door.renamePasskey(body)), meta);
  }
  signOut(input: Input<"signOut">, meta?: HeraRpcInvokeMeta) {
    return answer("signOut", Presented, input, (body) =>
      passenger(this.env, (door) => door.signOut(body)), meta);
  }
  account(input: Input<"account">, meta?: HeraRpcInvokeMeta) {
    return answer("account", Presented, input, (body) =>
      passenger(this.env, (door) => door.account(body)), meta);
  }
  consentedAccount(input: Input<"consentedAccount">, meta?: HeraRpcInvokeMeta) {
    return answer("consentedAccount", Consented, input, (body) =>
      passenger(this.env, (door) => door.consentedAccount(body)), meta);
  }
  consentedTickets(input: Input<"consentedTickets">, meta?: HeraRpcInvokeMeta) {
    return answer("consentedTickets", Consented, input, (body) =>
      passenger(this.env, (door) => door.consentedTickets(body)), meta);
  }
  recordConsent(input: Input<"recordConsent">, meta?: HeraRpcInvokeMeta) {
    return answer("recordConsent", ConsentRecord, input, (body) =>
      passenger(this.env, (door) => door.recordConsent(body)), meta);
  }
  consents(input: Input<"consents">, meta?: HeraRpcInvokeMeta) {
    return answer("consents", Presented, input, (body) =>
      passenger(this.env, (door) => door.consents(body)), meta);
  }
  tickets(input: Input<"tickets">, meta?: HeraRpcInvokeMeta) {
    return answer("tickets", Presented, input, (body) =>
      passenger(this.env, (door) => door.tickets(body)), meta);
  }
  importTickets(input: Input<"importTickets">, meta?: HeraRpcInvokeMeta) {
    return answer("importTickets", TicketImportRequest, input, (body) =>
      passenger(this.env, (door) => door.importTickets(body)), meta);
  }
  passkeySigners(input: Input<"passkeySigners">, meta?: HeraRpcInvokeMeta) {
    return answer("passkeySigners", Presented, input, (body) =>
      passenger(this.env, (door) => door.passkeySigners(body)), meta);
  }
  railcards(input: Input<"railcards">, meta?: HeraRpcInvokeMeta) {
    return answer("railcards", Presented, input, (body) =>
      passenger(this.env, (door) => door.railcards(body)), meta);
  }
  saveRailcard(input: Input<"saveRailcard">, meta?: HeraRpcInvokeMeta) {
    return answer("saveRailcard", RailcardSave, input, (body) =>
      passenger(this.env, (door) => door.saveRailcard(body)), meta);
  }
  removeRailcard(input: Input<"removeRailcard">, meta?: HeraRpcInvokeMeta) {
    return answer("removeRailcard", RailcardRemoval, input, (body) =>
      passenger(this.env, (door) => door.removeRailcard(body)), meta);
  }
  commutes(input: Input<"commutes">, meta?: HeraRpcInvokeMeta) {
    return answer("commutes", Presented, input, (body) =>
      passenger(this.env, (door) => door.commutes(body)), meta);
  }
  saveCommute(input: Input<"saveCommute">, meta?: HeraRpcInvokeMeta) {
    return answer("saveCommute", CommuteSave, input, (body) =>
      passenger(this.env, (door) => door.saveCommute(body)), meta);
  }
  removeCommute(input: Input<"removeCommute">, meta?: HeraRpcInvokeMeta) {
    return answer("removeCommute", CommuteRemoval, input, (body) =>
      passenger(this.env, (door) => door.removeCommute(body)), meta);
  }
  assistProfile(input: Input<"assistProfile">, meta?: HeraRpcInvokeMeta) {
    return answer("assistProfile", Presented, input, (body) =>
      passenger(this.env, (door) => door.assistProfile(body)), meta);
  }
  saveAssistProfile(input: Input<"saveAssistProfile">, meta?: HeraRpcInvokeMeta) {
    return answer("saveAssistProfile", AssistSave, input, (body) =>
      passenger(this.env, (door) => door.saveAssistProfile(body)), meta);
  }
  delayRepay(input: Input<"delayRepay">, meta?: HeraRpcInvokeMeta) {
    return answer("delayRepay", Presented, input, (body) =>
      passenger(this.env, (door) => door.delayRepay(body)), meta);
  }
  saveDelayRepay(input: Input<"saveDelayRepay">, meta?: HeraRpcInvokeMeta) {
    return answer("saveDelayRepay", DelayRepaySave, input, (body) =>
      passenger(this.env, (door) => door.saveDelayRepay(body)), meta);
  }
  exportAccount(input: Input<"exportAccount">, meta?: HeraRpcInvokeMeta) {
    return answer("exportAccount", Presented, input, (body) =>
      passenger(this.env, (door) => door.exportAccount(body)), meta);
  }
  deleteAccount(input: Input<"deleteAccount">, meta?: HeraRpcInvokeMeta) {
    return answer("deleteAccount", Presented, input, (body) =>
      passenger(this.env, (door) => door.deleteAccount(body)), meta);
  }
}

export default Hera.worker({ fetch: () => new Response(null, { status: 404 }) }, { service: SERVICE });
