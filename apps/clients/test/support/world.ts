/** The real entrypoint over the real registry, grants and purchase classes, each object on its own in-memory SQLite, with one shared clock. */
import "@sibylline-labs/hera/testing/bun-preload";
import type { ClientsBinding } from "../../src/contract.ts";
import type { ClientsEnv } from "../../src/env.ts";

const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const { CheckoutIntentDO, ClientsEntrypoint, ClientRegistryDO, OAuthGrantsDO } = await import("../../src/index.ts");

export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** Where the app that a test registers is served. */
export const APP = "https://app.example";

type Hook = (object: string, method: string, when: "before" | "after") => void | Promise<void>;
const quiet: Hook = () => undefined;
/** What an object of the grants class is called here, since both classes have a `client:<ulid>`. */
const GRANTS = "grants/";
type Method = (...args: unknown[]) => unknown;

export function makeWorld(settings: Partial<ClientsEnv> = {}, from = Date.UTC(2027, 0, 4, 9)) {
  let now = from;
  /** Throwing before a call is an object that never heard it. Throwing after is an answer that was lost. */
  let hook = quiet;
  const mail: { to: string; subject: string }[] = [];
  const mailer = { down: false };

  const open = (name: string) => {
    const harness = HeraTest.makeTestDurableObjectState({ idName: name.replace(GRANTS, ""), initialTimeMs: now });
    const Class = name.startsWith(GRANTS) ? OAuthGrantsDO : name.startsWith("intent:") ? CheckoutIntentDO : ClientRegistryDO;
    const live = new Class(harness.state, env);
    return { harness, live, sql: harness.state.storage.sql };
  };
  const objects = new Map<string, ReturnType<typeof open>>();
  const namespaceOf = (prefix: string) => {
    const namespace = {
      jurisdiction: (where: string) => {
        if (where !== "eu") throw new Error(`apps are kept in the EU, not ${where}`);
        return namespace;
      },
      idFromName: (name: string) => prefix + name,
      getByName: (name: string) => namespace.get(prefix + name),
      get: (name: string) =>
        new Proxy(
          {},
          {
            get: (_target, method) => {
              if (typeof method !== "string" || method === "then") return undefined;
              return async (...args: unknown[]) => {
                await hook(name, method, "before");
                const object = objects.get(name) ?? open(name);
                objects.set(name, object);
                const answer = await (Reflect.get(object.live, method) as Method).apply(object.live, args);
                await hook(name, method, "after");
                return answer;
              };
            },
          },
        ),
    };
    return namespace;
  };
  const env = {
    REGISTRY: namespaceOf(""),
    GRANTS: namespaceOf(GRANTS),
    INTENTS: namespaceOf(""),
    EMAIL: {
      send: async (message: { to: string; subject: string }) => {
        if (mailer.down) throw new Error("mail is down");
        mail.push(message);
      },
    },
    OTP_PEPPER: "test-only-pepper-0123456789-abcdefghijkl",
    EMAIL_FROM: "apps@open-gbr.example",
    PASSKEY_ORIGIN: "https://rail.example",
    OAUTH_ISSUER: "https://rail.example",
    API_ORIGIN: "https://api.rail.example",
    ...settings,
  } as unknown as ClientsEnv;
  const clients: ClientsBinding = new ClientsEntrypoint({} as ExecutionContext, env);

  return {
    clients,
    env,
    mail,
    mailer,
    onCall: (next: Hook = quiet) => {
      hook = next;
    },
    /** Everything an object's tables hold, as text. */
    held: (name: string): string => {
      const sql = objects.get(name)?.sql;
      const tables = sql?.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray() ?? [];
      return JSON.stringify(tables.map((table) => sql!.exec(`SELECT * FROM "${String(table.name)}"`).toArray()));
    },
    sql: (name: string) => objects.get(name)!.sql,
    names: () => [...objects.keys()],
    /** Moves every clock, then fires the alarms that are due, until none is. */
    async settle(ms = 1000) {
      now += ms;
      for (const { harness } of objects.values()) harness.setClock(now);
      for (let rounds = 0; rounds < 5; rounds += 1) {
        const due = [...objects.values()].filter(({ harness }) => (harness.getScheduledAlarm() ?? Infinity) <= now);
        if (due.length === 0) return;
        for (const { live } of due) await live.alarm();
      }
    },
  };
}
export type World = ReturnType<typeof makeWorld>;
