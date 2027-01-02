/** The real entrypoint over the real Durable Object classes, each on its own in-memory SQLite, with one shared clock. */
import "@sibylline-labs/hera/testing/bun-preload";
import type { AccountsBinding } from "../../src/contract.ts";
import type { AccountsEnv } from "../../src/env.ts";

const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const { AccountsEntrypoint, CeremonyDO, IdentityDO, PassengerVaultDO } = await import("../../src/index.ts");

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const SITE = { origin: "http://localhost:3000", rpId: "localhost" };

type Method = (...args: unknown[]) => unknown;
type Live = { alarm(): Promise<void> };
type ObjectClass = new (ctx: DurableObjectState, env: AccountsEnv) => object;

/** Runs before a call reaches an object. Throwing is an object that did not answer, and a result is one that answered this. */
type Hook = (object: string, method: string, input: unknown) => unknown;
const quiet: Hook = () => undefined;
/** Changes what an object is sent, or what it answered: an object from another release asks for and gives other fields. */
type Shape = {
  readonly input?: (object: string, method: string, input: unknown) => unknown;
  readonly output?: (object: string, method: string, output: unknown) => unknown;
};

export function makeWorld(settings: Partial<AccountsEnv> = {}) {
  let now = Date.UTC(2027, 0, 4, 9);
  let hook = quiet;
  let shape: Shape = {};
  const mail: { to: string; subject: string }[] = [];
  const mailer = { down: false };
  const clocks: ((at: number) => void)[] = [];
  const objects = new Map<string, { live: () => Live; sql: SqlStorage; storage: DurableObjectStorage; alarmAt: () => number | null }>();

  function open(Class: ObjectClass, name: string) {
    const held = objects.get(name);
    if (held !== undefined) return held;
    let live: object | undefined;
    const harness = HeraTest.makeTestDurableObjectState({
      idName: name,
      initialTimeMs: now,
      onAbort: () => {
        live = undefined;
      },
    });
    clocks.push((at) => harness.setClock(at));
    const made = {
      live: () => (live ??= new Class(harness.state, env)) as Live,
      sql: harness.state.storage.sql,
      storage: harness.state.storage,
      alarmAt: () => harness.getScheduledAlarm(),
    };
    objects.set(name, made);
    return made;
  }

  const namespace = (Class: ObjectClass) => {
    const self = {
      jurisdiction: (where: string) => {
        if (where !== "eu") throw new Error(`accounts are kept in the EU, not ${where}`);
        return self;
      },
      idFromName: (name: string) => name,
      get: (name: string) =>
        new Proxy(
          {},
          {
            get: (_target, method) => {
              if (typeof method !== "string" || method === "then") return undefined;
              return async (...args: unknown[]) => {
                const answer = await hook(name, method, args[0]);
                if (answer !== undefined) return answer;
                const object = open(Class, name).live();
                const sent = shape.input?.(name, method, args[0]) ?? args[0];
                const reply = await (Reflect.get(object, method) as Method).apply(object, [sent, ...args.slice(1)]);
                return shape.output?.(name, method, reply) ?? reply;
              };
            },
          },
        ),
    };
    return self as never;
  };

  const env: AccountsEnv = {
    CEREMONY: namespace(CeremonyDO),
    IDENTITY: namespace(IdentityDO),
    VAULT: namespace(PassengerVaultDO),
    EMAIL: {
      send: async (message: { to: string; subject: string }) => {
        if (mailer.down) throw new Error("mail is down");
        mail.push(message);
        return { messageId: "test" };
      },
    } as unknown as SendEmail,
    OTP_PEPPER: "test-only-pepper-0123456789-abcdefghijkl",
    EMAIL_FROM: "sign-in@open-gbr.example",
    PASSKEY_RP_ID: SITE.rpId,
    PASSKEY_ORIGIN: SITE.origin,
    ...settings,
  };
  const accounts: AccountsBinding = new AccountsEntrypoint({} as ExecutionContext, env);

  return {
    accounts,
    mail,
    mailer,
    /** Moves every clock. No alarm fires by itself. */
    pass(ms: number) {
      now += ms;
      for (const set of clocks) set(now);
    },
    onCall(next: Hook) {
      hook = next;
    },
    /** What the objects are sent and what they answer, changed in flight. Nothing by default. */
    reshape(next: Shape) {
      shape = next;
    },
    /** The names of the objects that hold any table. SQLite's own `sqlite_sequence` outlives the harness's `deleteAll`. */
    stored: () =>
      [...objects]
        .filter(([, { sql }]) => sql.exec("SELECT 1 FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").toArray().length > 0)
        .map(([name]) => name),
    rows: (name: string, query: string) => objects.get(name)?.sql.exec(query).toArray() ?? [],
    failNextDelete(name: string) {
      const storage = objects.get(name)?.storage;
      if (storage === undefined) throw new Error(`no object ${name}`);
      const { deleteAll } = storage;
      storage.deleteAll = async () => {
        storage.deleteAll = deleteAll;
        throw new Error("storage is down");
      };
    },
    /** Moves every clock, then fires the alarms that are due. */
    async settle(ms: number) {
      this.pass(ms);
      for (const { alarmAt, live } of objects.values()) {
        if ((alarmAt() ?? Number.POSITIVE_INFINITY) > now) continue;
        await live().alarm();
        await Bun.sleep(1); // a purge resets its object on the next macrotask
      }
    },
  };
}
export type World = ReturnType<typeof makeWorld>;
