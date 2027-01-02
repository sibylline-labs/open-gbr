/**
 * Passenger sign-in and account routes over the accounts Worker's binding.
 *
 * Invariants:
 *  - A bearer stops here. Only the user it claims and its hash go to the accounts Worker, which checks them.
 *  - An emailed code is asked for and redeemed in the name of the caller's network, which comes from the runtime's header
 *    and never from the body.
 *  - Every public POST is counted against its caller's network before the accounts Worker hears of it. With no
 *    limiter, it is refused.
 *  - What makes a browser known to an address comes in a header. One that is not well formed is left out, and refuses nobody.
 *  - A request that names a passenger other than its bearer's is refused before any Worker hears of it. The web Worker
 *    sends no write in a session without a name.
 *  - A deleted account takes its apps with it.
 */
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { Hera, type HeraRateLimitBinding, HeraRateLimit } from "@sibylline-labs/hera";
import {
  AccountsCodes,
  AssistProfile,
  CommuteInput,
  ConsentChange,
  CredentialId,
  DelayRepayPreference,
  EmailStart,
  EmailVerify,
  KnownBrowser,
  offerKnown,
  PasskeyAssertion,
  PasskeyName,
  PasskeyRegistration,
  presentBearer,
  RailcardCode,
  RailcardInput,
  TicketImport,
} from "../../accounts/src/contract.ts";
import { PASSENGER_HEADER } from "../../accounts/src/passenger-header.ts";
import { ClientId } from "../../clients/src/contract.ts";
import type { GatewayClients } from "./clients.ts";
import { serveAtEdge } from "./edge.ts";

const SERVICE = "open-gbr-gateway";
const MAX_BODY_BYTES = 65_536;
/** Twelve tickets, each with a barcode and the trip it was bought for. */
const MAX_IMPORT_BYTES = 262_144;
const LIMIT_PERIOD_SECONDS = 60;
const CLOSE_AGAIN = Schedule.exponential("100 millis");

/** @pragma:obj srn:obj:accounts/session#presented (entry) */
export type PresentedBearer = string;
/** Holds the `known` of an earlier sign-in by email. */
const KNOWN_BROWSER_HEADER = "x-open-gbr-known";

export interface AccountsEnv {
  readonly SIGN_IN_LIMIT?: HeraRateLimitBinding;
  readonly EMAIL_LIMIT?: HeraRateLimitBinding;
}

export const isAccountsPath = (pathname: string): boolean =>
  pathname.startsWith("/v1/auth/") || pathname === "/v1/account" || pathname.startsWith("/v1/account/");

const groups = (part: string): readonly string[] => (part === "" ? [] : part.split(":"));

