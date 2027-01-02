/** A builder's apps as the page sees them: what it asks the web Worker, and what a form's text says. */
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type { AppDetails, BuilderApp, BuilderPortal, ContactStarted, PublicJwk } from "../../../clients/src/contract.ts";
import { type Passenger, sameSession, vaultWriter, writeAs } from "./account.ts";
import { ApiError, callApi } from "./api.ts";
import type { TranslationKey } from "./i18n.ts";
import { SITE_ORIGIN } from "./page-head.ts";

/** Named like what the vault holds, so that it goes when the session does. */
export const portalQuery = queryOptions({
  queryKey: ["vault-developers"],
  queryFn: async () => (await callApi<BuilderPortal>("/api/developers")).data,
});

/**
 * Taken when a request is sent, and used when its reply arrives: shows one app as it now is, or without it when it is
 * gone, only while the session it was asked in is still the session. Says whether the app was shown.
 */
export const appShower = (client: QueryClient) => {
  const keep = vaultWriter(client, portalQuery.queryKey);
  return (clientId: string, app: BuilderApp | null): boolean => {
    const portal = client.getQueryData(portalQuery.queryKey);
    if (portal === undefined) return false;
    const known = portal.apps.some((held) => held.clientId === clientId);
    const apps = known
      ? portal.apps.flatMap((held) => (held.clientId === clientId ? (app ?? []) : held))
      : [...portal.apps, ...(app === null ? [] : [app])];
    return keep({ ...portal, apps });
  };
};

const pathOf = (clientId: string): string => `/api/developers/apps/${clientId}`;

export const registerApp = (passenger: Passenger, app: AppDetails) =>
  writeAs<BuilderApp>(passenger, "POST", "/api/developers/apps", app);
export const updateApp = (passenger: Passenger, clientId: string, app: AppDetails) =>
  writeAs<BuilderApp>(passenger, "PUT", pathOf(clientId), app);
export const deleteApp = (passenger: Passenger, clientId: string) => writeAs(passenger, "DELETE", pathOf(clientId));
export const startContact = (passenger: Passenger, clientId: string) =>
  writeAs<ContactStarted>(passenger, "POST", `${pathOf(clientId)}/contact/start`, {});
export const verifyContact = (passenger: Passenger, clientId: string, code: string) =>
  writeAs<BuilderApp>(passenger, "POST", `${pathOf(clientId)}/contact/verify`, { code });
export const unlinkGithub = (passenger: Passenger) => writeAs(passenger, "DELETE", "/api/developers/github");

/** Leaves for GitHub, unless the session it was asked in is over by then: the tab is the next builder's. */
export async function linkGithub(client: QueryClient, passenger: Passenger): Promise<void> {
  const stillHere = sameSession(client);
  const { authorizeUrl } = await writeAs<{ readonly authorizeUrl: string }>(passenger, "POST", "/api/developers/github/start", {});
  if (!stillHere()) return;
  if (new URL(authorizeUrl).origin !== "https://github.com") throw new ApiError(0, "unavailable", "Not a GitHub address");
  window.location.assign(authorizeUrl);
}

/** What the web Worker says in the page's address of a trip to GitHub. */
export const GITHUB_RETURNS = ["linked", "cancelled", "refused", "in-use", "signed-out", "unavailable"] as const;
export type GithubReturned = (typeof GITHUB_RETURNS)[number];
export interface DevelopersSearch {
  readonly github?: GithubReturned;
}
export const parseDevelopersSearch = (search: Readonly<Record<string, unknown>>): DevelopersSearch => {
  const github = GITHUB_RETURNS.find((known) => known === search.github);
  return github === undefined ? {} : { github };
};

/** The form, as typed. Lists are one to a line. */
export interface AppDraft {
  readonly mode: AppDetails["mode"];
  readonly name: string;
  readonly contactEmail: string;
  readonly origins: string;
  readonly redirectUris: string;
  readonly proof: "jwk" | "oidc";
  readonly key: string;
  readonly nextKey: string;
  readonly jwksUri: string;
  readonly issuer: string;
  readonly subject: string;
  readonly audience: string;
}
export type DraftErrors = Readonly<Partial<Record<keyof AppDraft, TranslationKey>>>;

