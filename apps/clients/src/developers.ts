/**
 * What a builder does with their apps. The gateway has already read the builder's id from a live session.
 *
 * Invariants:
 *  - Where `GITHUB_OAUTH_CLIENT_ID` is set, no app is registered or changed without a linked GitHub account. Deleting an
 *    app and unlinking GitHub need none.
 *  - An app has a place on its builder's list before it exists, so a call that dies half way leaves an app that is
 *    listed, or a place that the portal clears.
 */
import { Hera } from "@sibylline-labs/hera";
import { sha256Hex } from "@sibylline-labs/hera/core";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Clock, Effect } from "effect";
import type { UserId } from "../../accounts/src/contract.ts";
import { setting } from "../../accounts/src/env.ts";
import { codeRoute } from "../../accounts/src/mail.ts";
import { randomSecret } from "../../accounts/src/secrets.ts";
import {
  type AppDetails,
  type AppRegistration,
  type AppUpdate,
  type BuilderPortal,
  type ByApp,
  type ByBuilder,
  ClientId,
  type ClientRef,
  ClientsCodes,
  type ClientStanding,
  type ContactProof,
  type ContactStarted,
  type GithubIdentity,
  type GithubProof,
  isLoopback,
} from "./contract.ts";
import type { ClientsEnv } from "./env.ts";
import { type GithubApp, githubRequired } from "./github.ts";
import { base64UrlSha256, usableKeys } from "./keys.ts";
import { log, misconfigured } from "./log.ts";
import { sendContactCode } from "./mail.ts";
import { builderOf, githubAccount, registeredClient } from "./namer.ts";

export const loopbackAllowed = (env: ClientsEnv): boolean => setting(env.CLIENTS_ALLOW_LOOPBACK) === "true";

/** What the schema cannot say: that a key is on its curve, and that this deployment takes a local address. */
const accepted = (env: ClientsEnv, details: AppDetails) =>
  Effect.gen(function* () {
    if (details.mode === "spa") {
      const local = [...details.origins, ...details.redirectUris].some(isLoopback);
      return local && !loopbackAllowed(env) ? yield* ClientsCodes.make("loopback_refused") : details;
    }
    const { auth } = details;
    if (auth.kind === "oidc") return details;
    const keys = yield* Effect.promise(() => usableKeys(auth.keys));
    return keys === null ? yield* ClientsCodes.make("key_refused") : { ...details, auth: { ...auth, keys } };
  });

/** The builder's GitHub account, asked about again when the last answer is old. GitHub not answering changes nothing. */
const recheckGithub = Hera.fn("clients.recheckGithub")(function* (
  env: ClientsEnv,
  app: GithubApp | null,
  builder: UserId,
) {
  const { github } = yield* builderOf(env, builder).builder({});
  if (github === null || app === null || !github.due) return github;
  const now = yield* app.lookUp(github.id);
  if (now === "unknown") return github;
  // Claimed again, since a release that was slow to arrive could have let go of it.
  if (now === "gone" || (yield* githubAccount(env, github.id).claim({ owner: builder })).owner !== builder) {
    yield* builderOf(env, builder).unlinkGithub({});
    return null;
  }
  yield* builderOf(env, builder).linkGithub(now);
  return now;
});

export const builderPortal = Hera.fn("clients.builderPortal")(function* (
  env: ClientsEnv,
  github: GithubApp | null,
  { builder }: typeof ByBuilder.Type,
) {
  const linked = yield* recheckGithub(env, github, builder);
  const own = builderOf(env, builder);
  const { apps: places } = yield* own.builder({});
  const apps = yield* Effect.forEach(
    places,
    ({ clientId, stale }) =>
      Effect.gen(function* () {
        const app = yield* registeredClient(env, clientId).read({ owner: builder });
        if (app === null && stale) yield* own.dropApp({ clientId });
        return app;
      }),
    { concurrency: 5 },
  );
  return {
    github: {
      required: githubRequired(env),
      linked: linked === null ? null : { login: linked.login, createdAt: linked.createdAt },
    },
    apps: apps.filter((app) => app !== null),
  } satisfies BuilderPortal;
});

const linkingApp = (env: ClientsEnv, app: GithubApp | null) => {
  if (!githubRequired(env)) return Effect.fail(ClientsCodes.make("github_off"));
  return app === null ? misconfigured("GITHUB_OAUTH_CLIENT_SECRET") : Effect.succeed(app);
};

export const startGithubLink = Hera.fn("clients.startGithubLink")(function* (
  env: ClientsEnv,
  github: GithubApp | null,
  { builder }: typeof ByBuilder.Type,
) {
  const app = yield* linkingApp(env, github);
  const [state, verifier] = [randomSecret(), randomSecret()];
  const stateHash = yield* Effect.promise(() => sha256Hex(state));
  yield* builderOf(env, builder).openState({ stateHash, verifier });
  return { authorizeUrl: app.authorizeUrl(state, yield* Effect.promise(() => base64UrlSha256(verifier))) };
});

