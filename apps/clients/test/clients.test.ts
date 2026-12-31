import "@sibylline-labs/hera/testing/bun-preload";
import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { checkInternalDoor } from "../../../scripts/deploy.ts";

const { ClientId } = await import("../src/contract.ts");
const { grantsKey, intentKey, registryKey } = await import("../src/namer.ts");
const { fakeClients } = await import("./support/fake.ts");
const { HeraTest } = await import("@sibylline-labs/hera/testing/durable-object");
const { ClientsEntrypoint, ClientRegistryDO } = await import("../src/index.ts");

/** Cloudflare's record of one version of the web Worker, as `cf workers versions get` prints it. */
const web = (binding: object) => ({ id: "v1", bindings: [{ name: "ASSETS", type: "assets" }, { name: "GATEWAY", type: "service", ...binding }] });

const ULID = "01JGBR0000000000000000000A";

function boot() {
  const objects = new Map<string, DurableObjectState>();
  const namespace = {
    jurisdiction: (where: string) => {
      if (where !== "eu") throw new Error(`apps are kept in the EU, not ${where}`);
      return namespace;
    },
    idFromName: (name: string) => name,
    get: (name: string) => {
      const { state } = HeraTest.makeTestDurableObjectState({ idName: name });
      objects.set(name, state);
      return new ClientRegistryDO(state, {} as never);
    },
  };
  return { objects, clients: new ClientsEntrypoint({} as never, { REGISTRY: namespace } as never) };
}

describe("open-gbr-clients", () => {
  // admits: integration: entrypoint, namer and object together; a name the object refuses, or a table made by asking, shows nowhere else.
  test("knows no app and no origin, asks only EU objects, and stores nothing by asking", async () => {
    const { clients, objects } = boot();
    expect(await clients.client({ clientId: ULID })).toMatchObject({ ok: false, status: 401, code: "invalid_client" });
    expect(await clients.originStanding({ origin: "https://app.example" })).toMatchObject({ ok: true, value: { registered: false } });
    expect([...objects.keys()].map((name) => name.split(":")[0])).toEqual(["client", "origin"]);
    for (const { storage } of objects.values()) {
      expect(storage.sql.exec("SELECT name FROM sqlite_master").toArray()).toEqual([]);
    }
    expect([registryKey, grantsKey, intentKey].map((key) => Option.isSome(key(`user:${ULID}`)))).toEqual([false, true, false]);
  });

  // admits: algorithmic: the origin pattern is what keeps a wildcard, a path or a look-alike host from ever matching.
  test("takes an origin only as a browser sends it", async () => {
    const origins = ["https://app.example", "https://app.example:8443"];
    const clients = fakeClients([{ clientId: ClientId.make(ULID), mode: "spa", status: "active", origins }]);
    const standing = async (origin: string) => {
      const result = await clients.originStanding({ origin });
      return result.ok ? result.value.registered : result.status;
    };
    expect(await Promise.all(origins.map(standing))).toEqual([true, true]);
    expect(await standing("https://app.example.evil.com")).toBe(false);
    for (const shape of ["*", "https://*.example", "http://app.example", "https://app.example/", "https://APP.example", "null", ""]) {
      expect({ shape, answer: await standing(shape) }).toEqual({ shape, answer: 400 });
    }
  });
});

describe("closing the gateway's public door", () => {
  // admits: algorithmic: Cloudflare's own version record is read here; a wrong reading takes the site down between two uploads.
  test("waits until every live web version uses the internal entrypoint", () => {
    const old = web({ service: "open-gbr-gateway" });
    const moved = web({ service: "open-gbr-gateway", entrypoint: "InternalGatewayEntrypoint" });
    expect(() => checkInternalDoor([])).not.toThrow();
    expect(() => checkInternalDoor([moved])).not.toThrow();
    expect(() => checkInternalDoor([old])).toThrow("still calls the gateway's public door");
    expect(() => checkInternalDoor([moved, old])).toThrow("still calls");
    expect(() => checkInternalDoor([{ id: "v1" }])).toThrow("bindings");
  });
});
