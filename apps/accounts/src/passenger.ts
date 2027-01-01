/** The Worker's one door, wired from `pragma.ts`: what a caller admitted at `passenger` may ask for. */
import { Hera } from "@sibylline-labs/hera";
import { Effect } from "effect";
import service from "../pragma.ts";
import type {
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
import type { AccountsEnv } from "./env.ts";
import { vault } from "./namer.ts";
import * as signIn from "./sign-in.ts";

const operations = (env: AccountsEnv, mailer: SendEmail | undefined) => ({
  signInMethods: () => signIn.signInMethods(env, mailer),
  startEmail: (body: typeof EmailStartFrom.Type) => signIn.startEmail(env, mailer, body),
  verifyEmail: (body: typeof EmailVerifyFrom.Type) => signIn.verifyEmail(env, body),
  startPasskeyRegister: () => signIn.startPasskeyRegister(env),
  finishPasskeyRegister: (body: typeof PasskeyRegistration.Type) => signIn.finishPasskeyRegister(env, body),
  startPasskeySignIn: () => signIn.startPasskeySignIn(env),
  verifyPasskeySignIn: (body: typeof PasskeyAssertion.Type) => signIn.verifyPasskeySignIn(env, body),
  startPasskeyEnrolment: (presented: typeof Presented.Type) => signIn.startPasskeyEnrolment(env, presented),
  finishPasskeyEnrolment: (body: typeof PasskeyEnrolment.Type) => signIn.finishPasskeyEnrolment(env, body),
  removePasskey: ({ presented, id }: typeof PasskeyRemoval.Type) =>
    vault(env, presented.userId).removePasskey({ hash: presented.credentialHash, id }),
  renamePasskey: ({ presented, id, label }: typeof PasskeyRename.Type) =>
    vault(env, presented.userId).renamePasskey({ hash: presented.credentialHash, id, label }),
  signOut: ({ userId, credentialHash: hash }: typeof Presented.Type) => vault(env, userId).signOut({ hash }),
  account: ({ userId, credentialHash: hash }: typeof Presented.Type) => vault(env, userId).account({ hash }),
  consentedAccount: ({ userId }: typeof Consented.Type) => vault(env, userId).consentedAccount({}),
  consentedTickets: ({ userId }: typeof Consented.Type) => vault(env, userId).consentedTickets({}),
  recordConsent: ({ presented, change }: typeof ConsentRecord.Type) =>
    vault(env, presented.userId).recordConsent({ hash: presented.credentialHash, change }),
  consents: ({ userId, credentialHash: hash }: typeof Presented.Type) => vault(env, userId).consents({ hash }),
  tickets: ({ userId, credentialHash: hash }: typeof Presented.Type) => vault(env, userId).tickets({ hash }),
  importTickets: ({ presented, import: batch }: typeof TicketImportRequest.Type) =>
    vault(env, presented.userId).saveTickets({ hash: presented.credentialHash, tickets: batch.tickets }),
  passkeySigners: ({ userId, credentialHash: hash }: typeof Presented.Type) =>
    vault(env, userId).passkeySigners({ hash }),
  railcards: ({ userId, credentialHash: hash }: typeof Presented.Type) => vault(env, userId).railcards({ hash }),
  saveRailcard: ({ presented, railcard }: typeof RailcardSave.Type) =>
    vault(env, presented.userId).saveRailcard({ hash: presented.credentialHash, railcard }),
  removeRailcard: ({ presented, code }: typeof RailcardRemoval.Type) =>
    vault(env, presented.userId).removeRailcard({ hash: presented.credentialHash, code }),
  commutes: ({ userId, credentialHash: hash }: typeof Presented.Type) => vault(env, userId).commutes({ hash }),
  saveCommute: ({ presented, commute }: typeof CommuteSave.Type) =>
    vault(env, presented.userId).saveCommute({ hash: presented.credentialHash, commute }),
  removeCommute: ({ presented, id }: typeof CommuteRemoval.Type) =>
    vault(env, presented.userId).removeCommute({ hash: presented.credentialHash, id }),
  assistProfile: ({ userId, credentialHash: hash }: typeof Presented.Type) => vault(env, userId).assistProfile({ hash }),
  saveAssistProfile: ({ presented, profile }: typeof AssistSave.Type) =>
    vault(env, presented.userId).saveAssistProfile({ hash: presented.credentialHash, profile }),
  delayRepay: ({ userId, credentialHash: hash }: typeof Presented.Type) => vault(env, userId).delayRepay({ hash }),
  saveDelayRepay: ({ presented, preference }: typeof DelayRepaySave.Type) =>
    vault(env, presented.userId).saveDelayRepay({ hash: presented.credentialHash, preference }),
  exportAccount: ({ userId, credentialHash: hash }: typeof Presented.Type) => vault(env, userId).exportAccount({ hash }),
  deleteAccount: ({ userId, credentialHash: hash }: typeof Presented.Type) => vault(env, userId).erase({ hash }),
});

const accounts = Hera.createWorker<AccountsEnv>()(
  service,
  { passenger: ({ env, clients }) => Effect.succeed(operations(env, clients.mail)) },
  {
    clients: { mail: (env: AccountsEnv) => env.EMAIL },
    singleTenant: { because: "The tenant is a passenger, proved by the session their own vault checks. There is no org." },
  },
);

/** Runs one operation through `srn:door:open-gbr-accounts/passenger`. */
export const passenger = <A, E>(
  env: AccountsEnv,
  run: (door: ReturnType<typeof operations>) => Effect.Effect<A, E>,
) => Effect.flatMap(accounts.dispatch("passenger", { env, org: null }), run);
