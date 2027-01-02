/** The Worker's one door, wired from `pragma.ts`: what the gateway may ask for at `registry`. */
import { Hera } from "@sibylline-labs/hera";
import { Effect } from "effect";
import service from "../pragma.ts";
import * as checkout from "./checkout.ts";
import {
  type AppRegistration,
  type AppUpdate,
  type ByApp,
  type ByBuilder,
  type ByCheckout,
  type ByPassenger,
  type CheckoutOrderKey,
  type CheckoutSettled,
  type ClientRef,
  ClientsCodes,
  type ClientStanding,
  type ConsentDecision,
  type ConsentRequest,
  type ContactProof,
  type GithubProof,
  type GrantRevocation,
  isLoopback,
  type NewCheckout,
  type OriginQuery,
  type OriginStanding,
  type QuotaSpend,
  type TokenRequest,
} from "./contract.ts";
import * as developers from "./developers.ts";
import type { ClientsEnv } from "./env.ts";
import { type GithubApp, githubApp } from "./github.ts";
import { registeredClient, registeredOrigin } from "./namer.ts";
import * as oauth from "./oauth.ts";
import { type PlatformKeySets, platformKeySets } from "./proof.ts";

const findClient = Hera.fn("Clients.client")(function* (env: ClientsEnv, { clientId }: ClientRef) {
  const app = yield* registeredClient(env, clientId).credentials({});
  if (app === null) return yield* ClientsCodes.make("invalid_client");
  const { status, details } = app;
  return { clientId, mode: details.mode, status, origins: details.mode === "spa" ? details.origins : [] } satisfies ClientStanding;
});

/** An origin's own list can be a moment old, so each app on it is asked, until one says yes. */
const findOrigin = Hera.fn("Clients.originStanding")(function* (env: ClientsEnv, { origin }: OriginQuery) {
  const unknown: OriginStanding = { registered: false };
  if (isLoopback(origin) && !developers.loopbackAllowed(env)) return unknown;
  const held = yield* Effect.promise(() => registeredOrigin(env, origin));
  for (const clientId of yield* held.listed({})) {
    const app = yield* registeredClient(env, clientId).standing({});
    if (app?.status === "active" && (app.origins as readonly string[]).includes(origin)) return { registered: true };
  }
  return unknown;
});

const operations = (
  env: ClientsEnv,
  mailer: SendEmail | undefined,
  github: GithubApp | null,
  keySets: PlatformKeySets,
) => ({
  client: (ref: ClientRef) => findClient(env, ref),
  originStanding: (query: OriginQuery) => findOrigin(env, query),
  listGrants: (body: typeof ByPassenger.Type) => oauth.connectedApps(env, body),
  revokeGrant: (body: typeof GrantRevocation.Type) => oauth.revokeApp(env, body),
  builderPortal: (body: typeof ByBuilder.Type) => developers.builderPortal(env, github, body),
  startGithubLink: (body: typeof ByBuilder.Type) => developers.startGithubLink(env, github, body),
  finishGithubLink: (body: typeof GithubProof.Type) => developers.finishGithubLink(env, github, body),
  unlinkGithub: (body: typeof ByBuilder.Type) => developers.unlinkGithub(env, body),
  registerApp: (body: typeof AppRegistration.Type) => developers.registerApp(env, body),
  updateApp: (body: typeof AppUpdate.Type) => developers.updateApp(env, body),
  startContact: (body: typeof ByApp.Type) => developers.startContact(env, mailer, body),
  verifyContact: (body: typeof ContactProof.Type) => developers.verifyContact(env, body),
  deleteApp: (body: typeof ByApp.Type) => developers.deleteApp(env, body),
  closeBuilder: (body: typeof ByBuilder.Type) => developers.closeBuilder(env, body),
  consentView: (body: typeof ConsentRequest.Type) => oauth.consentView(env, body),
  decideConsent: (body: typeof ConsentDecision.Type) => oauth.decideConsent(env, body),
  exchangeToken: (body: typeof TokenRequest.Type) => oauth.exchangeToken(env, keySets, body),
  spendQuota: ({ clientId, kind }: typeof QuotaSpend.Type) => registeredClient(env, clientId).spend({ kind }),
  signingKeys: () => oauth.signingKeys(env),
  openCheckout: (body: typeof NewCheckout.Type) => checkout.openCheckout(env, body),
  checkoutView: (body: typeof ByCheckout.Type) => checkout.checkoutView(env, body),
  spendCheckout: (body: typeof ByCheckout.Type) => checkout.spendCheckout(env, body),
  recordCheckoutOrder: (body: typeof CheckoutOrderKey.Type) => checkout.recordCheckoutOrder(env, body),
  checkoutOrder: (body: typeof ByCheckout.Type) => checkout.checkoutOrder(env, body),
  settleCheckout: (body: typeof CheckoutSettled.Type) => checkout.settleCheckout(env, body),
  refundCheckout: (body: typeof ByCheckout.Type) => checkout.refundCheckout(env, body),
  suspendApp: (ref: ClientRef) => Effect.andThen(registeredClient(env, ref.clientId).suspend({}), findClient(env, ref)),
  reinstateApp: (ref: ClientRef) => Effect.andThen(registeredClient(env, ref.clientId).reinstate({}), findClient(env, ref)),
  purgeApp: (ref: ClientRef) => developers.purgeApp(env, ref),
});

const clients = Hera.createWorker<ClientsEnv>()(
  service,
  { registry: ({ env, clients: { mail, github, keySets } }) => Effect.succeed(operations(env, mail, github, keySets)) },
  {
    clients: { mail: (env: ClientsEnv) => env.EMAIL, github: githubApp, keySets: () => platformKeySets },
    singleTenant: { because: "The tenant is an app, checked by its own object against the builder the gateway names. There is no org." },
  },
);

/** Runs one operation through `srn:door:open-gbr-clients/registry`. */
export const registry = <A, E>(env: ClientsEnv, run: (door: ReturnType<typeof operations>) => Effect.Effect<A, E>) =>
  Effect.flatMap(clients.dispatch("registry", { env, org: null }), run);
