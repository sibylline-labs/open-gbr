/** Builds every RPC method of this Worker: its input is decoded, and a throw becomes a 503 logged by class name. */
import { Hera, HeraError, type HeraRpcInvokeMeta, type HeraRpcResult } from "@sibylline-labs/hera";
import { ClientAccessCodes } from "@sibylline-labs/hera/oauth";
import { Effect, type Schema } from "effect";
import { ClientsCodes } from "./contract.ts";
import { SERVICE } from "./env.ts";
import { log } from "./log.ts";

/** Where Hera's registry and grants refuse in other words than this Worker's. Their other codes are the same. */
const RENAMED: Readonly<Record<string, "mode_fixed" | "unavailable">> = {
  details_fixed: "mode_fixed",
  secret_unconfigured: "unavailable",
};
const inOwnCodes = (error: unknown): unknown => {
  const renamed = HeraError.is(error) ? RENAMED[error.code] : undefined;
  return renamed === undefined ? error : ClientsCodes.make(renamed);
};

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
    handler: (decoded: A) => Effect.mapError(handler(decoded), inOwnCodes),
  });
  return method(input, meta);
}

/** A client for one of this Worker's objects. It tries once and keeps this Worker's own codes. */
export const objectClient = <T extends object>(stub: T) =>
  Hera.rpcClient(stub, { service: SERVICE, codes: [ClientsCodes, ClientAccessCodes] });
