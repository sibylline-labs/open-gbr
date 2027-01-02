/**
 * What `open-gbr-gateway` asks `open-gbr-clients` about the apps other people build on the public API.
 *
 * Invariants:
 *  - An origin is an exact `https://` host, with a port if it has one. A pattern, a path or a trailing slash is none.
 *  - A page on the developer's own machine is `http://localhost` or `http://127.0.0.1`. It has the shape of an origin, and
 *    is refused wherever `CLIENTS_ALLOW_LOOPBACK` is not `true`.
 *  - Only an `active` app has an origin the gateway may answer to.
 *  - A builder is a user id that the gateway has just read from a live session. This Worker checks what that builder owns.
 *  - Keys are public halves. A closed input has no place for a private one, so an app that sends it is refused.
 *  - A passenger who answers a consent is a user id the gateway has just read from a live session, as a builder is.
 *  - A refused token request is an answer in RFC 6749's own words, not an error, and never says which check failed a grant.
 *  - A purchase an app asks for is priced by the gateway before it comes here, and is spent by its own passenger only.
 *  - What an app has used of its day is counted by the app's own object, which refuses what goes over and an app that is not active.
 *  - Every input is closed and bounded, and every refusal text is fixed and names no value.
 */
import { HeraError } from "@sibylline-labs/hera/errors";
import type { HeraRpcInvokeMeta, HeraRpcResult } from "@sibylline-labs/hera/rpc";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Schema } from "effect";
import { EmailAddress, RailcardCode, UserId } from "../../accounts/src/contract.ts";

export const ORIGINS_PER_CLIENT = 5;
export const REDIRECTS_PER_CLIENT = 5;
export const KEYS_PER_CLIENT = 2;
export const APPS_PER_BUILDER = 10;

export const ClientId = HeraSchema.brandedId("ClientId", /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/u);
export type ClientId = typeof ClientId.Type;

const LABEL = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
const PORT = "(?::[1-9]\\d{0,4})?";
const LOOPBACK = `http://(?:localhost|127\\.0\\.0\\.1)${PORT}`;
const ORIGIN = `(?:https://${LABEL}(?:\\.${LABEL})+${PORT}|${LOOPBACK})`;
/** What may follow the host. No `#`, which no server sees, and no `*`. */
const PATH = "(?:/[A-Za-z0-9._~!$&'()+,;=:@%/?-]*)?";

const text = (pattern: string, max: number) =>
  Schema.String.check(Schema.isPattern(new RegExp(`^${pattern}$`, "u")), Schema.isMaxLength(max));

/** An origin exactly as a browser sends it, so that the two are compared byte for byte. */
export const AppOrigin = text(ORIGIN, 267);
export const RedirectUri = text(ORIGIN + PATH, 512);
/** On a named public host: this Worker's side fetches from it, and an address or a bare name could be anything. */
export const PublicUrl = text(`https://${LABEL}(?:\\.${LABEL})*\\.[a-z](?:[a-z0-9-]*[a-z0-9])?${PORT}${PATH}`, 512);

export const isLoopback = (url: string): boolean => url.startsWith("http://");

/** `bff` calls from its own server. `spa` calls from its visitors' browsers. */
export const ClientMode = Schema.Literals(["bff", "spa"]);
export const ClientStatus = Schema.Literals(["pending_contact", "active", "suspended", "deleted_retired"]);

export const ClientRef = HeraSchema.closedStruct({ clientId: ClientId });
/** @pragma:obj srn:obj:clients/app#presented (entry) */
export type ClientRef = typeof ClientRef.Type;

export const OriginQuery = HeraSchema.closedStruct({ origin: AppOrigin });
export type OriginQuery = typeof OriginQuery.Type;

/** What the gateway needs to know of an app to serve it, and no more. */
export const ClientStanding = HeraSchema.closedStruct({
  clientId: ClientId,
  mode: ClientMode,
  status: ClientStatus,
  origins: Schema.Array(AppOrigin).check(Schema.isMaxLength(ORIGINS_PER_CLIENT)),
});
export type ClientStanding = typeof ClientStanding.Type;

