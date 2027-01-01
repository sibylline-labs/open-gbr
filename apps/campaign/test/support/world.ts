/** The real entrypoint over the real open-letter Durable Object, on in-memory SQLite, with one clock. */
import "@sibylline-labs/hera/testing/bun-preload";
import type { CampaignEnv } from "../../src/env.ts";

const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const { CampaignEntrypoint, OpenLetterDO } = await import("../../src/index.ts");
const { CAMPAIGN_LEDGER_NAME } = await import("../../src/namer.ts");

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

export function makeWorld(settings: Partial<CampaignEnv> = {}) {
  let now = Date.UTC(2027, 0, 4, 9);
  const mail: { to: string; subject: string }[] = [];
  const harness = HeraTest.makeTestDurableObjectState({ idName: CAMPAIGN_LEDGER_NAME, initialTimeMs: now });
  let live: object | undefined;

  const namespace = {
    jurisdiction: () => namespace,
    idFromName: (name: string) => name,
    get: () =>
      new Proxy(
        {},
        {
          get: (_target, method) => {
            if (typeof method !== "string" || method === "then") return undefined;
            return async (...args: unknown[]) => {
              live ??= new OpenLetterDO(harness.state, env);
              return (Reflect.get(live, method) as (...rest: unknown[]) => unknown).apply(live, args);
            };
          },
        },
      ),
  };

  const env = {
    OPEN_LETTER: namespace as never,
    EMAIL: {
      send: async (message: { to: string; subject: string }) => {
        mail.push(message);
        return { messageId: "test" };
      },
    } as unknown as SendEmail,
    OTP_PEPPER: "test-only-pepper-0123456789-abcdefghijkl",
    EMAIL_FROM: "letter@open-gbr.example",
    ...settings,
  } satisfies CampaignEnv;
  const campaign = new CampaignEntrypoint({} as ExecutionContext, env);

  return {
    campaign,
    mail,
    /** The code in the last mail sent. */
    lastCode: (): string => mail.at(-1)?.subject.slice(0, 6) ?? "",
    pass(ms: number) {
      now += ms;
      harness.setClock(now);
    },
    rows: (query: string) => harness.state.storage.sql.exec(query).toArray(),
  };
}
export type World = ReturnType<typeof makeWorld>;
