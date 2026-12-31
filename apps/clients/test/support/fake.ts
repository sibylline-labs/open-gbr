/** The clients Worker's contract over a list of apps held in memory, for tests of the Workers that call it. */
import type { HeraError } from "@sibylline-labs/hera/errors";
import { Effect } from "effect";
import { ClientRef, type ClientsDirectory, ClientsCodes, type ClientStanding, Nothing, OriginQuery, type QuotaBucket, QuotaSpend, type SigningKeys, TokenRequest } from "../../src/contract.ts";
import { answer } from "../../src/rpc.ts";

/** `keys` are the ones that tokens are checked with. It issues none itself. */
export const fakeClients = (
  apps: readonly ClientStanding[],
  keys: () => SigningKeys = () => ({ keys: [] }),
  day: () => Effect.Effect<QuotaBucket, HeraError> = () => Effect.succeed("ok"),
): ClientsDirectory => ({
  client: (input, meta) =>
    answer("client", ClientRef, input, ({ clientId }) => {
      const app = apps.find((held) => held.clientId === clientId);
      return app === undefined ? Effect.fail(ClientsCodes.make("invalid_client")) : Effect.succeed(app);
    }, meta),
  originStanding: (input, meta) =>
    answer("originStanding", OriginQuery, input, ({ origin }) =>
      Effect.succeed({ registered: apps.some(({ status, origins }) => status === "active" && origins.includes(origin)) }), meta),
  exchangeToken: (input, meta) =>
    answer("exchangeToken", TokenRequest, input, () => Effect.fail(ClientsCodes.make("unavailable")), meta),
  spendQuota: (input, meta) => answer("spendQuota", QuotaSpend, input, () => Effect.map(day(), (bucket) => ({ bucket })), meta),
  signingKeys: (input, meta) => answer("signingKeys", Nothing, input, () => Effect.succeed(keys()), meta),
});