/** The public half of an ES256 key. */
export const PublicJwk = HeraSchema.closedStruct({
  kty: Schema.Literal("EC"),
  crv: Schema.Literal("P-256"),
  x: text("[A-Za-z0-9_-]{43}", 43),
  y: text("[A-Za-z0-9_-]{43}", 43),
  /** What the app's tokens call this key. Without one it gets its RFC 7638 thumbprint. */
  kid: Schema.optionalKey(text("[A-Za-z0-9._:/=+-]+", 128)),
});
export type PublicJwk = typeof PublicJwk.Type;

const some = <S extends Schema.Top>(item: S, max: number) =>
  Schema.Array(item).check(Schema.isMinLength(1), Schema.isMaxLength(max), Schema.isUnique());

/** How a `bff` proves who it is: with a key it holds, or with a token from the platform it runs on. */
export const AppAuth = Schema.Union([
  HeraSchema.closedStruct({ kind: Schema.Literal("jwk"), keys: some(PublicJwk, KEYS_PER_CLIENT) }),
  HeraSchema.closedStruct({
    kind: Schema.Literal("oidc"),
    jwksUri: PublicUrl,
    issuer: PublicUrl,
    /** The one `sub` that is this app, compared whole. */
    subject: text("[\\x21-\\x7e]+", 255),
    /** The `aud` its tokens carry. Without one they must name this server's issuer. */
    audience: Schema.optionalKey(text("[\\x21-\\x7e]+", 255)),
  }),
]);

/** Read by passengers beside this site's own words, so it cannot start a line or turn the words after it around. */
const APP_NAME_CHAR = "[^\\p{Cc}\\p{Zl}\\p{Zp}\\p{Bidi_Control}]";
const about = { name: text(`(?=.*\\S)${APP_NAME_CHAR}+`, 64), contactEmail: EmailAddress };

/** What a builder says of an app. */
export const AppDetails = Schema.Union([
  HeraSchema.closedStruct({ mode: Schema.Literal("bff"), ...about, auth: AppAuth }),
  HeraSchema.closedStruct({
    mode: Schema.Literal("spa"),
    ...about,
    origins: some(AppOrigin, ORIGINS_PER_CLIENT),
    redirectUris: some(RedirectUri, REDIRECTS_PER_CLIENT),
  }),
]);
export type AppDetails = typeof AppDetails.Type;

/** An app as its builder sees it. */
export interface BuilderApp {
  readonly clientId: ClientId;
  /** Never `deleted_retired`: a deleted app has no builder. */
  readonly status: Exclude<typeof ClientStatus.Type, "deleted_retired">;
  readonly createdAt: string;
  readonly details: AppDetails;
}

export interface GithubIdentity {
  readonly login: string;
  /** When the GitHub account was opened. */
  readonly createdAt: string;
}

export interface BuilderPortal {
  /** Whether an app needs a linked GitHub account here, and the one that is linked. */
  readonly github: { readonly required: boolean; readonly linked: GithubIdentity | null };
  readonly apps: readonly BuilderApp[];
}

const ofBuilder = { builder: UserId };
const ofApp = { ...ofBuilder, clientId: ClientId };
export const ByBuilder = HeraSchema.closedStruct(ofBuilder);
export const ByApp = HeraSchema.closedStruct(ofApp);
export const AppRegistration = HeraSchema.closedStruct({ ...ofBuilder, app: AppDetails });
export const AppUpdate = HeraSchema.closedStruct({ ...ofApp, app: AppDetails });

const contactCode = { code: text("\\d{6}", 6) };
export const ContactCode = HeraSchema.closedStruct(contactCode);
export const ContactProof = HeraSchema.closedStruct({ ...ofApp, ...contactCode });

const githubReturn = { code: text("[\\x21-\\x7e]+", 256), state: text("[A-Za-z0-9_-]{43}", 43) };
/** What GitHub sends a builder back with. */
export const GithubReturn = HeraSchema.closedStruct(githubReturn);
export const GithubProof = HeraSchema.closedStruct({ ...ofBuilder, ...githubReturn });

export interface ContactStarted {
  readonly sent: true;
  /** The code itself, on a local Worker with `ACCOUNTS_ALLOW_DEV_OTP=true` and no sender. Never on a public one. */
  readonly devCode?: string;
}

