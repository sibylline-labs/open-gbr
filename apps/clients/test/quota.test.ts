import { describe, expect, test } from "bun:test";
import type { QuotaBucket } from "../src/contract.ts";
import { DAY, HOUR, makeWorld, type World } from "./support/world.ts";

const ADA = "01JGBR0000000000000000000A";
const NOBODY = "01JGBR0000000000000000000B";
const CONTACT = "ops@app.example";
const details = { mode: "spa", name: "Cheap Trains", contactEmail: CONTACT, origins: ["https://app.example"], redirectUris: ["https://app.example/cb"] } as const;

function value<A>(result: { readonly ok: true; readonly value: A } | { readonly ok: false; readonly code: string }): A {
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  return result.value;
}
async function activeApp({ clients, mail, settle }: World): Promise<string> {
  const { clientId } = value(await clients.registerApp({ builder: ADA, app: details }));
  value(await clients.startContact({ builder: ADA, clientId }));
  value(await clients.verifyContact({ builder: ADA, clientId, code: mail.at(-1)!.subject.slice(0, 6) }));
  await settle();
  mail.length = 0;
  return clientId;
}
/** Opens purchases, whose day is the short one: 200. Answers what the last was told. */
async function spend({ clients }: World, clientId: string, times: number) {
  let last = await clients.spendQuota({ clientId, kind: "checkout" });
  for (let done = 1; done < times; done += 1) last = await clients.spendQuota({ clientId, kind: "checkout" });
  return last;
}
const bucket = (name: QuotaBucket) => ({ ok: true as const, value: { bucket: name } });

describe("an app's day", () => {
  // admits: algorithmic: the cap, the 80% line, the day's end and the 24 hours between two warnings are arithmetic on one clock.
  test("is counted to its cap, warned of once in 24 hours, and starts again at midnight UTC", async () => {
    const world = makeWorld();
    const clientId = await activeApp(world);
    expect(await spend(world, clientId, 159)).toEqual(bucket("ok"));
    await world.settle();
    expect(world.mail).toEqual([]);
    expect(await spend(world, clientId, 1)).toEqual(bucket("warning"));
    expect(await spend(world, clientId, 39)).toEqual(bucket("warning"));
    expect(await spend(world, clientId, 1)).toEqual(bucket("exhausted"));
    // The clock is a few seconds past 09:00.
    const over = await spend(world, clientId, 1);
    expect(over).toMatchObject({ ok: false, status: 429, code: "rate_limited", retryAfter: expect.any(Number) });
    const { retryAfter } = over as { retryAfter: number };
    expect([retryAfter > 14 * 3600, retryAfter <= 15 * 3600]).toEqual([true, true]);
    // Reads have a count of their own.
    expect(await world.clients.spendQuota({ clientId, kind: "read" })).toEqual(bucket("ok"));
    await world.settle();
    expect(world.mail).toMatchObject([{ to: CONTACT, subject: "Cheap Trains has used 80% of its day on Open GBR" }]);

    await world.settle((retryAfter - 3) * 1000);
    expect(await spend(world, clientId, 1)).toMatchObject({ status: 429 });
    await world.settle(3000);
    expect(await spend(world, clientId, 170)).toEqual(bucket("warning"));
    await world.settle();
    expect(world.mail).toHaveLength(1);
    // Still over the line when 24 hours have gone.
    await world.settle(10 * HOUR);
    expect(await spend(world, clientId, 1)).toEqual(bucket("warning"));
    await world.settle();
    expect(world.mail).toHaveLength(2);
  });

  // admits: integration: the count, the job and the mailer are apart, and an outage of the last must not reach the first.
  test("goes on while email is down, and the email goes later", async () => {
    const world = makeWorld();
    const clientId = await activeApp(world);
    world.mailer.down = true;
    expect(await spend(world, clientId, 161)).toEqual(bucket("warning"));
    await world.settle();
    expect(await spend(world, clientId, 1)).toEqual(bucket("warning"));
    world.mailer.down = false;
    await world.settle(HOUR);
    expect(world.mail).toHaveLength(1);
    await world.settle(HOUR);
    expect(world.mail).toHaveLength(1);
  });

  // admits: integration: the count is where a suspension is felt first, and its email waits for a job that a reinstatement can overtake.
  test("belongs to an active app only, and a suspended one's contact is told", async () => {
    const world = makeWorld();
    const { clients, mail } = world;
    const clientId = await activeApp(world);
    value(await clients.suspendApp({ clientId }));
    value(await clients.suspendApp({ clientId }));
    expect(await spend(world, clientId, 1)).toMatchObject({ ok: false, status: 403, code: "client_suspended" });
    await world.settle();
    expect(mail).toMatchObject([{ to: CONTACT, subject: "Cheap Trains is suspended on Open GBR" }]);

    value(await clients.reinstateApp({ clientId }));
    expect(await spend(world, clientId, 1)).toEqual(bucket("ok"));
    value(await clients.suspendApp({ clientId }));
    value(await clients.reinstateApp({ clientId }));
    await world.settle(DAY);
    expect(mail).toHaveLength(1);

    const waiting = value(await clients.registerApp({ builder: ADA, app: details })).clientId;
    expect(await spend(world, waiting, 1)).toMatchObject({ status: 403, code: "contact_unverified" });
    expect(await spend(world, NOBODY, 1)).toMatchObject({ status: 401, code: "invalid_client" });
    expect(world.held(`client:${NOBODY}`)).toBe("[]");
  });
});

describe("an operator's purge", () => {
  // admits: integration: three objects are told, and an operator whose answer was lost asks again.
  test("erases an app in any state, whoever built it, and can be repeated", async () => {
    const world = makeWorld();
    const { clients } = world;
    const [active, suspended] = [await activeApp(world), await activeApp(world)];
    const waiting = value(await clients.registerApp({ builder: ADA, app: details })).clientId;
    await spend(world, suspended, 161);
    value(await clients.suspendApp({ clientId: suspended }));

    world.onCall((_object, method, when) => {
      if (method === "purge" && when === "after") throw new Error("the answer was lost");
    });
    expect(await clients.purgeApp({ clientId: active })).toMatchObject({ ok: false });
    world.onCall();
    for (const clientId of [active, suspended, waiting, active]) {
      expect(value(await clients.purgeApp({ clientId }))).toEqual({ clientId, mode: "bff", status: "deleted_retired", origins: [] } as never);
    }
    await world.settle(HOUR);
    expect(value(await clients.builderPortal({ builder: ADA })).apps).toEqual([]);
    expect(value(await clients.originStanding({ origin: "https://app.example" }))).toEqual({ registered: false });
    for (const clientId of [active, suspended, waiting]) {
      for (const secret of ["ops@", "Cheap", ADA, "app.example"]) expect(world.held(`client:${clientId}`)).not.toContain(secret);
      expect(await clients.client({ clientId })).toMatchObject({ code: "invalid_client" });
    }
    expect(await clients.purgeApp({ clientId: NOBODY })).toMatchObject({ ok: false, code: "invalid_client" });
    expect(world.mail).toEqual([]);
  });
});
