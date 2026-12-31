/** Builds every RPC method of this Worker: its input is decoded, and a throw becomes a 503 logged by class name. */
import { Hera, type HeraRpcInvokeMeta, type HeraRpcResult } from "@sibylline-labs/hera";
import { createHeraLogger } from "@sibylline-labs/hera/logger";
import type { Effect, Schema } from "effect";
import { ClientsCodes } from "./contract.ts";
import { SERVICE } from "./env.ts";

const log = createHeraLogger({ service: SERVICE, events: ["clients.defect"] });

export function answer<A, I, Output>(
  name: string,
  schema: Schema.Codec<A, I>,
  input: I,
  handler: (input: A) => Effect.Effect<Output, unknown>,
  meta?: HeraRpcInvokeMeta,
): Promise<HeraRpcResult<Output>> {
  const method: (input: I, meta?: HeraRpcInvokeMeta) => Promise<HeraRpcResult<Output>> = Hera.rpcMethod(name, {
    service: SERVICE,
    onDefect: ({ operation, defect_name }: { readonly operation: string; readonly defect_name: string }) =>
      log.sync.error("clients.defect", { operation, defect_name }),
    input: schema,
    handler,
  });
  return method(input, meta);
}

/** A client for one of this Worker's objects. It tries once and keeps this Worker's own codes. */
export const objectClient = <T extends object>(stub: T) =>
  Hera.rpcClient(stub, { service: SERVICE, codes: [ClientsCodes] });
