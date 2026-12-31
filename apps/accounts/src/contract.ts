/**
 * What `open-gbr-gateway` sends `open-gbr-accounts`, and what it gets back.
 *
 * Invariants:
 *  - A bearer is `gbr_<user id>_<secret>`. The gateway hashes it, and only the hash crosses the RPC.
 *  - The user id inside a bearer is a claim. It picks the vault, and that vault checks the hash.
 *  - Every input is closed and bounded, and every refusal text is fixed and names no value.
 */
import { sha256Hex } from "@sibylline-labs/hera/core";
import { HeraError } from "@sibylline-labs/hera/errors";
import type { HeraRpcInvokeMeta, HeraRpcResult } from "@sibylline-labs/hera/rpc";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Schema, SchemaTransformation } from "effect";

const ULID = "[0-7][0-9A-HJKMNP-TV-Z]{25}";
const SECRET = "[A-Za-z0-9_-]{43}";

const text = (pattern: RegExp, max: number) =>
  Schema.String.check(Schema.isPattern(pattern), Schema.isMaxLength(max));
const base64Url = (max: number) => text(/^[A-Za-z0-9_-]+$/, max);

export const UserId = HeraSchema.brandedId("UserId", new RegExp(`^${ULID}$`));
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
export const EmailVerify = HeraSchema.closedStruct({ email: EmailAddress, code: text(/^\d{6}$/, 6) });

/** A single-use WebAuthn challenge: 256 random bits. */
export const Challenge = text(new RegExp(`^${SECRET}$`), 43);

export const PasskeyRegistration = HeraSchema.closedStruct({
  challenge: Challenge,
  id: base64Url(1024),
  clientDataJSON: base64Url(4096),
  attestationObject: base64Url(8192),
  /** What the passenger calls this passkey. */
  label: Schema.optionalKey(text(/^[^\p{Cc}]*\S[^\p{Cc}]*$/u, 64)),
});
export type PasskeyRegistration = typeof PasskeyRegistration.Type;

export const PasskeyAssertion = HeraSchema.closedStruct({
  challenge: Challenge,
  id: base64Url(1024),
  clientDataJSON: base64Url(4096),
  authenticatorData: base64Url(4096),
  signature: base64Url(1024),
});
export type PasskeyAssertion = typeof PasskeyAssertion.Type;

export const PasskeyEnrolment = HeraSchema.closedStruct({
  presented: Presented,
  registration: PasskeyRegistration,
});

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

/** What a ticket's trip and display fields say, kept as the browser wrote it. The vault never reads inside. */
const META_MAX_BYTES = 16_384;
/** One call's most tickets: the browser keeps twelve. */
export const TICKETS_PER_IMPORT = 12;
/** A passenger's most saved tickets. */
export const TICKETS_PER_USER = 200;

/** An issued eTicket as a browser holds it. Money is whole pence. */
export const SavedTicket = HeraSchema.closedStruct({
  utn: text(/^[A-Z0-9]{11}$/, 11),
  barcode233: text(/^[\x21-\x7e]+$/, 1024),
  originCrs: text(/^[A-Z]{3}$/, 3),
  destCrs: text(/^[A-Z]{3}$/, 3),
  travelDate: text(/^\d{4}-\d{2}-\d{2}$/, 10),
  farePence: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000_000 })),
  /** A JSON object, as text. */
  meta: Schema.String.check(Schema.isMaxLength(META_MAX_BYTES)),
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
  /** The code itself, on a local Worker with `ACCOUNTS_ALLOW_DEV_OTP=true` and no sender. Never on a public one. */
  readonly devCode?: string;
}

export interface SignedIn {
  readonly userId: UserId;
  /** The bearer. It is stored nowhere, so this is the only time it can be read. */
  readonly credential: string;
  readonly expiresAt: string;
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

export const AccountsCodes = HeraError.codes("open_gbr", {
  unauthenticated: { status: 401, publicMessage: "Sign in again" },
  sign_in_refused: { status: 401, publicMessage: "That sign-in did not work. Start again" },
  reauth_required: { status: 403, publicMessage: "Sign in again to do this" },
  already_linked: { status: 409, publicMessage: "This passkey cannot be added" },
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
  startEmail: Rpc<typeof EmailStart.Encoded, EmailStarted>;
  verifyEmail: Rpc<typeof EmailVerify.Encoded, SignedIn>;
  startPasskeyRegister: BareRpc<PasskeyCreation>;
  finishPasskeyRegister: Rpc<typeof PasskeyRegistration.Encoded, SignedIn>;
  startPasskeySignIn: BareRpc<PasskeyRequest>;
  verifyPasskeySignIn: Rpc<typeof PasskeyAssertion.Encoded, SignedIn>;
  startPasskeyEnrolment: Rpc<typeof Presented.Encoded, PasskeyCreation>;
  finishPasskeyEnrolment: Rpc<typeof PasskeyEnrolment.Encoded, { readonly enrolled: true }>;
  signOut: Rpc<typeof Presented.Encoded, { readonly signedOut: true }>;
  account: Rpc<typeof Presented.Encoded, Account>;
  recordConsent: Rpc<typeof ConsentRecord.Encoded, ConsentEvent>;
  consents: Rpc<typeof Presented.Encoded, readonly ConsentEvent[]>;
  tickets: Rpc<typeof Presented.Encoded, readonly SavedTicket[]>;
  /** Idempotent by UTN: a ticket already held is left as it was. */
  importTickets: Rpc<typeof TicketImportRequest.Encoded, TicketsImported>;
  /** The passkeys that belong to this deployment's site. */
  passkeySigners: Rpc<typeof Presented.Encoded, readonly PasskeySigner[]>;
  /** Needs a recent sign-in. Frees every email and passkey, and deletes the vault. */
  deleteAccount: Rpc<typeof Presented.Encoded, AccountDeletion>;
}
