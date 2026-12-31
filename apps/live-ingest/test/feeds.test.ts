import { afterEach, describe, expect, test } from "bun:test";
import type { Socket, TCPSocketListener } from "bun";
import { createEngineLogger } from "../engine/log.ts";
import { keepConnected } from "../engine/feeds/keep-connected.ts";
import { readNetworkRail } from "../engine/feeds/stomp.ts";

const lines: Record<string, unknown>[] = [];
const log = createEngineLogger((line) => void lines.push(JSON.parse(line)));

const message = (id: string, body: string): string =>
  `MESSAGE\nsubscription:${id}\nmessage-id:1\ndestination:/topic/x\ncontent-length:${Buffer.byteLength(body)}\n\n${body}\0\n`;

describe("reconnecting", () => {
  // admits: algorithmic: a broker outage must not end the feed or hammer the broker, and no lint rule sees timing.
  test("backs off while a feed is down, and starts again from one second once it has been up", async () => {
    lines.length = 0;
    const waits: number[] = [];
    let attempt = 0;
    const { promise: held, resolve: hold } = Promise.withResolvers<void>();
    void keepConnected({
      name: "darwin",
      log,
      wait: async (ms) => void waits.push(ms),
      connect: async (up) => {
        attempt++;
        if (attempt === 9) up();
        if (attempt === 11) {
          hold();
          await new Promise(() => {});
        }
        throw new Error("secret broker detail");
      },
    });
    await held;
    expect(waits).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 1, 2].map((seconds) => seconds * 1_000));
    expect(lines.filter(({ event }) => event === "live.feed_connected")).toHaveLength(1);
    expect(JSON.stringify(lines)).not.toContain("secret broker detail");
  });
});

describe("Network Rail STOMP", () => {
  let broker: TCPSocketListener<undefined>;
  afterEach(() => broker.stop(true));

  // admits: boundary-io: the login, the topics and frames split across packets are the broker's protocol, seen only on the wire.
  test("logs in, subscribes to each feed and reads messages split across packets", async () => {
    const heard: string[] = [];
    let client: Socket<undefined> | undefined;
    broker = Bun.listen<undefined>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        data(socket, bytes) {
          client = socket;
          const text = bytes.toString();
          heard.push(text);
          if (text.startsWith("CONNECT")) socket.write("CONNECTED\nversion:1.2\nheart-beat:0,0\n\n\0\n");
        },
      },
    });
    const got: [string, unknown][] = [];
    let isUp = false;
    const ended = readNetworkRail(
      { login: { username: "me@example.org", password: "pass" }, feeds: ["td", "trust"], isDurable: true },
      (feed, payload) => void got.push([feed, payload]),
      () => (isUp = true),
      { host: "127.0.0.1", port: broker.port },
    );
    for (let i = 0; i < 200 && heard.join("").split("SUBSCRIBE").length < 3; i++) await Bun.sleep(5);
    const sent = heard.join("");
    expect(sent).toContain("login:me@example.org\n");
    expect(sent).toContain("client-id:me@example.org\n");
    expect(sent).toContain("destination:/topic/TD_ALL_SIG_AREA\n");
    expect(sent).toContain("destination:/topic/TRAIN_MVT_ALL_TOC\n");
    expect(isUp).toBe(true);

    const wire = message("td", '[{"CA_MSG":{"descr":"1A23"}}]') + message("trust", '[{"header":{"msg_type":"0003"}}]');
    client!.write(wire.slice(0, 70));
    client!.flush();
    await Bun.sleep(20);
    client!.write(wire.slice(70));
    for (let i = 0; i < 200 && got.length < 2; i++) await Bun.sleep(5);
    expect(got).toEqual([
      ["td", '[{"CA_MSG":{"descr":"1A23"}}]'],
      ["trust", '[{"header":{"msg_type":"0003"}}]'],
    ]);

    client!.end();
    await expect(ended).rejects.toThrow("Network Rail closed the connection");
  });
});
