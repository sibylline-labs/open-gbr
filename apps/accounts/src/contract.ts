/**
 * What `open-gbr-gateway` sends `open-gbr-accounts`, and what it gets back.
 *
 * Invariants:
 *  - A bearer is `gbr_<user id>_<secret>`. The gateway hashes it, and only the hash crosses the RPC.
 *  - The user id inside a bearer is a claim. It picks the vault, and that vault checks the hash.
 *  - Two reads take a user id and no session: what a passenger let an app see. The gateway takes the id from an access
 *    token it has checked, and asks only when the token has the scope.
 *  - Every input is closed and bounded, and every refusal text is fixed and names no value.
 */
import { sha256Hex } from "@sibylline-labs/hera/core";
import { HeraError } from "@sibylline-labs/hera/errors";
import type { HeraRpcInvokeMeta, HeraRpcResult } from "@sibylline-labs/hera/rpc";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Effect, Schema, SchemaTransformation } from "effect";

const ULID = "[0-7][0-9A-HJKMNP-TV-Z]{25}";
const SECRET = "[A-Za-z0-9_-]{43}";

const text = (pattern: RegExp, max: number) =>
  Schema.String.check(Schema.isPattern(pattern), Schema.isMaxLength(max));
/** A name on one line: no control character, and something to see. */
const name = (max: number) => text(/^[^\p{Cc}]*[^\s\p{Cc}][^\p{Cc}]*$/u, max);
const base64Url = (max: number) => text(/^[A-Za-z0-9_-]+$/, max);

export const UserId = HeraSchema.brandedId("UserId", new RegExp(`^${ULID}$`, "u"));
export type UserId = typeof UserId.Type;

