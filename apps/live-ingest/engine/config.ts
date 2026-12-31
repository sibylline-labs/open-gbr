/** Decides, once at start, whether this engine reads the real railway or the replay. */
import * as Schema from "effect/Schema";
import { HeraConfig } from "@sibylline-labs/hera/config";
import type { FeedName } from "@open-gbr/live-rail";
import type { FEED_SECRETS } from "../src/contract.ts";

type FeedSecret = (typeof FEED_SECRETS)[number];
export type EngineEnv = { readonly [K in FeedSecret]?: string | undefined };

/** One marketplace product. Each has its own topic, consumer group and login, so they are set or missing together. */
const KafkaProduct = Schema.Struct({
  brokers: Schema.NonEmptyArray(Schema.String.check(Schema.isPattern(/^[\w.-]+:\d{1,5}$/))),
  topic: Schema.NonEmptyString,
  groupId: Schema.NonEmptyString,
  username: Schema.NonEmptyString,
  password: Schema.NonEmptyString,
});
export type KafkaProduct = typeof KafkaProduct.Type;

const NetworkRailLogin = Schema.Struct({ username: Schema.NonEmptyString, password: Schema.NonEmptyString });
export type NetworkRailLogin = typeof NetworkRailLogin.Type;

export type KafkaFeed = KafkaProduct & { readonly feed: FeedName };
export interface NetworkRail {
  readonly login: NetworkRailLogin;
  /** Those the marketplace does not supply. The login is used for the reference files and VSTP whatever is here. */
  readonly feeds: readonly ("td" | "trust")[];
}

export type EngineConfig =
  | { readonly mode: "simulated" }
  | {
      readonly mode: "live";
      readonly kafka: readonly KafkaFeed[];
      readonly networkRail: NetworkRail | null;
      /** Feeds that must all be heard for the data to be called fresh. */
      readonly required: readonly FeedName[];
    };

/** Names the setting at fault and never its value. */
export class EngineConfigError extends Error {
  override readonly name = "EngineConfigError";
  readonly variable: FeedSecret;
  constructor(variable: FeedSecret) {
    super(`${variable} is set but does not match its documented layout`);
    this.variable = variable;
  }
}

function read<S extends Schema.Top & { readonly DecodingServices: never }>(
  env: EngineEnv,
  variable: FeedSecret,
  schema: S,
): S["Type"] | null {
  const secret = HeraConfig.secret({ ...env }, variable, schema);
  if (HeraConfig.isUnconfigured(secret)) return null;
  if (!HeraConfig.isValid(secret)) throw new EngineConfigError(variable);
  return HeraConfig.unwrap(secret.value);
}

export function readEngineConfig(env: EngineEnv): EngineConfig {
  const product = Schema.fromJsonString(KafkaProduct);
  const kafka = (
    [
      ["darwin", "RDM_KAFKA_DARWIN"],
      ["td", "RDM_KAFKA_TD"],
      ["trust", "RDM_KAFKA_TRUST"],
    ] as const
  ).flatMap(([feed, variable]) => {
    const settings = read(env, variable, product);
    return settings === null ? [] : [{ feed, ...settings }];
  });
  const login = read(env, "NROD_STOMP", Schema.fromJsonString(NetworkRailLogin));
  if (kafka.length === 0 && login === null) return { mode: "simulated" };
  const feeds = (["td", "trust"] as const).filter((feed) => !kafka.some((held) => held.feed === feed));
  const networkRail = login && { login, feeds };
  const connected = new Set<FeedName>([...kafka.map(({ feed }) => feed), ...(networkRail?.feeds ?? [])]);
  // TRUST goes quiet for a while every week, so it is relied on only when it is all there is.
  const steady = (["td", "darwin"] as const).filter((feed) => connected.has(feed));
  return { mode: "live", kafka, networkRail, required: steady.length > 0 ? steady : ["trust"] };
}
