/** One app, or one origin and the app that registered it. Nothing registers either yet, so both are unknown. */
import type { HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { KeyedDurableObject } from "@sibylline-labs/hera/durable-object";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Effect } from "effect";
import type { ClientStanding } from "./contract.ts";
import { SERVICE } from "./env.ts";
import { registryKey } from "./namer.ts";
import { answer } from "./rpc.ts";

const Nothing = HeraSchema.closedStruct({});
const Base = KeyedDurableObject.configure({ service: SERVICE, key: registryKey, migrations: [] });

export class ClientRegistryDO extends Base {
  /** The app this object is named for, or null. Asking stores nothing. */
  standing(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    return answer("registry.standing", Nothing, input, () => Effect.succeed<ClientStanding | null>(null), meta);
  }
}
