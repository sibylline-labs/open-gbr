/** The site with its accounts and its registered apps, and a browser that is signed in to it. */
import { expect } from "bun:test";
import type { TopologyHandle, TopologyWorkerInput } from "../../../scripts/e2e/harness.ts";

const PEPPER = "open-gbr-e2e-otp-pepper-0123456789";
type Settings = Readonly<Record<string, string>>;

/** `vars` go to both Workers that say who issues tokens, and `secrets` to the clients Worker. */
export function siteWorkers({ vars = {}, secrets = {} }: { readonly vars?: Settings; readonly secrets?: Settings } = {}): TopologyWorkerInput[] {
  const local = { HERA_LOCAL_WORKERD: "1", PASSKEY_ORIGIN: "http://localhost:3000", ACCOUNTS_ALLOW_DEV_OTP: "true" };
  return [
    { appDir: "apps/web" },
    { appDir: "apps/gateway", vars, secrets: { SESSION_SIGNING_KEY: "open-gbr-e2e-session-signing-key-32b" } },
    { appDir: "apps/accounts", vars: { ...local, PASSKEY_RP_ID: "localhost" }, secrets: { OTP_PEPPER: PEPPER } },
    { appDir: "apps/clients", vars: { ...local, ...vars }, secrets: { OTP_PEPPER: PEPPER, ...secrets } },
  ];
}

/** A signed-in browser on the site. It follows no redirect. */
export async function signedIn(topology: TopologyHandle, email: string) {
  let cookie = "";
  const origin = new URL(topology.url).origin;
  const ask = async (path: string, body?: unknown, method = body === undefined ? "GET" : "POST") => {
    const response = await fetch(`${origin}${path}`, {
      method,
      redirect: "manual",
      headers: { origin, "content-type": "application/json", cookie },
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
