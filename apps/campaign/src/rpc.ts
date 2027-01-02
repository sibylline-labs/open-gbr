/** Builds every RPC method of this Worker: its input is decoded, and a throw becomes a 503 logged by class name. */
import { Hera, type HeraRpcInvokeMeta, type HeraRpcResult } from "@sibylline-labs/hera";
import type { Effect, Schema } from "effect";
import { CampaignCodes } from "./contract.ts";
import { SERVICE } from "./env.ts";
import { log } from "./log.ts";

const options = {
  service: SERVICE,
  onDefect: ({ operation, defect_name }: { readonly operation: string; readonly defect_name: string }) =>
    log.sync.error("campaign.defect", { operation, defect_name }),
};

export function answer<A, I, Output>(
  name: string,
  schema: Schema.Codec<A, I>,
  input: I,
  handler: (input: A) => Effect.Effect<Output, unknown>,
  meta?: HeraRpcInvokeMeta,
): Promise<HeraRpcResult<Output>> {
  const method: (input: I, meta?: HeraRpcInvokeMeta) => Promise<HeraRpcResult<Output>> = Hera.rpcMethod(
    name,
    { ...options, input: schema, handler },
  );
  return method(input, meta);
}

/** A client for this Worker's Durable Object. */
export const objectClient = <T extends object>(stub: T) =>
  Hera.rpcClient(stub, { service: SERVICE, codes: [CampaignCodes] });
