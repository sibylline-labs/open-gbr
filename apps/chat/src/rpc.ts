/** Builds the RPC methods of this Worker's object: input is decoded, and a throw becomes a 503 logged by class name. */
import { Hera, type HeraRpcInvokeMeta, type HeraRpcResult } from "@sibylline-labs/hera";
import type { Effect, Schema } from "effect";
import { ChatCodes } from "./contract.ts";
import { SERVICE } from "./env.ts";
import { log } from "./log.ts";

export const onDefect = ({ operation, defect_name }: { readonly operation: string; readonly defect_name: string }) =>
  log.sync.error("chat.defect", { operation, defect_name });

export function answer<A, I, Output>(
  name: string,
  schema: Schema.Codec<A, I>,
  input: I,
  handler: (input: A) => Effect.Effect<Output, unknown>,
  meta?: HeraRpcInvokeMeta,
): Promise<HeraRpcResult<Output>> {
  const method: (input: I, meta?: HeraRpcInvokeMeta) => Promise<HeraRpcResult<Output>> = Hera.rpcMethod(name, {
    service: SERVICE,
    onDefect,
    input: schema,
    handler,
  });
  return method(input, meta);
}

/** A client for this Worker's Durable Object. */
export const objectClient = <T extends object>(stub: T) =>
  Hera.rpcClient(stub, { service: SERVICE, codes: [ChatCodes] });
