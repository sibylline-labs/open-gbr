/**
 * Network Rail Open Data: ActiveMQ over plain TCP, the only transport it offers. The login therefore crosses the
 * network unencrypted, so the marketplace is preferred wherever it supplies the same feed.
 */
import { connect as openTcp } from "node:net";
import { Client, StompSocketState, type IStompSocket } from "@stomp/stompjs";
import { defineClient } from "@sibylline-labs/hera/v1/descriptors";
import type { NetworkRailLogin } from "../config.ts";

export const networkRailClient = defineClient({ to: "srn:res:network-rail/service/stomp" });

const NETWORK_RAIL = { host: "publicdatafeeds.networkrail.co.uk", port: 61_618 };
const TOPICS = { td: "TD_ALL_SIG_AREA", trust: "TRAIN_MVT_ALL_TOC", vstp: "VSTP_ALL" } as const;
type Topic = keyof typeof TOPICS;
const HEARTBEAT_MS = 15_000;

/** The STOMP client speaks to a WebSocket. This gives it a TCP connection of the same shape. */
function tcpSocket({ host, port }: typeof NETWORK_RAIL): IStompSocket {
  const tcp = openTcp({ host, port });
  let state = StompSocketState.CONNECTING;
  const socket: IStompSocket = {
    url: `tcp://${host}:${port}`,
    get readyState() {
      return state;
    },
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send: (data) => void tcp.write(String(data)),
    close: () => void tcp.end(),
    terminate: () => void tcp.destroy(),
  };
  tcp.setTimeout(HEARTBEAT_MS * 3, () => tcp.destroy());
  tcp.on("connect", () => {
    state = StompSocketState.OPEN;
    socket.onopen?.();
  });
  tcp.on("data", (bytes: Uint8Array) => socket.onmessage?.({ data: Uint8Array.from(bytes).buffer }));
  tcp.on("error", (error) => socket.onerror?.(error));
  tcp.on("close", () => {
    state = StompSocketState.CLOSED;
    socket.onclose?.({ code: 1006 });
  });
  return socket;
}

export interface NetworkRailTopics {
  readonly login: NetworkRailLogin;
  readonly feeds: readonly Topic[];
  /** Has the broker keep five minutes of messages through a dropped connection. It allows one such connection per login. */
  readonly isDurable: boolean;
}

/** Reads the chosen feeds until the connection ends. It always ends by throwing. */
export async function readNetworkRail(
  { login, feeds, isDurable }: NetworkRailTopics,
  deliver: (feed: Topic, payload: string) => void,
  up: () => void,
  server = NETWORK_RAIL,
): Promise<never> {
  const { promise: ended, reject } = Promise.withResolvers<never>();
  const client = new Client({
    webSocketFactory: () => tcpSocket(server),
    reconnectDelay: 0,
    connectHeaders: { login: login.username, passcode: login.password, ...(isDurable && { "client-id": login.username }) },
    heartbeatIncoming: HEARTBEAT_MS,
    heartbeatOutgoing: HEARTBEAT_MS,
    onConnect: () => {
      for (const feed of feeds) {
        client.subscribe(`/topic/${TOPICS[feed]}`, ({ body }) => deliver(feed, body), {
          id: feed,
          ...(isDurable && { "activemq.subscriptionName": `open-gbr-${feed}` }),
        });
      }
      up();
    },
    onStompError: () => reject(new Error("Network Rail refused the subscription")),
    onWebSocketClose: () => reject(new Error("Network Rail closed the connection")),
  });
  client.activate();
  try {
    return await ended;
  } finally {
    await client.deactivate({ force: true });
  }
}
