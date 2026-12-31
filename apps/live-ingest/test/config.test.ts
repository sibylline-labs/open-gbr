import { describe, expect, test } from "bun:test";
import { readEngineConfig, type EngineEnv } from "../engine/config.ts";

const product = (topic: string) =>
  JSON.stringify({ brokers: ["pkc-1.example:9092"], topic, groupId: "SC-1", username: "user", password: "hunter2-hunter2" });
const NROD_STOMP = JSON.stringify({ username: "me@example.org", password: "hunter2-hunter2" });

const required = (env: EngineEnv) => {
  const config = readEngineConfig(env);
  return config.mode === "live" && config.required;
};

describe("engine credentials", () => {
  // admits: boundary-io: simulated trains shown as live would be the worst failure this service has.
  test("runs the replay only when no credential is set at all", () => {
    expect(readEngineConfig({}).mode).toBe("simulated");
    expect(readEngineConfig({ RDM_KAFKA_DARWIN: "", NROD_STOMP: "" }).mode).toBe("simulated");
    expect(readEngineConfig({ NROD_STOMP }).mode).toBe("live");
  });

  // admits: boundary-io: a typo in a secret must stop the engine, and must not print the secret.
  test.each([
    ["not JSON", "hunter2-hunter2"],
    ["a missing field", JSON.stringify({ username: "user", password: "hunter2-hunter2" })],
    ["a broker without a port", product("td").replace(":9092", "")],
    ["only spaces", "   "],
  ])("refuses a credential that is %s, naming it and not its value", (_name, value) => {
    let refusal: unknown;
    try {
      readEngineConfig({ RDM_KAFKA_DARWIN: product("darwin"), RDM_KAFKA_TD: value });
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({ variable: "RDM_KAFKA_TD" });
    expect(`${String(refusal)}${JSON.stringify(refusal)}`).not.toContain("hunter2");
  });

  // admits: algorithmic: reading one feed from both sources would apply every step twice.
  test("takes a feed from Network Rail only when the marketplace does not supply it", () => {
    const config = readEngineConfig({ RDM_KAFKA_DARWIN: product("darwin"), RDM_KAFKA_TD: product("td"), NROD_STOMP });
    if (config.mode !== "live") throw new Error("expected live");
    expect(config.kafka.map(({ feed, topic }) => [feed, topic])).toEqual([["darwin", "darwin"], ["td", "td"]]);
    expect(config.networkRail?.feeds).toEqual(["trust"]);
  });

  // admits: algorithmic: health that waits for a feed nobody connected can never be fresh, and one that ignores a connected feed hides an outage.
  test("counts on the feeds that are connected, and on TRUST only when there is no other", () => {
    expect(required({ NROD_STOMP })).toEqual(["td"]);
    expect(required({ NROD_STOMP, RDM_KAFKA_DARWIN: product("darwin") })).toEqual(["td", "darwin"]);
    expect(required({ RDM_KAFKA_TRUST: product("trust") })).toEqual(["trust"]);
  });
});
