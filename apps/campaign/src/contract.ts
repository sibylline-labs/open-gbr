/**
 * What `open-gbr-gateway` sends `open-gbr-campaign`, and what it gets back.
 *
 * Invariants:
 *  - Every input is closed and bounded, and every refusal text is fixed and names no secret or private value.
 *  - Direct MP emails never accept a destination address from the caller; the Worker resolves the sitting MP
 *    live from the UK Parliament Members API by postcode and sends only to a `@parliament.uk` address.
 *  - Signatories are stored by peppered email hash only; no raw email address is kept once a 30-minute
 *    verification token expires.
 */
import { HeraError } from "@sibylline-labs/hera/errors";
import type { HeraRpcInvokeMeta, HeraRpcResult } from "@sibylline-labs/hera/rpc";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Schema, SchemaTransformation } from "effect";

const text = (pattern: RegExp, max: number) =>
  Schema.String.check(Schema.isPattern(pattern), Schema.isMaxLength(max));

/** No control characters or Unicode bidi overrides (which can reverse text that follows them). */
const SAFE_LINE = /^[^\p{Cc}\u202A-\u202E\u2066-\u2069\u200E\u200F]*[^\s\p{Cc}\u202A-\u202E\u2066-\u2069\u200E\u200F][^\p{Cc}\u202A-\u202E\u2066-\u2069\u200E\u200F]*$/u;
const SAFE_OPT_LINE = /^[^\p{Cc}\u202A-\u202E\u2066-\u2069\u200E\u200F]*$/u;
const SAFE_BODY = /^(?:[^\p{Cc}\u202A-\u202E\u2066-\u2069]|[\n\r\t])*[^\s\p{Cc}\u202A-\u202E\u2066-\u2069](?:[^\p{Cc}\u202A-\u202E\u2066-\u2069]|[\n\r\t])*$/u;

/** Standard UK postcode (including GIR 0AA), normalised to uppercase with a single space before the inward code. */
const UK_POSTCODE_RE = /^(?:GIR 0AA|(?:[A-PR-UWYZ][0-9][0-9]?|[A-PR-UWYZ][A-HK-Y][0-9][0-9]?|[A-PR-UWYZ][0-9][A-HJKPSTUW]|[A-PR-UWYZ][A-HK-Y][0-9][ABEHMNPRVWXY]) [0-9][ABD-HJLNP-UW-Z]{2})$/;

export function normalizePostcode(raw: string): string {
  const compact = raw.trim().toUpperCase().replace(/\s+/g, "");
  if (compact.length < 5 || compact.length > 7) return compact;
  return `${compact.slice(0, -3)} ${compact.slice(-3)}`;
}

export const UkPostcode = Schema.String.pipe(
  Schema.decode(SchemaTransformation.transform({ decode: normalizePostcode, encode: (s) => s })),
  Schema.decodeTo(text(UK_POSTCODE_RE, 8)),
);
export type UkPostcode = typeof UkPostcode.Type;

export const EmailAddress = Schema.String.pipe(
  Schema.decode(SchemaTransformation.trim()),
  Schema.decode(SchemaTransformation.toLowerCase()),
  Schema.decodeTo(text(/^[^\s@"<>,;:]+@[^\s@"'<>,;:]+\.[a-z0-9-]{2,}$/, 254)),
);

export const VerificationPurpose = Schema.Literals(["participate", "withdraw"]);
export type VerificationPurpose = typeof VerificationPurpose.Type;

export const VerificationToken = text(/^[A-Za-z0-9_-]{43}$/, 43);

export const PostcodeLookup = HeraSchema.closedStruct({
  postcode: UkPostcode,
});

export const ListSignatories = HeraSchema.closedStruct({
  search: Schema.optionalKey(Schema.String.check(Schema.isPattern(SAFE_OPT_LINE), Schema.isMaxLength(80))),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
  offset: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000 }))),
});

const starting = { email: EmailAddress, purpose: VerificationPurpose };
export const StartVerification = HeraSchema.closedStruct(starting);