/** Claimed before it is linked, so that two builders who bring the same account at once cannot both keep it. */
export const finishGithubLink = Hera.fn("clients.finishGithubLink")(function* (
  env: ClientsEnv,
  github: GithubApp | null,
  { builder, code, state }: typeof GithubProof.Type,
) {
  const app = yield* linkingApp(env, github);
  const own = builderOf(env, builder);
  const stateHash = yield* Effect.promise(() => sha256Hex(state));
  const { verifier } = yield* own.spendState({ stateHash });
  if (verifier === null) return yield* ClientsCodes.make("github_refused");
  const profile = yield* app.whoIs(code, verifier);
  const { owner } = yield* githubAccount(env, profile.id).claim({ owner: builder });
  if (owner !== builder) return yield* ClientsCodes.make("github_in_use");
  yield* own.linkGithub(profile);
  return { login: profile.login, createdAt: profile.createdAt } satisfies GithubIdentity;
});

export const unlinkGithub = (env: ClientsEnv, { builder }: typeof ByBuilder.Type) =>
  builderOf(env, builder).unlinkGithub({});

export const registerApp = Hera.fn("clients.registerApp")(function* (
  env: ClientsEnv,
  { builder, app }: typeof AppRegistration.Type,
) {
  const details = yield* accepted(env, app);
  const clientId = ClientId.make(HeraSchema.mintUlid(yield* Clock.currentTimeMillis));
  yield* builderOf(env, builder).addApp({ clientId, needsGithub: githubRequired(env) });
  const own = registeredClient(env, clientId);
  yield* own.register({ owner: builder, details });
  return (yield* own.read({ owner: builder })) ?? (yield* ClientsCodes.make("builder_closed"));
});

export const updateApp = Hera.fn("clients.updateApp")(function* (
  env: ClientsEnv,
  { builder, clientId, app }: typeof AppUpdate.Type,
) {
  yield* builderOf(env, builder).admit({ needsGithub: githubRequired(env) });
  return yield* registeredClient(env, clientId).update({ owner: builder, details: yield* accepted(env, app) });
});

/** The code is counted before it is made. One that could not be made or sent is not. */
export const startContact = Hera.fn("clients.startContact")(function* (
  env: ClientsEnv,
  mailer: SendEmail | undefined,
  { builder, clientId }: typeof ByApp.Type,
) {
  const route = codeRoute(env, mailer);
  if (route === null) return yield* misconfigured("EMAIL_FROM");
  const own = builderOf(env, builder);
  const app = registeredClient(env, clientId);
  const counted = yield* own.countCode({ needsGithub: githubRequired(env) });
  const { id, code, to } = yield* app
    .issueCode({ owner: builder })
    .pipe(Effect.tapError(() => own.uncountCode({ id: counted.id })));
  if (route.via === "caller") return { sent: true, devCode: code } satisfies ContactStarted;
  yield* sendContactCode(route.mailer, route.from, { to, code }).pipe(
    Effect.catch((name: string) =>
      Effect.gen(function* () {
        yield* log.error("clients.email_failed", { error_name: name });
        yield* app.withdrawCode({ id });
        yield* own.uncountCode({ id: counted.id });
        return yield* ClientsCodes.make("unavailable");
      }),
    ),
  );
  return { sent: true } satisfies ContactStarted;
});

export const verifyContact = Hera.fn("clients.verifyContact")(function* (
  env: ClientsEnv,
  { builder, clientId, code }: typeof ContactProof.Type,
) {
  yield* builderOf(env, builder).admit({ needsGithub: githubRequired(env) });
  return yield* registeredClient(env, clientId).redeemCode({ owner: builder, code });
});

/** The app goes first. Its place on the list, if this dies in between, is cleared by the portal. */
export const deleteApp = Hera.fn("clients.deleteApp")(function* (
  env: ClientsEnv,
  { builder, clientId }: typeof ByApp.Type,
) {
  yield* registeredClient(env, clientId).retire({ owner: builder, evenUnknown: false });
  yield* builderOf(env, builder).dropApp({ clientId });
  return { deleted: true as const };
});

/** The same for an operator, who is not asked whose app it is. */
export const purgeApp = Hera.fn("clients.purgeApp")(function* (env: ClientsEnv, { clientId }: ClientRef) {
  const { owner } = yield* registeredClient(env, clientId).purge({});
  if (owner !== null) yield* builderOf(env, owner).dropApp({ clientId });
  // What a retired app was is gone. `bff` is the kind with no origin to answer to.
  return { clientId, mode: "bff", status: "deleted_retired", origins: [] } satisfies ClientStanding;
});

export const closeBuilder = (env: ClientsEnv, { builder }: typeof ByBuilder.Type) => builderOf(env, builder).close({});
