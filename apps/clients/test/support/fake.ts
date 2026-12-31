/** The clients Worker's contract over a list of apps held in memory, for tests of the Workers that call it. */
import { Effect } from "effect";
import { ClientRef, type ClientsDirectory, ClientsCodes, type ClientStanding, OriginQuery } from "../../src/contract.ts";
import { answer } from "../../src/rpc.ts";

export const fakeClients = (apps: readonly ClientStanding[]): ClientsDirectory => ({
  client: (input, meta) =>
    answer("client", ClientRef, input, ({ clientId }) => {
      const app = apps.find((held) => held.clientId === clientId);
      return app === undefined ? Effect.fail(ClientsCodes.make("invalid_client")) : Effect.succeed(app);
    }, meta),
  originStanding: (input, meta) =>
    answer("originStanding", OriginQuery, input, ({ origin }) =>
      Effect.succeed({ registered: apps.some(({ status, origins }) => status === "active" && origins.includes(origin)) }), meta),
});