export interface OriginStanding {
  /** Whether an active app registered this exact origin. */
  readonly registered: boolean;
}

/** The most one app may ask for in a day, which starts at midnight UTC. A copy of this site can set its own. */
export const QUOTAS = { read: 10_000, checkout: 200 } as const;
/** Where an app that has outgrown its quota goes. */
export const SELF_HOST_URL = "https://github.com/sibylline-labs/open-gbr#run-it-locally-30-seconds";
export const QuotaKind = Schema.Literals(["read", "checkout"]);
export type QuotaKind = typeof QuotaKind.Type;
export const QuotaSpend = HeraSchema.closedStruct({ clientId: ClientId, kind: QuotaKind });
/** How near an app is to its day's most. `warning` starts at 80%. */
export type QuotaBucket = "ok" | "warning" | "exhausted";

/** What an app may be let do. `checkout:intent` asks for a purchase, which the passenger then signs on this site. */
export const Scope = Schema.Literals(["rail:read", "live:read", "account:read", "tickets:read", "checkout:intent"]);
export type Scope = typeof Scope.Type;
/** The most each kind of app can hold. A server app acts for no passenger, so it gets public data only. */
export const SCOPES_OF: Readonly<Record<typeof ClientMode.Type, readonly Scope[]>> = {
  bff: ["rail:read", "live:read"],
  spa: Scope.literals,
};

export const ACCESS_SECONDS = 300;
/** The `typ` of an access token (RFC 9068), which no other token this server or an app signs has. */
export const ACCESS_TYP = "at+jwt";
/** What an access token says beside its issuer, audience and times. `sub` is a passenger, and a server app's has none. */
export const AccessClaims = Schema.Struct({
  client_id: ClientId,
  scope: Schema.String.check(Schema.isMaxLength(256)),
  sub: Schema.optionalKey(UserId),
  jti: Schema.String.check(Schema.isMaxLength(64)),
});

/** The query of `/oauth/authorize`, as base64url, so that no router on the way rewrites it. */
const authorizeQuery = { request: text("[A-Za-z0-9_-]*", 8192) };
export const ConsentRequest = HeraSchema.closedStruct(authorizeQuery);
const consentAnswer = { ...authorizeQuery, allow: Schema.Boolean };
export const ConsentAnswer = HeraSchema.closedStruct(consentAnswer);
export const ConsentDecision = HeraSchema.closedStruct({ passenger: UserId, ...consentAnswer });

/** Why a passenger is not asked. Only `not_supported` has an address to go back to: until then the app is not established. */
export type ConsentRefusal = "malformed" | "unknown_app" | "app_not_active" | "unknown_redirect" | "not_supported";
export type ConsentView =
  | {
      readonly kind: "ask";
      readonly name: string;
      /** The origin the passenger goes back to. The app's builder chose the name, so a page shows both. */
      readonly returnsTo: string;
      readonly scopes: readonly Scope[];
    }
  | { readonly kind: "refused"; readonly reason: ConsentRefusal; readonly back: string | null };

const parameter = (max: number) => Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max)));
/** The parameters of a token request that this server reads. */
export const TokenForm = HeraSchema.closedStruct({
  grant_type: parameter(64),
  client_id: parameter(64),
  code: parameter(256),
  code_verifier: parameter(256),
  redirect_uri: parameter(512),
  refresh_token: parameter(256),
  scope: parameter(256),
  resource: parameter(512),
  client_assertion_type: parameter(128),
  client_assertion: parameter(8192),
});
export type TokenForm = typeof TokenForm.Type;
export const TokenRequest = HeraSchema.closedStruct({
  form: TokenForm,
  /** The browser's `Origin` header, or null when there was none. */
  origin: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
});
export type TokenError =
  | "invalid_request"
  | "invalid_client"
  | "invalid_grant"
  | "invalid_scope"
  | "invalid_target"
  | "unauthorized_client"
  | "unsupported_grant_type";
export type TokenReply =
  | {
      readonly issued: true;
      readonly access_token: string;
      readonly scope: string;
      /** Only for a passenger's grant. Each works once. */
      readonly refresh_token?: string;
    }
  | { readonly issued: false; readonly error: TokenError; readonly description: string };