/** Trimmed and lowercased, so that one mailbox is one account. */
export const EmailAddress = Schema.String.pipe(
  Schema.decode(SchemaTransformation.trim()),
  Schema.decode(SchemaTransformation.toLowerCase()),
  Schema.decodeTo(text(/^[^\s@"<>,;:]+@[^\s@"'<>,;:]+\.[a-z0-9-]{2,}$/, 254)),
);

export const CredentialHash = text(/^[0-9a-f]{64}$/, 64);

/** A bearer as it crosses the RPC: the user it claims, and its SHA-256. */
export const Presented = HeraSchema.closedStruct({ userId: UserId, credentialHash: CredentialHash });
export type Presented = typeof Presented.Type;

export const EmailStart = HeraSchema.closedStruct({ email: EmailAddress });
/** Names one emailed code. Only whoever asked for the code is told it. */
const Attempt = text(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 36);
const verification = { email: EmailAddress, code: text(/^\d{6}$/, 6), attempt: Schema.optionalKey(Attempt) };
/** With no `attempt`, the code is the last one sent for the caller's network. */
export const EmailVerify = HeraSchema.closedStruct(verification);

/**
 * The network a caller is on, which the gateway works out and no caller can choose: the public bodies above have no such
 * field. Callers sent on with none count as one network.
 */
const network = Schema.optionalKey(text(/^\S+$/, 64));
/** When it ends, in milliseconds, and a signature. An address hands it to a browser that signed in with an emailed code. */
export const KnownBrowser = text(/^\d{13}\.[0-9a-f]{64}$/, 78).pipe(Schema.brand("KnownBrowser"));
export type KnownBrowser = typeof KnownBrowser.Type;
/**
 * Asks with `known`, and again without it if the input is refused: a release from before the field refuses the whole
 * input, and has done nothing by then. The passenger only loses the codes kept for a known browser.
 */
export const offerKnown = <A, E extends { readonly code: string }, R>(
  known: KnownBrowser | undefined,
  ask: (offered: { readonly known?: KnownBrowser }) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  known === undefined
    ? ask({})
    : ask({ known }).pipe(Effect.catch((error) => (error.code === "invalid_rpc_input" ? ask({}) : Effect.fail(error))));
export const EmailStartFrom = HeraSchema.closedStruct({
  email: EmailAddress,
  network,
  known: Schema.optionalKey(KnownBrowser),
});
export const EmailVerifyFrom = HeraSchema.closedStruct({ ...verification, network });

/** A single-use WebAuthn challenge: 256 random bits. */
export const Challenge = text(new RegExp(`^${SECRET}$`), 43);

/** A passkey's WebAuthn credential id. */
export const CredentialId = base64Url(1024);
/** What the passenger calls a passkey. */
export const PasskeyLabel = name(64);

export const PasskeyRegistration = HeraSchema.closedStruct({
  challenge: Challenge,
  id: CredentialId,
  clientDataJSON: base64Url(4096),
  attestationObject: base64Url(8192),
  label: Schema.optionalKey(PasskeyLabel),
});
export type PasskeyRegistration = typeof PasskeyRegistration.Type;

export const PasskeyAssertion = HeraSchema.closedStruct({
  challenge: Challenge,
  id: CredentialId,
  clientDataJSON: base64Url(4096),
  authenticatorData: base64Url(4096),
  signature: base64Url(1024),
});
export type PasskeyAssertion = typeof PasskeyAssertion.Type;

export const PasskeyEnrolment = HeraSchema.closedStruct({
  presented: Presented,
  registration: PasskeyRegistration,
});

export const PasskeyRemoval = HeraSchema.closedStruct({ presented: Presented, id: CredentialId });
export const PasskeyName = HeraSchema.closedStruct({ label: PasskeyLabel });
export const PasskeyRename = HeraSchema.closedStruct({ presented: Presented, id: CredentialId, label: PasskeyLabel });

/** `assist_profile` covers accessibility needs, which are health data and need their own consent. */
export const ConsentPurpose = Schema.Literals(["terms", "privacy", "marketing", "assist_profile"]);

export const ConsentChange = HeraSchema.closedStruct({
  purpose: ConsentPurpose,
  action: Schema.Literals(["granted", "withdrawn"]),
  /** The version of the text the passenger was shown. */
  documentVersion: text(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/, 64),
});
export type ConsentChange = typeof ConsentChange.Type;

export const ConsentRecord = HeraSchema.closedStruct({ presented: Presented, change: ConsentChange });

/**
 * The Railcards a passenger can save: the codes `@open-gbr/rail-core` prices. A test holds the two lists equal, since
 * this Worker bundles nothing from rail-core.
 */
export const RAILCARD_CODES = ["YNG", "TSU", "2TR", "NEW", "SRN", "FAM", "DIS"] as const;
export const RailcardCode = Schema.Literals(RAILCARD_CODES);
export type RailcardCode = typeof RailcardCode.Type;

/** A passenger's most saved Railcards (one per code), commute presets and note length. */
export const COMMUTES_PER_USER = 10;
export const ASSIST_NOTES_MAX = 500;

const CRS = text(/^[A-Z]{3}$/, 3);
const NAME = name(40);
const RECORD_ID = text(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 36);

/** A Railcard as the passenger saved it. One per code: saving a code again replaces it. */
export const RailcardInput = HeraSchema.closedStruct({
  code: RailcardCode,
  /** What the passenger calls it, such as whose card it is. */
  label: Schema.optionalKey(NAME),
  /** The last day it is valid, as `YYYY-MM-DD`. */
  expiresOn: Schema.optionalKey(text(/^\d{4}-\d{2}-\d{2}$/, 10)),
  /** The one that fills in a search. Saving one as the default makes the rest not. */
  isDefault: Schema.Boolean,
});
export type RailcardInput = typeof RailcardInput.Type;
export const RailcardSave = HeraSchema.closedStruct({ presented: Presented, railcard: RailcardInput });
export const RailcardRemoval = HeraSchema.closedStruct({ presented: Presented, code: RailcardCode });

export interface SavedRailcard {
  readonly code: RailcardCode;
  readonly label: string;
  readonly expiresOn: string | null;
  readonly isDefault: boolean;
}

/** A route the passenger takes often, for a one-tap search on `/` and `/live`. */
export const CommuteInput = HeraSchema.closedStruct({ originCrs: CRS, destCrs: CRS, label: Schema.optionalKey(NAME) });
export type CommuteInput = typeof CommuteInput.Type;
export const CommuteSave = HeraSchema.closedStruct({ presented: Presented, commute: CommuteInput });
export const CommuteRemoval = HeraSchema.closedStruct({ presented: Presented, id: RECORD_ID });

export interface SavedCommute {
  readonly id: string;
  readonly originCrs: string;
  readonly destCrs: string;
  readonly label: string;
}

/** What a passenger needs at the station. Health data: it is kept only while `assist_profile` consent stands. */
export const AssistProfile = HeraSchema.closedStruct({
  wheelchair: Schema.Boolean,
  rampNeeded: Schema.Boolean,
  visualAid: Schema.Boolean,
  hearingAid: Schema.Boolean,
  notes: Schema.String.check(
    Schema.isPattern(/^[^\p{Cc}]*$/u),
    Schema.isMaxLength(ASSIST_NOTES_MAX),
  ),
});
export type AssistProfile = typeof AssistProfile.Type;
export const AssistSave = HeraSchema.closedStruct({ presented: Presented, profile: AssistProfile });

export const DELAY_REPAY_SCHEMES = ["dr15", "dr30"] as const;
export const DELAY_REPAY_PAYOUTS = ["original_method", "bank_transfer", "rail_voucher"] as const;

/** How the passenger wants Delay Repay: which threshold to look at, whether to claim for them, and how to be paid. */
export const DelayRepayPreference = HeraSchema.closedStruct({
  scheme: Schema.Literals(DELAY_REPAY_SCHEMES),
  autoClaim: Schema.Boolean,
  payout: Schema.Literals(DELAY_REPAY_PAYOUTS),
});
export type DelayRepayPreference = typeof DelayRepayPreference.Type;
export const DelayRepaySave = HeraSchema.closedStruct({ presented: Presented, preference: DelayRepayPreference });

/** Everything held about a passenger, for them to keep. Passkey keys are not included: a key is not data about them. */
export interface AccountExport {
  readonly exportedAt: string;
  readonly account: Account;
  readonly consents: readonly ConsentEvent[];
  readonly railcards: readonly SavedRailcard[];
  readonly commutes: readonly SavedCommute[];
  readonly assistProfile: AssistProfile | null;
  readonly delayRepay: DelayRepayPreference | null;
  readonly tickets: readonly SavedTicket[];
}

/** What a ticket's trip and display fields say, kept as the browser wrote it. The vault never reads inside. */
const META_MAX_BYTES = 16_384;
/** One call's most tickets: the browser keeps twelve. */
export const TICKETS_PER_IMPORT = 12;
/** A passenger's most saved tickets. */
export const TICKETS_PER_USER = 200;

const UTN = text(/^[A-Z0-9]{11}$/u, 11);
const PENCE = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000_000 }));

const ticket = {
  utn: UTN,
  barcode233: text(/^[\x21-\x7e]+$/u, 1024),
  originCrs: text(/^[A-Z]{3}$/u, 3),
  destCrs: text(/^[A-Z]{3}$/u, 3),
  travelDate: text(/^\d{4}-\d{2}-\d{2}$/u, 10),
  farePence: PENCE,
};
/** Set once a saved ticket is void. Stored beside the row so a vault moves it from live to ended once, never back. */
export const TicketEnded = HeraSchema.closedStruct({
  how: Schema.Literals(["refunded", "changed", "ended"]),
  paidBackPence: Schema.optionalKey(PENCE),
  /** The UTN of the ticket that took its place. */
  replacedBy: Schema.optionalKey(UTN),
});
export type TicketEnded = typeof TicketEnded.Type;

/** An issued eTicket as a browser holds it. Money is whole pence. */
export const SavedTicket = HeraSchema.closedStruct({
  ...ticket,
  /** A JSON object, as text. */
  meta: Schema.String.check(Schema.isMaxLength(META_MAX_BYTES)),
  /** Absent while live. Once stored on a vault row it is never cleared or rewritten. */
  ended: Schema.optionalKey(TicketEnded),
});
export type SavedTicket = typeof SavedTicket.Type;

export const TicketImport = HeraSchema.closedStruct({
  tickets: Schema.Array(SavedTicket).check(Schema.isMaxLength(TICKETS_PER_IMPORT)),
});
export type TicketImport = typeof TicketImport.Type;

export const TicketImportRequest = HeraSchema.closedStruct({ presented: Presented, import: TicketImport });

export interface TicketsImported {
  /** How many were new. A ticket already held counts for none. */
  readonly added: number;
  readonly total: number;
}

/** The public half of a passkey that signed the passenger in, for the page to sign a Mandate with. */
export interface PasskeySigner {
  readonly id: string;
  readonly label: string;
  readonly rpId: string;
  readonly publicKey: { readonly kty: "EC"; readonly crv: "P-256"; readonly x: string; readonly y: string };
}

/** The ways to sign in that this deployment is set up for. */
export interface SignInMethods {
  readonly passkey: boolean;
  readonly email: boolean;
}

export interface EmailStarted {
  readonly sent: true;
  /** Sent back with the code, it finds the code from any network. */
  readonly attempt: string;
  /** The code itself, on a local Worker with `ACCOUNTS_ALLOW_DEV_OTP=true` and no sender. Never on a public one. */
  readonly devCode?: string;
}

export interface SignedIn {
  readonly userId: UserId;
  /** The bearer. It is stored nowhere, so this is the only time it can be read. */
  readonly credential: string;
  readonly expiresAt: string;
}

export interface SignedInByEmail extends SignedIn {
  /** Sent back when a code is next asked for, it gets one even while strangers hold the address at its hourly cap. */
  readonly known?: KnownBrowser;
}

export interface PasskeyRequest {
  readonly challenge: string;
  readonly rpId: string;
}

export interface PasskeyCreation extends PasskeyRequest {
  /** The WebAuthn user handle, base64url. */
  readonly userHandle: string;
  readonly excludeCredentials: readonly string[];
}

export interface Account {
  readonly userId: UserId;
  readonly email: string | null;
  readonly passkeys: readonly {
    readonly id: string;
    readonly label: string;
    readonly createdAt: string;
  }[];
}

export interface ConsentEvent extends ConsentChange {
  readonly seq: number;
  readonly at: string;
}

/** Every session has ended. The rest is deleted within moments, and tried again until it is. */
export interface AccountDeletion {
  readonly erasing: true;
}

/** The passenger an app's access token speaks for. */
export const Consented = HeraSchema.closedStruct({ userId: UserId });

/** What an app sees of an account: no passkey, and nothing of its sessions. */
/** Open structs: Hera's closed ones come out of its OpenAPI generator with nothing in them. */
export const ConsentedAccount = Schema.Struct({ userId: UserId, email: Schema.NullOr(Schema.String) });
export type ConsentedAccount = typeof ConsentedAccount.Type;
/** A ticket as an app sees it. `meta` stays here: it is whatever a browser wrote, and nothing vouches for it. */
export const ConsentedTicket = Schema.Struct(ticket);
export type ConsentedTicket = typeof ConsentedTicket.Type;

export const AccountsCodes = HeraError.codes("open_gbr", {
  unauthenticated: { status: 401, publicMessage: "Sign in again" },
  passenger_changed: { status: 409, publicMessage: "Someone else is signed in now. Nothing was changed" },
  sign_in_refused: { status: 401, publicMessage: "That sign-in did not work. Start again" },
  consent_required: { status: 409, publicMessage: "Agree to keep this first" },
  too_many_commutes: { status: 409, publicMessage: "This account holds as many commutes as it can" },
  commute_refused: { status: 422, publicMessage: "That commute cannot be saved" },
  reauth_required: { status: 403, publicMessage: "Sign in again to do this" },
  already_linked: { status: 409, publicMessage: "This passkey cannot be added" },
  last_way_in: { status: 409, publicMessage: "An account must keep an email address or one passkey" },
  passkey_not_found: { status: 404, publicMessage: "That passkey is not on this account" },
  too_many_tickets: { status: 409, publicMessage: "This account holds as many tickets as it can" },
  ticket_refused: { status: 422, publicMessage: "That ticket cannot be saved" },
  unavailable: { status: 503, publicMessage: "Accounts are unavailable. Try again later" },
});

const BEARER = new RegExp(`^gbr_(${ULID})_${SECRET}$`);

export const formatBearer = (userId: UserId, secret: string): string => `gbr_${userId}_${secret}`;

/** The claim and hash of a raw bearer, or null when it is not exactly one. */
export async function presentBearer(raw: string): Promise<Presented | null> {
  const userId = BEARER.exec(raw)?.[1];
  return UserId.is(userId) ? { userId, credentialHash: await sha256Hex(raw) } : null;
}

type Rpc<Input, Output> = (input: Input, meta?: HeraRpcInvokeMeta) => Promise<HeraRpcResult<Output>>;
type BareRpc<Output> = (meta?: HeraRpcInvokeMeta) => Promise<HeraRpcResult<Output>>;

/** `srn:door:open-gbr-accounts/passenger`. Past sign-in, every call carries the credential it acts for. */
export interface AccountsBinding {
  signInMethods: BareRpc<SignInMethods>;
  startEmail: Rpc<typeof EmailStartFrom.Encoded, EmailStarted>;
  verifyEmail: Rpc<typeof EmailVerifyFrom.Encoded, SignedInByEmail>;
  startPasskeyRegister: BareRpc<PasskeyCreation>;
  finishPasskeyRegister: Rpc<typeof PasskeyRegistration.Encoded, SignedIn>;
  startPasskeySignIn: BareRpc<PasskeyRequest>;
  verifyPasskeySignIn: Rpc<typeof PasskeyAssertion.Encoded, SignedIn>;
  startPasskeyEnrolment: Rpc<typeof Presented.Encoded, PasskeyCreation>;
  finishPasskeyEnrolment: Rpc<typeof PasskeyEnrolment.Encoded, { readonly enrolled: true }>;
  /**
   * Needs a recent sign-in. Ends every session but this one, and frees the passkey. Refused with `last_way_in` when
   * nothing else signs in to the account. A passkey the account does not hold changes nothing.
   */
  removePasskey: Rpc<typeof PasskeyRemoval.Encoded, Account>;
  renamePasskey: Rpc<typeof PasskeyRename.Encoded, Account>;
  signOut: Rpc<typeof Presented.Encoded, { readonly signedOut: true }>;
  account: Rpc<typeof Presented.Encoded, Account>;
  consentedAccount: Rpc<typeof Consented.Encoded, ConsentedAccount>;
  consentedTickets: Rpc<typeof Consented.Encoded, readonly ConsentedTicket[]>;
  recordConsent: Rpc<typeof ConsentRecord.Encoded, ConsentEvent>;
  consents: Rpc<typeof Presented.Encoded, readonly ConsentEvent[]>;
  tickets: Rpc<typeof Presented.Encoded, readonly SavedTicket[]>;
  /** Idempotent by UTN: a live ticket may move to ended once, and an ended row is never rewritten. */
  importTickets: Rpc<typeof TicketImportRequest.Encoded, TicketsImported>;
  /** The passkeys that belong to this deployment's site. */
  passkeySigners: Rpc<typeof Presented.Encoded, readonly PasskeySigner[]>;
  railcards: Rpc<typeof Presented.Encoded, readonly SavedRailcard[]>;
  /** Saves a code, or replaces it when it is held. */
  saveRailcard: Rpc<typeof RailcardSave.Encoded, readonly SavedRailcard[]>;
  removeRailcard: Rpc<typeof RailcardRemoval.Encoded, readonly SavedRailcard[]>;
  commutes: Rpc<typeof Presented.Encoded, readonly SavedCommute[]>;
  /** Saves a route, or renames it when it is held. */
  saveCommute: Rpc<typeof CommuteSave.Encoded, readonly SavedCommute[]>;
  removeCommute: Rpc<typeof CommuteRemoval.Encoded, readonly SavedCommute[]>;
  assistProfile: Rpc<typeof Presented.Encoded, AssistProfile | null>;
  /** Refused with `consent_required` unless `assist_profile` consent is the latest word. */
  saveAssistProfile: Rpc<typeof AssistSave.Encoded, AssistProfile>;
  delayRepay: Rpc<typeof Presented.Encoded, DelayRepayPreference | null>;
  saveDelayRepay: Rpc<typeof DelayRepaySave.Encoded, DelayRepayPreference>;
  /** Everything the vault holds about the passenger. */
  exportAccount: Rpc<typeof Presented.Encoded, AccountExport>;
  /** Needs a recent sign-in. Frees every email and passkey, and deletes the vault. */
  deleteAccount: Rpc<typeof Presented.Encoded, AccountDeletion>;
}
