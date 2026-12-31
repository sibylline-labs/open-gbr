/**
 * Passenger sign-in and account routes over the accounts Worker's binding.
 *
 * Invariants:
 *  - A bearer stops here. Only the user it claims and its hash go to the accounts Worker, which checks them.
 *  - Every public POST is counted against its caller's network before the accounts Worker hears of it. With no
 *    limiter, it is refused.
 */
import * as Effect from "effect/Effect";
import { Hera, type HeraRateLimitBinding, HeraRateLimit, resolveRequestId } from "@sibylline-labs/hera";
import { rpcBoundary } from "@sibylline-labs/hera/v1";
import {
  type AccountsBinding,
  AccountsCodes,
  EmailStart,
  EmailVerify,
  PasskeyAssertion,
  PasskeyRegistration,
  presentBearer,
  TicketImport,
} from "../../accounts/src/contract.ts";

const SERVICE = "open-gbr-gateway";
const MAX_BODY_BYTES = 65_536;
/** Twelve tickets, each with a barcode and the trip it was bought for. */
const MAX_IMPORT_BYTES = 262_144;
const LIMIT_PERIOD_SECONDS = 60;

/** @pragma:obj srn:obj:accounts/session#presented (entry) */
export type PresentedBearer = string;

export interface AccountsEnv {
  /** Account routes answer 503 without it; every other route is unaffected. */
  readonly ACCOUNTS?: AccountsBinding;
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

const count = (request: Request, limiter: HeraRateLimitBinding | undefined) =>
  HeraRateLimit.binding(
    limiter,
    `${new URL(request.url).pathname}:${clientNetwork(request.headers.get("cf-connecting-ip"))}`,
    { onUnavailable: "refuse", retryAfterSeconds: LIMIT_PERIOD_SECONDS },
  );

/** Public sign-in routes, and account routes that need `Authorization: Bearer`. */
export function makeAccountsRoutes(getEnv: () => AccountsEnv) {
  const accounts = rpcBoundary(
    { to: "srn:door:open-gbr-accounts/passenger", in: ["srn:obj:accounts/session#presented"] },
    () => {
      const { ACCOUNTS } = getEnv();
      if (ACCOUNTS === undefined) throw new Error("ACCOUNTS is not bound");
      return ACCOUNTS;
    },
    { service: "accounts", codes: [AccountsCodes], propagate: true },
  );

  const counted = (request: Request) => count(request, getEnv().SIGN_IN_LIMIT);

  const presented = Hera.fn("Gateway.presentedSession")(function* (request: Request) {
    const bearer: PresentedBearer = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
    const claim = yield* Effect.promise(() => presentBearer(bearer));
    return claim ?? (yield* AccountsCodes.make("unauthenticated"));
  });

  const post = { method: "POST", service: SERVICE, maxBodyBytes: MAX_BODY_BYTES } as const;
  const get = { method: "GET", service: SERVICE } as const;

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
      handler: ({ request, body }) => Effect.andThen(count(request, getEnv().EMAIL_LIMIT), accounts.startEmail(body)),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.verifyEmail",
      path: "/v1/auth/email/verify",
      body: EmailVerify,
      handler: ({ request, body }) => Effect.andThen(counted(request), accounts.verifyEmail(body)),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.signOut",
      path: "/v1/auth/sign-out",
      handler: ({ request }) => Effect.flatMap(presented(request), (claim) => accounts.signOut(claim)),
    }),
    Hera.publicRoute({
      ...get,
      name: "Gateway.account",
      path: "/v1/account",
      handler: ({ request }) => Effect.flatMap(presented(request), (claim) => accounts.account(claim)),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.startPasskeyEnrolment",
      path: "/v1/account/passkeys/start",
      handler: ({ request }) => Effect.flatMap(presented(request), (claim) => accounts.startPasskeyEnrolment(claim)),
    }),
    Hera.publicRoute({
      ...post,
      name: "Gateway.finishPasskeyEnrolment",
      path: "/v1/account/passkeys/finish",
      body: PasskeyRegistration,
      handler: ({ request, body }) =>
        Effect.flatMap(presented(request), (claim) =>
          accounts.finishPasskeyEnrolment({ presented: claim, registration: body }),
        ),
    }),
    Hera.publicRoute({
      ...get,
      name: "Gateway.tickets",
      path: "/v1/account/tickets",
      handler: ({ request }) => Effect.flatMap(presented(request), (claim) => accounts.tickets(claim)),
    }),
    Hera.publicRoute({
      ...post,
      maxBodyBytes: MAX_IMPORT_BYTES,
      name: "Gateway.importTickets",
      path: "/v1/account/tickets/import",
      body: TicketImport,
      handler: ({ request, body }) =>
        Effect.andThen(
          counted(request),
          Effect.flatMap(presented(request), (claim) => accounts.importTickets({ presented: claim, import: body })),
        ),
    }),
    Hera.publicRoute({
      ...get,
      name: "Gateway.passkeySigners",
      path: "/v1/account/signers",
      handler: ({ request }) => Effect.flatMap(presented(request), (claim) => accounts.passkeySigners(claim)),
    }),
  ]);
  return (request: Request): Promise<Response> =>
    router(request, { heraCtx: { requestId: resolveRequestId(request, undefined, "external") } });
}
