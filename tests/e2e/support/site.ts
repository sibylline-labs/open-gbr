/** The site with its accounts and its registered apps, and a browser that is signed in to it. */
import { expect } from "bun:test";
import { PASSENGER_HEADER } from "../../../apps/accounts/src/passenger-header.ts";
import { s256 } from "../../../apps/clients/test/support/keys.ts";
import type { TopologyHandle, TopologyWorkerInput } from "../../../scripts/e2e/harness.ts";

const PEPPER = "open-gbr-e2e-otp-pepper-0123456789";
/** What the gateway of every suite here takes from an operator. */
export const OPERATOR_TOKEN = "open-gbr-e2e-operator-token-0123456789";
type Settings = Readonly<Record<string, string>>;

/** `vars` go to both Workers that say who issues tokens, and `secrets` to the clients Worker. */
export function siteWorkers({ vars = {}, secrets = {} }: { readonly vars?: Settings; readonly secrets?: Settings } = {}): TopologyWorkerInput[] {
  const local = { HERA_LOCAL_WORKERD: "1", EMAIL_FROM: "", PASSKEY_ORIGIN: "http://localhost:3000", ACCOUNTS_ALLOW_DEV_OTP: "true" };
  return [
    { appDir: "apps/web" },
    {
      appDir: "apps/gateway",
      vars,
      secrets: {
        SESSION_SIGNING_KEY: "open-gbr-e2e-session-signing-key-32b",
        TIS_ATTESTATION_KEY: "open-gbr-e2e-tis-attestation-key-32b",
        OPERATOR_ADMIN_TOKEN: OPERATOR_TOKEN,
      },
    },
    { appDir: "apps/accounts", vars: { ...local, PASSKEY_RP_ID: "localhost" }, secrets: { OTP_PEPPER: PEPPER } },
    { appDir: "apps/clients", vars: { ...local, ...vars }, secrets: { OTP_PEPPER: PEPPER, ...secrets } },
  ];
}

/** What a page that shows the passenger behind `cookie` names in its writes. */
export function namedIn(cookie: string): Record<string, string> {
  const userId = /=gbr_([0-9A-Z]{26})_/.exec(cookie)?.[1];
  return userId === undefined ? {} : { [PASSENGER_HEADER]: userId };
}

/** A signed-in browser on the site. It follows no redirect. `shown` is whom a page left open from an earlier session still names. */
export async function signedIn(topology: TopologyHandle, email: string) {
  let cookie = "";
  const origin = new URL(topology.url).origin;
  const ask = async (path: string, body?: unknown, method = body === undefined ? "GET" : "POST", shown?: string) => {
    const named = shown === undefined ? namedIn(cookie) : { [PASSENGER_HEADER]: shown };
    const response = await fetch(`${origin}${path}`, {
      method,
      redirect: "manual",
      headers: { origin, "content-type": "application/json", cookie, ...named },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const [set] = response.headers.getSetCookie();
    if (set !== undefined) cookie = set.split(";")[0]!;
    const text = await response.text();
    return { status: response.status, to: response.headers.get("location"), body: (text === "" ? null : JSON.parse(text)) as any };
  };
  const { devCode } = (await ask("/api/auth/email/start", { email })).body.data;
  expect((await ask("/api/auth/email/verify", { email, code: devCode })).status).toBe(200);
  return ask;
}
export type Ask = Awaited<ReturnType<typeof signedIn>>;
export const userIdOf = async (ask: Ask): Promise<string> => (await ask("/api/account")).body.account.userId;
/** The refusal of a write that was meant for a passenger who is not the one signed in. */
export const MISDIRECTED = { status: 409, body: { code: "passenger_changed" } };

/** Registers an app and confirms its contact address. */
export async function activated(ask: Ask, details: unknown): Promise<string> {
  const { clientId, status } = (await ask("/api/developers/apps", details)).body.data;
  expect(status).toBe("pending_contact");
  const contact = `/api/developers/apps/${clientId}/contact`;
  const { devCode } = (await ask(`${contact}/start`, {})).body.data;
  const active = await ask(`${contact}/verify`, { code: devCode });
  expect(active.body.data).toMatchObject({ clientId, status: "active" });
  expect(await ask(`${contact}/verify`, { code: devCode })).toMatchObject({ status: 422, body: { code: "contact_refused" } });
  return clientId;
}

/** Waits for what a job does, or for what the gateway remembers for up to 5 seconds. */
export async function eventually<A extends string | number | boolean | null>(read: () => Promise<A>, wanted: A): Promise<void> {
  const until = Date.now() + 8000;
  while (Date.now() < until && (await read()) !== wanted) await Bun.sleep(50);
  expect(await read()).toBe(wanted);
}

let callers = 0;
/** A caller's address that no other request has used, for a suite that asks more than one network may. */
export const newcomer = () => ({ "cf-connecting-ip": `198.18.${(callers >> 8) & 255}.${callers++ & 255}` });

const VERIFIER = "a-verifier-long-enough-for-rfc-7636-0123456789";

/** An access token for a browser app that the passenger behind `ask` has just agreed to. */
export async function agreedToken(topology: TopologyHandle, ask: Ask, app: { readonly clientId: string; readonly redirectUri: string; readonly scope: string }): Promise<string> {
  const query = { response_type: "code", client_id: app.clientId, redirect_uri: app.redirectUri, code_challenge: await s256(VERIFIER), code_challenge_method: "S256", scope: app.scope };
  const { to } = await ask(`/oauth/authorize?${new URLSearchParams(query)}`);
  const request = new URL(to!, "https://site.example").searchParams.get("request");
  const allowed = (await ask("/api/oauth/decision", { request, allow: true })).body.data;
  const form = { grant_type: "authorization_code", client_id: app.clientId, code: new URL(allowed.to).searchParams.get("code")!, code_verifier: VERIFIER };
  const reply = await topology.route("open-gbr-gateway", "/oauth/token", {
    method: "POST",
    headers: { ...newcomer(), "content-type": "application/x-www-form-urlencoded", origin: new URL(app.redirectUri).origin },
    body: new URLSearchParams(form).toString(),
  });
  expect(reply.status).toBe(200);
  return ((await reply.json()) as { access_token: string }).access_token;
}
