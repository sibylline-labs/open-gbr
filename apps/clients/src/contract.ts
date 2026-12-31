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
 *  - Every input is closed and bounded, and every refusal text is fixed and names no value.
 */
import { HeraError } from "@sibylline-labs/hera/errors";
import type { HeraRpcInvokeMeta, HeraRpcResult } from "@sibylline-labs/hera/rpc";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Schema } from "effect";
import { EmailAddress, UserId } from "../../accounts/src/contract.ts";

export const ORIGINS_PER_CLIENT = 5;
export const REDIRECTS_PER_CLIENT = 5;
export const KEYS_PER_CLIENT = 2;
export const APPS_PER_BUILDER = 10;

export const ClientId = HeraSchema.brandedId("ClientId", /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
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

const about = { name: text("[^\\p{Cc}]*\\S[^\\p{Cc}]*", 64), contactEmail: EmailAddress };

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
  builder_closed: { status: 403, publicMessage: "This account is closed" },
  unavailable: { status: 503, publicMessage: "App registration is unavailable. Try again later" },
});

export const Nothing = HeraSchema.closedStruct({});

type Rpc<Input, Output> = (input: Input, meta?: HeraRpcInvokeMeta) => Promise<HeraRpcResult<Output>>;

/** What the public door asks. */
export interface ClientsDirectory {
  /** Refused with `invalid_client` for an app nobody registered, or that was deleted. Any other app is answered with its status. */
  client: Rpc<typeof ClientRef.Encoded, ClientStanding>;
  originStanding: Rpc<typeof OriginQuery.Encoded, OriginStanding>;
  /** Answers a token request. No reply is held back or repeated: a code and a refresh token work once. */
  exchangeToken: Rpc<typeof TokenRequest.Encoded, TokenReply>;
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

  /** For an operator. Nothing of the app works from the next question asked about it. */
  suspendApp: Rpc<typeof ClientRef.Encoded, ClientStanding>;
  reinstateApp: Rpc<typeof ClientRef.Encoded, ClientStanding>;
}