/** What to count a caller by: an IPv4 address, or the /64 that one home or phone is given in IPv6. */
export function clientNetwork(address: string | null): string {
  if (address === null || !address.includes(":")) return address ?? "unknown";
  const [head = "", tail] = address.toLowerCase().split("::");
  const [left, right] = [groups(head), groups(tail ?? "")];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const prefix = [...left, ...Array<string>(zeros).fill("0"), ...right].slice(0, 4);
  return `${prefix.map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

export const networkOf = (request: Request): string => clientNetwork(request.headers.get("cf-connecting-ip"));

const knownBrowser = (request: Request): KnownBrowser | undefined => {
  const known = request.headers.get(KNOWN_BROWSER_HEADER);
  return Schema.is(KnownBrowser)(known) ? known : undefined;
};

/** Counts one try at `route`, which is the request's own path unless that path names a thing. */
export const count = (
  request: Request,
  limiter: HeraRateLimitBinding | undefined,
  route = new URL(request.url).pathname,
) =>
  HeraRateLimit.binding(
    limiter,
    `${route}:${networkOf(request)}`,
    { onUnavailable: "refuse", retryAfterSeconds: LIMIT_PERIOD_SECONDS },
  );

/** The claim in a request's bearer, for the accounts Worker to check. */
export const presentedSession = Hera.fn("Gateway.presentedSession")(function* (request: Request) {
  const bearer: PresentedBearer = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
  const claim = yield* Effect.promise(() => presentBearer(bearer));
  return claim ?? (yield* AccountsCodes.make("unauthenticated"));
});

type Claim = Effect.Success<ReturnType<typeof presentedSession>>;

/** The claim in a request's bearer, unless the request was meant for another passenger. */
export const namedSession = Hera.fn("Gateway.namedSession")(function* (request: Request) {
  const claim = yield* presentedSession(request);
  const named = request.headers.get(PASSENGER_HEADER);
  return named === null || named === claim.userId ? claim : yield* AccountsCodes.make("passenger_changed");
});

/** Public sign-in routes, and account routes that need `Authorization: Bearer`. */
export function makeAccountsRoutes({
  env,
  clients: { accounts, registry },
}: {
  readonly env: AccountsEnv;
  readonly clients: Pick<GatewayClients, "accounts" | "registry">;
}) {
  const counted = (request: Request) => count(request, env.SIGN_IN_LIMIT);

  /**
   * Runs `use` for the member behind the request's bearer. A route with a `limit` is counted against the caller's
   * network first, so that a refusal comes before the bearer is read. Its `route` is fixed, never the request's path:
   * a path that names a thing would give each thing its own allowance.
   */
  const asMember = <A, E, R>(
    request: Request,
    use: (claim: Claim) => Effect.Effect<A, E, R>,
    limit?: { readonly route: string },
  ) => {
    const member = Effect.flatMap(namedSession(request), use);
    return limit === undefined ? member : Effect.andThen(count(request, env.SIGN_IN_LIMIT, limit.route), member);
  };

  /**
   * Deletes the account, then its apps. The clients Worker is asked something first, so that an account is not deleted
   * while its apps cannot be. Once it has heard, it finishes by itself.
   */
  const deleteAccount = Hera.fn("Gateway.deleteAccount")(function* (claim: Claim) {
    const { userId } = yield* accounts.account(claim);
    yield* registry.builderPortal({ builder: userId });
    const deleted = yield* accounts.deleteAccount(claim);
    yield* registry.closeBuilder({ builder: userId }).pipe(Effect.retry({ times: 3, schedule: CLOSE_AGAIN }));
    return deleted;
  });

  /** Whose grants these are comes from the live session, never from the request. */
  const passengerOf = (claim: Claim) => Effect.map(accounts.account(claim), ({ userId }) => userId);

  const post = { method: "POST", service: SERVICE, maxBodyBytes: MAX_BODY_BYTES } as const;
  const get = { method: "GET", service: SERVICE } as const;
  const put = { method: "PUT", service: SERVICE, maxBodyBytes: MAX_BODY_BYTES } as const;
  const patch = { method: "PATCH", service: SERVICE, maxBodyBytes: MAX_BODY_BYTES } as const;
  const del = { method: "DELETE", service: SERVICE } as const;

  const router = Hera.router([
    Hera.publicRoute({
      ...get,
      name: "Gateway.signInMethods",
      path: "/v1/auth/methods",
      handler: () => accounts.signInMethods(),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.startPasskeyRegister",
      path: "/v1/auth/passkey/register/start",
      handler: ({ request }) => Effect.andThen(counted(request), accounts.startPasskeyRegister()),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.finishPasskeyRegister",
      path: "/v1/auth/passkey/register/finish",
      body: PasskeyRegistration,
      handler: ({ request, body }) => Effect.andThen(counted(request), accounts.finishPasskeyRegister(body)),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.startPasskeySignIn",
      path: "/v1/auth/passkey/start",
      handler: ({ request }) => Effect.andThen(counted(request), accounts.startPasskeySignIn()),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.verifyPasskeySignIn",
      path: "/v1/auth/passkey/verify",
      body: PasskeyAssertion,
      handler: ({ request, body }) => Effect.andThen(counted(request), accounts.verifyPasskeySignIn(body)),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.startEmail",
      path: "/v1/auth/email/start",
      body: EmailStart,
      handler: ({ request, body }) =>
        Effect.andThen(
          count(request, env.EMAIL_LIMIT),
          offerKnown(knownBrowser(request), (offered) =>
            accounts.startEmail({ ...body, network: networkOf(request), ...offered }),
          ),
        ),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.verifyEmail",
      path: "/v1/auth/email/verify",
      body: EmailVerify,
      handler: ({ request, body }) =>
        Effect.andThen(counted(request), accounts.verifyEmail({ ...body, network: networkOf(request) })),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.signOut",
      path: "/v1/auth/sign-out",
      handler: ({ request }) => asMember(request, (claim) => accounts.signOut(claim)),
    }),
    Hera.publicRoute({
      ...get,
      name: "Gateway.account",
      path: "/v1/account",
      handler: ({ request }) => asMember(request, (claim) => accounts.account(claim)),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.startPasskeyEnrolment",
      path: "/v1/account/passkeys/start",
      handler: ({ request }) => asMember(request, (claim) => accounts.startPasskeyEnrolment(claim)),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.finishPasskeyEnrolment",
      path: "/v1/account/passkeys/finish",
      body: PasskeyRegistration,
      handler: ({ request, body }) =>
        asMember(request, (claim) => accounts.finishPasskeyEnrolment({ presented: claim, registration: body })),
    }),
    Hera.publicRoute({
      ...del,
      name: "Gateway.removePasskey",
      path: "/v1/account/passkeys/:id",
      params: Schema.Struct({ id: CredentialId }),
      handler: ({ request, params }) =>
        asMember(request, (claim) => accounts.removePasskey({ presented: claim, id: params.id }), { route: "/v1/account/passkeys" }),
    }),
    Hera.publicRoute({
      ...patch,
      name: "Gateway.renamePasskey",
      path: "/v1/account/passkeys/:id",
      params: Schema.Struct({ id: CredentialId }),
      body: PasskeyName,
      handler: ({ request, params, body }) =>
        asMember(request, (claim) => accounts.renamePasskey({ presented: claim, id: params.id, label: body.label }), { route: "/v1/account/passkeys" }),
    }),
    Hera.publicRoute({
      ...get,
      name: "Gateway.tickets",
      path: "/v1/account/tickets",
      handler: ({ request }) => asMember(request, (claim) => accounts.tickets(claim)),
    }),
    Hera.publicRoute({
      ...post,
      maxBodyBytes: MAX_IMPORT_BYTES,
      name: "Gateway.importTickets",
      path: "/v1/account/tickets/import",
      body: TicketImport,
      handler: ({ request, body }) =>
        asMember(request, (claim) => accounts.importTickets({ presented: claim, import: body }), { route: "/v1/account/tickets/import" }),
    }),
    Hera.publicRoute({
      ...del,
      name: "Gateway.deleteAccount",
      path: "/v1/account",
      handler: ({ request }) => asMember(request, deleteAccount, { route: "/v1/account" }),
    }),
    Hera.publicRoute({
      ...get,
      name: "Gateway.exportAccount",
      path: "/v1/account/export",
      handler: ({ request }) => asMember(request, (claim) => accounts.exportAccount(claim)),
    }),
    Hera.publicRoute({
      ...get,
      name: "Gateway.connectedApps",
      path: "/v1/account/apps",
      handler: ({ request }) => asMember(request, (claim) => Effect.flatMap(passengerOf(claim), (passenger) => registry.listGrants({ passenger }))),
    }),
    Hera.publicRoute({
      ...del,
      name: "Gateway.revokeApp",
      path: "/v1/account/apps/:clientId",
      params: Schema.Struct({ clientId: ClientId }),
      handler: ({ request, params }) =>
        asMember(
          request,
          (claim) =>
            Effect.flatMap(passengerOf(claim), (passenger) => registry.revokeGrant({ passenger, clientId: params.clientId })),
          { route: "/v1/account/apps" },
        ),
    }),
    Hera.publicRoute({
      ...get,
      name: "Gateway.consents",
      path: "/v1/account/consents",
      handler: ({ request }) => asMember(request, (claim) => accounts.consents(claim)),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.recordConsent",
      path: "/v1/account/consents",
      body: ConsentChange,
      handler: ({ request, body }) =>
        asMember(request, (claim) => accounts.recordConsent({ presented: claim, change: body }), { route: "/v1/account/consents" }),
    }),
    Hera.publicRoute({
      ...get,
      name: "Gateway.railcards",
      path: "/v1/account/railcards",
      handler: ({ request }) => asMember(request, (claim) => accounts.railcards(claim)),
    }),
    Hera.publicRoute({
      ...put,
      name: "Gateway.saveRailcard",
      path: "/v1/account/railcards",
      body: RailcardInput,
      handler: ({ request, body }) =>
        asMember(request, (claim) => accounts.saveRailcard({ presented: claim, railcard: body }), { route: "/v1/account/railcards" }),
    }),
    Hera.publicRoute({
      ...del,
      name: "Gateway.removeRailcard",
      path: "/v1/account/railcards/:code",
      params: Schema.Struct({ code: RailcardCode }),
      handler: ({ request, params }) =>
        asMember(request, (claim) => accounts.removeRailcard({ presented: claim, code: params.code }), { route: "/v1/account/railcards" }),
    }),
    Hera.publicRoute({
      ...get,
      name: "Gateway.commutes",
      path: "/v1/account/commutes",
      handler: ({ request }) => asMember(request, (claim) => accounts.commutes(claim)),
    }),
    Hera.publicRoute({
      ...put,
      name: "Gateway.saveCommute",
      path: "/v1/account/commutes",
      body: CommuteInput,
      handler: ({ request, body }) =>
        asMember(request, (claim) => accounts.saveCommute({ presented: claim, commute: body }), { route: "/v1/account/commutes" }),
    }),
    Hera.publicRoute({
      ...del,
      name: "Gateway.removeCommute",
      path: "/v1/account/commutes/:id",
      params: Schema.Struct({ id: Schema.String }),
      handler: ({ request, params }) =>
        asMember(request, (claim) => accounts.removeCommute({ presented: claim, id: params.id }), { route: "/v1/account/commutes" }),
    }),
    Hera.publicRoute({
      ...get,
      name: "Gateway.assistProfile",
      path: "/v1/account/assist-profile",
      handler: ({ request }) => asMember(request, (claim) => accounts.assistProfile(claim)),
    }),
    Hera.publicRoute({
      ...put,
      name: "Gateway.saveAssistProfile",
      path: "/v1/account/assist-profile",
      body: AssistProfile,
      handler: ({ request, body }) =>
        asMember(request, (claim) => accounts.saveAssistProfile({ presented: claim, profile: body }), { route: "/v1/account/assist-profile" }),
    }),
    Hera.publicRoute({
      ...get,
      name: "Gateway.delayRepayPreference",
      path: "/v1/account/delay-repay",
      handler: ({ request }) => asMember(request, (claim) => accounts.delayRepay(claim)),
    }),
    Hera.publicRoute({
      ...put,
      name: "Gateway.saveDelayRepayPreference",
      path: "/v1/account/delay-repay",
      body: DelayRepayPreference,
      handler: ({ request, body }) =>
        asMember(request, (claim) => accounts.saveDelayRepay({ presented: claim, preference: body }), { route: "/v1/account/delay-repay" }),
    }),
    Hera.publicRoute({
      ...get,
      name: "Gateway.passkeySigners",
      path: "/v1/account/signers",
      handler: ({ request }) => asMember(request, (claim) => accounts.passkeySigners(claim)),
    }),
  ]);
  return serveAtEdge(router);
}