/** Names one emailed code (a ULID). Only whoever asked for the code is told it. */
const Attempt = text(/^[0-9A-HJKMNP-TV-Z]{26}$/, 26);

/** With no `attempt`, the code is the last one sent for the caller's network. */
const verifying = {
  email: EmailAddress,
  code: text(/^\d{6}$/, 6),
  purpose: VerificationPurpose,
  attempt: Schema.optionalKey(Attempt),
};
export const VerifyCode = HeraSchema.closedStruct(verifying);

/**
 * The network a caller is on, which the gateway works out and no caller can choose: the public bodies above have no such
 * field. Callers sent on with none count as one network.
 */
const network = Schema.optionalKey(text(/^\S+$/, 64));
export const StartVerificationFrom = HeraSchema.closedStruct({ ...starting, network });
export const VerifyCodeFrom = HeraSchema.closedStruct({ ...verifying, network });

export const SignOpenLetter = HeraSchema.closedStruct({
  token: VerificationToken,
  displayName: Schema.String.pipe(
    Schema.decode(SchemaTransformation.trim()),
    Schema.decodeTo(Schema.String.check(Schema.isPattern(SAFE_LINE), Schema.isMinLength(2), Schema.isMaxLength(80))),
  ),
  roleOrOrg: Schema.optionalKey(
    Schema.String.pipe(
      Schema.decode(SchemaTransformation.trim()),
      Schema.decodeTo(Schema.String.check(Schema.isPattern(SAFE_OPT_LINE), Schema.isMaxLength(100))),
    ),
  ),
  postcode: Schema.optionalKey(UkPostcode),
  constituencyId: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 }))),
  constituencyName: Schema.optionalKey(
    Schema.String.pipe(
      Schema.decode(SchemaTransformation.trim()),
      Schema.decodeTo(Schema.String.check(Schema.isPattern(SAFE_LINE), Schema.isMaxLength(100))),
    ),
  ),
  mpName: Schema.optionalKey(
    Schema.String.pipe(
      Schema.decode(SchemaTransformation.trim()),
      Schema.decodeTo(Schema.String.check(Schema.isPattern(SAFE_LINE), Schema.isMaxLength(100))),
    ),
  ),
});

export const SendMpEmail = HeraSchema.closedStruct({
  token: VerificationToken,
  postcode: UkPostcode,
  senderName: Schema.String.pipe(
    Schema.decode(SchemaTransformation.trim()),
    Schema.decodeTo(Schema.String.check(Schema.isPattern(SAFE_LINE), Schema.isMinLength(2), Schema.isMaxLength(80))),
  ),
  postalAddress: Schema.String.pipe(
    Schema.decode(SchemaTransformation.trim()),
    Schema.decodeTo(Schema.String.check(Schema.isPattern(SAFE_LINE), Schema.isMinLength(5), Schema.isMaxLength(200))),
  ),
  subject: Schema.String.pipe(
    Schema.decode(SchemaTransformation.trim()),
    Schema.decodeTo(Schema.String.check(Schema.isPattern(SAFE_LINE), Schema.isMinLength(5), Schema.isMaxLength(160))),
  ),
  body: Schema.String.pipe(
    Schema.decode(SchemaTransformation.trim()),
    Schema.decodeTo(Schema.String.check(Schema.isPattern(SAFE_BODY), Schema.isMinLength(40), Schema.isMaxLength(4000))),
  ),
});

export const RecordMailto = HeraSchema.closedStruct({
  postcode: UkPostcode,
});

export const WithdrawSignature = HeraSchema.closedStruct({
  token: VerificationToken,
});

export interface MpContact {
  readonly postcode: string;
  readonly constituencyId: number;
  readonly constituencyName: string;
  readonly vacant: boolean;
  readonly memberId: number | null;
  readonly name: string | null;
  readonly fullTitle: string | null;
  readonly party: string | null;
  readonly partyAbbreviation: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly parliamentaryAddress: string;
  readonly parliamentUrl: string | null;
}

