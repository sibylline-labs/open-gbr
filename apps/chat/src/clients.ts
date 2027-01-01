/** One client per `clients` entry in `pragma.ts`. None of them can issue, pay or change anything. */
import { Hera, HeraError } from "@sibylline-labs/hera";
import { defineClient } from "@sibylline-labs/hera/v1/descriptors";
import { createRsa1024PublicKeyVerifier, decodeRsps3001Type06, RspTestSigner } from "@open-gbr/rail-core";
import type { RailReadPorts } from "@open-gbr/rail-tools";
import { Effect, Result } from "effect";
import type { ChatEnv } from "./env.ts";
import { type ChatModelPort, modelSettings, openAiCompatible } from "./model.ts";

export const journeyClient = defineClient({
  to: "srn:door:open-gbr-journey/search",
  in: ["srn:obj:journey/query#raw"],
});
export const darwinClient = defineClient({
  to: "srn:door:open-gbr-darwin-ingest/board",
  in: ["srn:obj:darwin/board-query#raw"],
});
export const liveClient = defineClient({
  to: "srn:door:open-gbr-live-ingest/live",
  in: ["srn:obj:live/scope-query#raw"],
});

/** `pragma lint` checks each factory against `pragma.ts`, and finds them by the name `clients`. */
export const clients = {
  journey: (env: ChatEnv): RailReadPorts["journey"] =>
    env.JOURNEY && Hera.httpRpcClient(env.JOURNEY, { service: "journey", propagate: true }),
  darwin: (env: ChatEnv): RailReadPorts["darwin"] => env.DARWIN && Hera.rpcClient(env.DARWIN, { service: "darwin" }),
  live: (env: ChatEnv): RailReadPorts["live"] => env.LIVE_INGEST,
  /** The model, or the name of the setting it lacks. */
  aiGateway: (env: ChatEnv): Result.Result<ChatModelPort, string> =>
    Result.map(modelSettings(env), (settings) => openAiCompatible(settings)),
};
export type ChatClients = { readonly [K in keyof typeof clients]: ReturnType<(typeof clients)[K]> };

/** Holds the public half of the test issuer's key, so it can check a ticket and not make one. */
const verifier = createRsa1024PublicKeyVerifier(new RspTestSigner().publicKey);

/** Opens a ticket's barcode here. That reads no ledger, so this Worker needs no binding to the ticketing one. */
export const openBarcode: RailReadPorts["openBarcode"] = (barcode) =>
  decodeRsps3001Type06({ barcode, verifier }).pipe(
    Effect.mapError(() => HeraError.badRequest("That barcode is not a ticket this site can check")),
  );