/** A public key set: the current signing key, and the one before it while its last tokens run out. */
export interface SigningKeys {
  readonly keys: readonly { readonly kty: "EC"; readonly crv: "P-256"; readonly x: string; readonly y: string; readonly kid: string }[];
}

// ── checkout ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export const IntentId = HeraSchema.brandedId("IntentId", /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/u);
export type IntentId = typeof IntentId.Type;

const crs = text("[A-Z]{3}", 3);
const clock = text("(?:[01]\\d|2[0-3]):[0-5]\\d", 5);
const words = (max: number) => text("[^\\p{Cc}]*[^\\s\\p{Cc}][^\\p{Cc}]*", max);
const wholePence = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000_000 }));
const LEGS_PER_TICKET = 20;
/** What a ticket is called: 11 capitals and digits. */
export const Utn = text("[A-Z0-9]{11}", 11);
/** What identifies one sale or change in the ticketing ledger. It never opens a ticket on its own. */
export const OrderKey = text("[A-Za-z0-9:_-]{16,256}", 256);

/** One single ticket for one adult, as the gateway priced it. A split ticket has a fare for each leg. */
const TicketOrder = HeraSchema.closedStruct({
  kind: Schema.Literal("ticket"),
  from: crs,
  fromName: words(80),
  to: crs,
  toName: words(80),
  date: text("\\d{4}-\\d{2}-\\d{2}", 10),
  /** The train that was priced. */
  departs: clock,
  arrives: clock,
  railcard: Schema.NullOr(RailcardCode),
  /** Whose refund and change rules the ticket will follow. Without one it follows Advance rules. */
  ticketBand: Schema.optionalKey(Schema.Literals(["advance", "offPeak", "anytime"])),
  legs: some(
    HeraSchema.closedStruct({ from: crs, to: crs, farePence: wholePence, ticketType: words(16), tocCode: text("[A-Z0-9]{2}", 2) }),
    LEGS_PER_TICKET,
  ),
});
const claim = {
  kind: Schema.Literal("delay_repay"),
  utn: Utn,
  from: crs,
  to: crs,
  boardAt: Schema.optionalKey(crs),
  alightAt: Schema.optionalKey(crs),
  leg: Schema.Literals(["outward", "return"]),
  serviceId: text("[A-Za-z0-9_+/=-]+", 64),
  /** When the train was due out, and how late it was when the app asked. */
  departs: clock,
  delayMinutes: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000 })),
};
/** A Delay Repay claim on one ticket, for one train. */
const ClaimOrder = HeraSchema.closedStruct({ ...claim, barcode233: text("[A-Z0-9]{233}", 233) });
export const CheckoutOrder = Schema.Union([TicketOrder, ClaimOrder]);
export type CheckoutOrder = typeof CheckoutOrder.Type;

export const NewCheckout = HeraSchema.closedStruct({
  clientId: ClientId,
  passenger: UserId,
  redirectUri: RedirectUri,
  /** The most this can move. For a ticket it is the fare. */
  maxPence: wholePence,
  order: CheckoutOrder,
});
const byCheckout = { intentId: IntentId, passenger: UserId };
/** @pragma:obj srn:obj:clients/checkout-intent#presented (entry) */
export const ByCheckout = HeraSchema.closedStruct(byCheckout);
export const CheckoutSettled = HeraSchema.closedStruct({ ...byCheckout, utn: Utn });
export const CheckoutOrderKey = HeraSchema.closedStruct({ ...byCheckout, reconcileKey: OrderKey });