export interface PublicSignatory {
  readonly id: string;
  readonly displayName: string;
  readonly roleOrOrg: string | null;
  readonly constituencyName: string | null;
  readonly signedAt: string;
}

export interface OpenLetterSummary {
  readonly signatoriesCount: number;
  readonly constituenciesCount: number;
  readonly totalConstituencies: number;
  readonly mpLettersSent: number;
  readonly mpLettersOpened: number;
  readonly directSendEnabled: boolean;
  readonly totalMatching: number;
  readonly signatories: readonly PublicSignatory[];
}

export interface VerificationStarted {
  readonly sent: true;
  /** Sent back with the code, it finds the code from any network. */
  readonly attempt: string;
  /** Returned only on a loopback local Worker with `CAMPAIGN_ALLOW_DEV_OTP=true` and no sender. */
  readonly devCode?: string;
}

export interface VerificationConfirmed {
  readonly token: string;
  readonly email: string;
  readonly purpose: VerificationPurpose;
  readonly expiresAt: string;
  readonly alreadySigned: boolean;
  readonly alreadyEmailedMp: boolean;
}

export interface SignedResult {
  readonly signed: true;
  readonly signatory: PublicSignatory;
  readonly signatoriesCount: number;
  readonly constituenciesCount: number;
}

export interface MpEmailSentResult {
  readonly sent: true;
  readonly toName: string;
  readonly constituencyName: string;
  readonly ccEmail: string;
  readonly mpLettersSent: number;
}

export interface MailtoRecordedResult {
  readonly recorded: true;
  readonly mpLettersOpened: number;
}

export interface WithdrawnResult {
  readonly withdrawn: boolean;
  readonly signatoriesCount: number;
  readonly constituenciesCount: number;
}

export const CampaignCodes = HeraError.codes("open_gbr", {
  unknown_postcode: { status: 404, publicMessage: "No UK parliamentary constituency matched that postcode" },
  mp_vacant: { status: 422, publicMessage: "That parliamentary seat is currently vacant" },
  mp_no_email: { status: 422, publicMessage: "No parliamentary email address is listed for that MP" },
  parliament_unreachable: { status: 503, publicMessage: "UK Parliament lookup is temporarily unavailable. Try again shortly" },
  verification_refused: { status: 401, publicMessage: "That code did not match or has expired. Ask for a new one" },
  verification_expired: { status: 401, publicMessage: "Your email verification has expired. Verify your email again" },
  already_signed: { status: 409, publicMessage: "This email address has already signed the open letter" },
  already_emailed_mp: { status: 409, publicMessage: "You have already sent a letter to this MP from Open GBR" },
  mp_daily_limit: { status: 429, publicMessage: "Daily direct-send limit for this MP has been reached. Use your own email app instead" },
  code_rate_limited: { status: 429, publicMessage: "Too many verification codes requested. Wait an hour and try again" },
  not_signed: { status: 404, publicMessage: "No signature was found for that email address" },
  unavailable: { status: 503, publicMessage: "Open letter service is temporarily unavailable. Try again later" },
});

type Rpc<Input, Output> = (input: Input, meta?: HeraRpcInvokeMeta) => Promise<HeraRpcResult<Output>>;

/** `srn:door:open-gbr-campaign/campaign`. */
export interface CampaignBinding {
  lookupMp: Rpc<typeof PostcodeLookup.Encoded, MpContact>;
  summary: Rpc<typeof ListSignatories.Encoded, OpenLetterSummary>;
  startVerification: Rpc<typeof StartVerificationFrom.Encoded, VerificationStarted>;
  verifyCode: Rpc<typeof VerifyCodeFrom.Encoded, VerificationConfirmed>;
  signLetter: Rpc<typeof SignOpenLetter.Encoded, SignedResult>;
  sendMpEmail: Rpc<typeof SendMpEmail.Encoded, MpEmailSentResult>;
  recordMailto: Rpc<typeof RecordMailto.Encoded, MailtoRecordedResult>;
  withdrawSignature: Rpc<typeof WithdrawSignature.Encoded, WithdrawnResult>;
}
