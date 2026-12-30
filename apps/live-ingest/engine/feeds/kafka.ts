/** Rail Data Marketplace products: Confluent Kafka over TLS. */
import { Consumer, MessagesStreamFallbackModes, MessagesStreamModes } from "@platformatic/kafka";
import { defineClient } from "@sibylline-labs/hera/v1/descriptors";
import type { KafkaProduct } from "../config.ts";

export const marketplaceClient = defineClient({ to: "srn:res:rail-data-marketplace/service/kafka" });

/**
 * Reads one topic until the connection ends. Nothing is committed: the picture is rebuilt from what
 * arrives next, and replaying a backlog would only put trains where they used to be. One consumer takes every
 * partition, because Darwin numbers its messages across all of them.
 */
export async function readTopic(
  { brokers, topic, groupId, username, password }: KafkaProduct,
  deliver: (payload: string) => void,
  up: () => void,
): Promise<void> {
  const consumer = new Consumer({
    clientId: "open-gbr-live",
    groupId,
    bootstrapBrokers: [...brokers],
    tls: {},
    tlsServerName: true,
    sasl: { mechanism: "PLAIN", username, password },
    connectTimeout: 10_000,
    retries: 0,
  });
  try {
    const stream = await consumer.consume({
      topics: [topic],
      mode: MessagesStreamModes.LATEST,
      fallbackMode: MessagesStreamFallbackModes.LATEST,
      autocommit: false,
      sessionTimeout: 15_000,
      heartbeatInterval: 5_000,
    });
    up();
    for await (const { value } of stream) deliver(value.toString("utf8"));
  } finally {
    await consumer.close(true);
  }
}