export const EMPTY_DRAFT: AppDraft = {
  mode: "spa",
  name: "",
  contactEmail: "",
  origins: "",
  redirectUris: "",
  proof: "jwk",
  key: "",
  nextKey: "",
  jwksUri: "",
  issuer: "",
  subject: "",
  audience: "",
};

export function draftOf(details: AppDetails): AppDraft {
  const { mode, name, contactEmail } = details;
  const about = { ...EMPTY_DRAFT, mode, name, contactEmail };
  if (details.mode === "spa") {
    return { ...about, origins: details.origins.join("\n"), redirectUris: details.redirectUris.join("\n") };
  }
  const { auth } = details;
  if (auth.kind === "oidc") {
    return { ...about, proof: "oidc", jwksUri: auth.jwksUri, issuer: auth.issuer, subject: auth.subject, audience: auth.audience ?? "" };
  }
  const [key = "", nextKey = ""] = auth.keys.map((held) => JSON.stringify(held, null, 2));
  return { ...about, key, nextKey };
}

const LOOPBACK: ReadonlySet<string> = new Set(["localhost", "127.0.0.1"]);
const secure = ({ protocol, hostname }: URL): boolean =>
  protocol === "https:" ? hostname.includes(".") : protocol === "http:" && LOOPBACK.has(hostname);