export interface CheckoutOpened {
  readonly intentId: IntentId;
  readonly expiresAt: string;
}
/** What a purchase was for. Its passenger has just used it up. */
export interface SpentCheckout {
  readonly clientId: ClientId;
  readonly maxPence: number;
  readonly order: CheckoutOrder;
}
/** The order key bound to one checkout intent, for the gateway alone. */
export interface CheckoutOrderInfo {
  readonly status: "open" | "spent" | "settled" | "refunded";
  readonly reconcileKey: string | null;
}
/** Why there is nothing to approve. `settled` went through, `refunded` was refunded, and `used` may not have finished. */
export type CheckoutClosed = "app_not_active" | "expired" | "used" | "settled" | "refunded";
/** A purchase as its passenger sees it. The barcode of a claim stays here. */
export type CheckoutView =
  | {
      readonly kind: "ask";
      readonly name: string;
      /** The origin the passenger goes back to. The app's builder chose the name, so a page shows both. */
      readonly returnsTo: string;
      readonly expiresAt: string;
      readonly maxPence: number;
      readonly order: typeof TicketOrder.Type | Omit<typeof ClaimOrder.Type, "barcode233">;
    }
  | {
      readonly kind: "closed";
      readonly reason: CheckoutClosed;
      /** Where the browser goes with the reference. Only `settled` and `refunded` have one. */
      readonly back: string | null;
    };

export const ClientsCodes = HeraError.codes("open_gbr", {
  invalid_client: { status: 401, publicMessage: "This app is not registered" },
  contact_unverified: { status: 403, publicMessage: "This app's contact address is not confirmed yet" },
  client_suspended: { status: 403, publicMessage: "This app is suspended" },
  app_not_found: { status: 404, publicMessage: "You have no app with this id" },
  app_not_active: { status: 409, publicMessage: "This app is not active" },
  client_id_taken: { status: 409, publicMessage: "This app id has been used" },
  too_many_apps: { status: 409, publicMessage: "This account holds as many apps as it can" },
  mode_fixed: { status: 409, publicMessage: "An app keeps the kind it was registered as" },
  key_refused: { status: 422, publicMessage: "That is not a usable ES256 public key, or it is there twice" },
  loopback_refused: { status: 422, publicMessage: "Addresses on your own machine are not accepted here" },
  contact_refused: { status: 422, publicMessage: "That code did not work" },
  contact_confirmed: { status: 409, publicMessage: "This app's contact address is already confirmed" },
  github_required: { status: 403, publicMessage: "Link your GitHub account first" },
  github_refused: { status: 422, publicMessage: "GitHub did not confirm that account. Start again" },
  github_in_use: { status: 409, publicMessage: "That GitHub account is linked to another account here" },
  github_off: { status: 404, publicMessage: "GitHub accounts are not used here" },
  consent_refused: { status: 422, publicMessage: "That request cannot be agreed to. Start again from the app" },
  redirect_not_registered: { status: 422, publicMessage: "This app did not register that redirect address" },
  intent_not_found: { status: 404, publicMessage: "There is no such purchase to approve" },
  intent_used: { status: 409, publicMessage: "This purchase was already submitted. Start again from the app" },
  intent_expired: { status: 409, publicMessage: "This purchase ran out of time. Start again from the app" },
  builder_closed: { status: 403, publicMessage: "This account is closed" },
  unavailable: { status: 503, publicMessage: "App registration is unavailable. Try again later" },
});

export const Nothing = HeraSchema.closedStruct({});

export const ByPassenger = HeraSchema.closedStruct({ passenger: UserId });
export const GrantRevocation = HeraSchema.closedStruct({ passenger: UserId, clientId: ClientId });

/** One app a passenger lets act for them, however many times they agreed to it. */
export interface ConnectedApp {
  readonly clientId: ClientId;
  /** The app's builder chose it, so a page shows the origins too. */
  readonly name: string;
  readonly origins: readonly string[];
  readonly scopes: readonly Scope[];
  /** When the oldest grant still working was made, as an ISO 8601 instant. */
  readonly grantedAt: string;
}

type Rpc<Input, Output> = (input: Input, meta?: HeraRpcInvokeMeta) => Promise<HeraRpcResult<Output>>;

/** What the public door asks before it serves an app. */
export interface ClientsDirectory {
  /** Refused with `invalid_client` for an app nobody registered, or that was deleted. Any other app is answered with its status. */
  client: Rpc<typeof ClientRef.Encoded, ClientStanding>;
  originStanding: Rpc<typeof OriginQuery.Encoded, OriginStanding>;
  /** Answers a token request. No reply is held back or repeated: a code and a refresh token work once. */
  exchangeToken: Rpc<typeof TokenRequest.Encoded, TokenReply>;
  /**
   * Counts one call against an active app's day. A day that is used up is refused with `rate_limited`, and the seconds until
   * the next one.
   */
  spendQuota: Rpc<typeof QuotaSpend.Encoded, { readonly bucket: QuotaBucket }>;
  signingKeys: Rpc<typeof Nothing.Encoded, SigningKeys>;
}

