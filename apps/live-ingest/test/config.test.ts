import { describe, expect, test } from "bun:test";
import { readEngineConfig } from "../engine/config.ts";

const product = (topic: string) =>
  JSON.stringify({ brokers: ["pkc-1.example:9092"], topic, groupId: "SC-1", username: "user", password: "hunter2-hunter2" });
const NROD_STOMP = JSON.stringify({ username: "me@example.org", password: "hunter2-hunter2" });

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
    expect(config.stomp?.feeds).toEqual(["trust"]);
  });
});