const isOrigin = (line: string): boolean => {
  const url = URL.parse(line);
  return url !== null && url.origin === line && secure(url) && !line.includes("*");
};
const isRedirect = (line: string): boolean => {
  const url = URL.parse(line);
  return url !== null && secure(url) && !/[*#\s]/.test(line) && url.username === "" && line.length <= 512;
};
const isPublicUrl = (text: string): boolean => isRedirect(text) && text.startsWith("https://");

const linesOf = (text: string): readonly string[] => text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
const isList = (lines: readonly string[], fits: (line: string) => boolean): boolean =>
  lines.length >= 1 && lines.length <= 5 && new Set(lines).size === lines.length && lines.every(fits);

/** A claim's value that is compared whole. */
const CLAIM = /^[\x21-\x7e]{1,255}$/;
const MEMBER = /^[A-Za-z0-9_-]{43}$/;

/** Reads a pasted key, and leaves behind the members nobody needs. A private one is refused here, so it is never sent. */
export function readKey(text: string): PublicJwk | "private" | null {
  let held: Readonly<Record<string, unknown>> | null;
  try {
    held = JSON.parse(text) as Readonly<Record<string, unknown>> | null;
  } catch {
    return null;
  }
  if (typeof held !== "object" || held === null) return null;
  if ("d" in held) return "private";
  const { kty, crv, x, y, kid } = held;
  if (kty !== "EC" || crv !== "P-256" || typeof x !== "string" || typeof y !== "string" || !MEMBER.test(x) || !MEMBER.test(y)) return null;
  return { kty, crv, x, y, ...(typeof kid === "string" ? { kid } : {}) };
}

/** What the form says, or what is wrong with it. The clients Worker has the last word. */
export function readDraft(draft: AppDraft): { readonly details: AppDetails } | { readonly errors: DraftErrors } {
  const errors: { -readonly [K in keyof AppDraft]?: TranslationKey } = {};
  const about = { name: draft.name.trim(), contactEmail: draft.contactEmail.trim() };
  if (about.name === "") errors.name = "developers.nameNeeded";
  if (!/^\S+@\S+\.\S+$/.test(about.contactEmail)) errors.contactEmail = "account.emailNeeded";
  const done = (details: AppDetails) => (Object.keys(errors).length > 0 ? { errors } : { details });

  if (draft.mode === "spa") {
    const [origins, redirectUris] = [linesOf(draft.origins), linesOf(draft.redirectUris)];
    if (!isList(origins, isOrigin)) errors.origins = "developers.originsNeeded";
    if (!isList(redirectUris, isRedirect)) errors.redirectUris = "developers.redirectsNeeded";
    return done({ mode: "spa", ...about, origins, redirectUris });
  }
  if (draft.proof === "oidc") {
    const audience = draft.audience.trim();
    const auth = {
      kind: "oidc",
      jwksUri: draft.jwksUri.trim(),
      issuer: draft.issuer.trim(),
      subject: draft.subject.trim(),
      ...(audience === "" ? {} : { audience }),
    } as const;
    if (!isPublicUrl(auth.jwksUri)) errors.jwksUri = "developers.urlNeeded";
    if (!isPublicUrl(auth.issuer)) errors.issuer = "developers.urlNeeded";
    if (!CLAIM.test(auth.subject)) errors.subject = "developers.subjectNeeded";
    if (audience !== "" && !CLAIM.test(audience)) errors.audience = "developers.audienceNeeded";
    return done({ mode: "bff", ...about, auth });
  }
  const keys: PublicJwk[] = [];
  for (const field of ["key", "nextKey"] as const) {
    if (field === "nextKey" && draft.nextKey.trim() === "") continue;
    const key = readKey(draft[field]);
    if (key === null) errors[field] = "developers.keyNeeded";
    else if (key === "private") errors[field] = "developers.keyPrivate";
    else keys.push(key);
  }
  return done({ mode: "bff", ...about, auth: { kind: "jwk", keys } });
}

const API_ORIGIN = SITE_ORIGIN.replace("https://", "https://api.");

/** What to paste into a coding agent. It is in English, as the code it leads to is, and holds nothing secret. */
export function setupPrompt({ clientId, details }: BuilderApp): string {
  const proof =
    details.mode === "spa"
      ? [
          "2. Sign visitors in with the authorization code flow and PKCE (S256). The page has no secret, and must not be given one.",
          `   Use one of these redirect addresses exactly: ${details.redirectUris.join(", ")}`,
          `   The API answers a browser only from: ${details.origins.join(", ")}`,
          "   Ask for the token with fetch from the page itself, because the token endpoint checks the page's origin.",
          "3. Keep tokens in memory. Refresh with the newest refresh token: each works once.",
        ]
      : details.auth.kind === "jwk"
        ? [
            "2. On my server, get a token with grant_type=client_credentials and private_key_jwt, signed with ES256.",
            `   The key id (kid) is ${details.auth.keys.map(({ kid }) => kid).join(" or ")}. Read the private key from a server secret.`,
            "   Never put it in browser code, in the repository or in this chat.",
            `   In each assertion, iss and sub are the client_id, aud is ${SITE_ORIGIN}, exp is at most 5 minutes away, and jti is new.`,
            "3. Call the API from the server only, and reuse a token until it runs out.",
          ]
        : [
            "2. On my server, get a token with grant_type=client_credentials, and my platform's own OIDC token as the client assertion.",
            `   Its iss must be ${details.auth.issuer}, its sub ${details.auth.subject} and its aud ${details.auth.audience ?? SITE_ORIGIN}.`,
            "   Send the client_id with it, because the token does not name this app.",
            "3. Call the API from the server only, and reuse a token until it runs out.",
          ];
  return [
    "Connect this project to the Open GBR API, which has UK train times and fares.",
    "",
    `client_id: ${clientId}`,
    `API: ${API_ORIGIN}`,
    `OpenAPI: ${API_ORIGIN}/openapi.json`,
    `Discovery: ${API_ORIGIN}/.well-known/oauth-authorization-server`,
    "",
    "1. Read the discovery and OpenAPI documents, and take every endpoint, scope and shape from them.",
    ...proof,
    "4. Send the token as `Authorization: Bearer <token>`. Money is in whole pence.",
    "5. On a 401, get one new token and try once more. On a 429, wait as long as Retry-After says. Never call the API in a render loop.",
  ].join("\n");
}
