/**
 * GitHub, declared as `clients.github` in `pragma.ts`: whose account a builder has, and whether it still exists.
 *
 * Invariants:
 *  - The access token is used for one read and dropped. It is never stored, logged or returned.
 *  - An account is known by its number. A login can be renamed and taken by somebody else.
 */
import { HeraHttp } from "@sibylline-labs/hera/http";
import { HeraError } from "@sibylline-labs/hera/errors";
import { Effect, Schema } from "effect";
import { setting } from "../../accounts/src/env.ts";
import { ClientsCodes } from "./contract.ts";
import type { ClientsEnv } from "./env.ts";
import { log } from "./log.ts";

const AUTHORIZE = "https://github.com/login/oauth/authorize";
const TOKEN = "https://github.com/login/oauth/access_token";
const API = "https://api.github.com";
export const CALLBACK_PATH = "/api/developers/github/callback";

/** GitHub refuses a call that names no agent. */
const HEADERS = { accept: "application/json", "user-agent": "open-gbr" };

const Token = Schema.Struct({ access_token: Schema.optionalKey(Schema.String) });
const Profile = Schema.Struct({
  id: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })),
  login: Schema.String.check(Schema.isMaxLength(64)),
  created_at: Schema.String.check(Schema.isMaxLength(32)),
});

export interface GithubProfile {
  readonly id: number;
  readonly login: string;
  readonly createdAt: string;
}
const profileOf = ({ id, login, created_at }: typeof Profile.Type): GithubProfile => ({ id, login, createdAt: created_at });

const statusOf = (error: unknown): number | undefined => {
  const status = (error as { readonly status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
};
const failed = (step: string, error: unknown) => log.warn("clients.github_failed", { step, status: statusOf(error) ?? 0 });

/** Whether a builder needs a GitHub account here. */
export const githubRequired = (env: ClientsEnv): boolean => setting(env.GITHUB_OAUTH_CLIENT_ID) !== null;

/** Null until the id, the secret and the site's address are all set. */
export function githubApp(env: ClientsEnv) {
  const [id, secret, site] = [env.GITHUB_OAUTH_CLIENT_ID, env.GITHUB_OAUTH_CLIENT_SECRET, env.PASSKEY_ORIGIN].map(setting);
  if (!id || !secret || !site) return null;
  const callback = site + CALLBACK_PATH;
  return {
    authorizeUrl: (state: string, challenge: string): string =>
      `${AUTHORIZE}?${new URLSearchParams({
        client_id: id,
        redirect_uri: callback,
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      })}`,

    /** Whose account a returned code speaks for. GitHub answers a bad code with a 200 that holds no token. */
    whoIs: (code: string, verifier: string) =>
      Effect.gen(function* () {
        const { data: token } = yield* HeraHttp.request({
          url: TOKEN,
          method: "POST",
          headers: HEADERS,
          body: { client_id: id, client_secret: secret, code, redirect_uri: callback, code_verifier: verifier },
          schema: Token,
          redirect: "refuse",
        });
        if (token.access_token === undefined) return yield* ClientsCodes.make("github_refused");
        const { data: profile } = yield* HeraHttp.request({
          url: `${API}/user`,
          headers: { ...HEADERS, authorization: `Bearer ${token.access_token}` },
          schema: Profile,
          redirect: "refuse",
        });
        return profileOf(profile);
      }).pipe(
        Effect.catch((error) =>
          HeraError.is(error)
            ? Effect.fail(error)
            : Effect.andThen(failed("link", error), Effect.fail(ClientsCodes.make("unavailable"))),
        ),
      ),

    /** The account as it is now, `"gone"` when GitHub has none, or `"unknown"` when GitHub did not say. */
    lookUp: (account: number): Effect.Effect<GithubProfile | "gone" | "unknown"> =>
      HeraHttp.request({
        url: `${API}/user/${account}`,
        headers: { ...HEADERS, authorization: `Basic ${btoa(`${id}:${secret}`)}` },
        schema: Profile,
        redirect: "refuse",
      }).pipe(
        Effect.map(({ data }) => (data.id === account ? profileOf(data) : ("unknown" as const))),
        Effect.catch((error) =>
          statusOf(error) === 404 ? Effect.succeed("gone" as const) : Effect.as(failed("look_up", error), "unknown" as const),
        ),
      ),
  };
}
export type GithubApp = NonNullable<ReturnType<typeof githubApp>>;