/** `srn:door:open-gbr-clients/registry`. */
export interface ClientsBinding extends ClientsDirectory {
  /** The builder's apps. Reads the linked GitHub account again when it was last read over an hour ago. */
  builderPortal: Rpc<typeof ByBuilder.Encoded, BuilderPortal>;
  startGithubLink: Rpc<typeof ByBuilder.Encoded, { readonly authorizeUrl: string }>;
  /** Works once for each start, and only for the builder who started. */
  finishGithubLink: Rpc<typeof GithubProof.Encoded, GithubIdentity>;
  unlinkGithub: Rpc<typeof ByBuilder.Encoded, { readonly unlinked: true }>;

  listGrants: Rpc<typeof ByPassenger.Encoded, { readonly apps: readonly ConnectedApp[] }>;
  /** Ends every grant, code and refresh token one app holds for one passenger. Revoking what is not there succeeds. */
  revokeGrant: Rpc<typeof GrantRevocation.Encoded, { readonly revoked: true }>;

  /** The app starts as `pending_contact`. */
  registerApp: Rpc<typeof AppRegistration.Encoded, BuilderApp>;
  /** Replaces the details. A new contact address has to be confirmed before the app works again. */
  updateApp: Rpc<typeof AppUpdate.Encoded, BuilderApp>;
  startContact: Rpc<typeof ByApp.Encoded, ContactStarted>;
  verifyContact: Rpc<typeof ContactProof.Encoded, BuilderApp>;
  /** Erases all it held at once. Its id is never used again. */
  deleteApp: Rpc<typeof ByApp.Encoded, { readonly deleted: true }>;
  /** Ends every app of a builder whose account is gone, and lets go of their GitHub account. */
  closeBuilder: Rpc<typeof ByBuilder.Encoded, { readonly closing: true }>;

  consentView: Rpc<typeof ConsentRequest.Encoded, ConsentView>;
  /** Reads the request again, so that what is granted is never what a page sent. Answers where the browser goes next. */
  decideConsent: Rpc<typeof ConsentDecision.Encoded, { readonly to: string }>;

  /** Keeps a purchase for its passenger to approve. The app has to be active and the address one it registered. */
  openCheckout: Rpc<typeof NewCheckout.Encoded, CheckoutOpened>;
  /** These refuse everyone but the passenger it was opened for, in the words they use for one that never was. */
  checkoutView: Rpc<typeof ByCheckout.Encoded, CheckoutView>;
  /** Works once, and only while the app may still be served. */
  spendCheckout: Rpc<typeof ByCheckout.Encoded, SpentCheckout>;
  /** Binds the ticketing order key to a spent purchase once. A repeat with the same key changes nothing. */
  recordCheckoutOrder: Rpc<typeof CheckoutOrderKey.Encoded, { readonly recorded: true }>;
  /** Reads the intent's status and bound order key, for the gateway alone. */
  checkoutOrder: Rpc<typeof ByCheckout.Encoded, CheckoutOrderInfo>;
  /** Writes down what a spent purchase came to. */
  settleCheckout: Rpc<typeof CheckoutSettled.Encoded, { readonly settled: true }>;
  /** Marks a spent purchase as refunded. Repeats and calls after settlement change nothing. */
  refundCheckout: Rpc<typeof ByCheckout.Encoded, { readonly refunded: true }>;

  /** These three are for an operator. Nothing of a suspended app works from the next question asked about it, and its contact is told. */
  suspendApp: Rpc<typeof ClientRef.Encoded, ClientStanding>;
  reinstateApp: Rpc<typeof ClientRef.Encoded, ClientStanding>;
  /** What `deleteApp` does, whoever built the app. Repeating it changes nothing. */
  purgeApp: Rpc<typeof ClientRef.Encoded, ClientStanding>;
}
