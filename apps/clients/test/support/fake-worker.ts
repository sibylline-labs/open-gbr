/** The clients Worker with two apps already registered, for the e2e suite. */
import { WorkerEntrypoint } from "cloudflare:workers";
import type { HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { ClientId, type ClientRef, type ClientsDirectory, type ClientStanding, type Nothing, type OriginQuery, type QuotaSpend, type TokenRequest } from "../../src/contract.ts";
import { fakeClients } from "./fake.ts";

const app = (id: string, status: ClientStanding["status"], origin: string): ClientStanding => ({
  clientId: ClientId.make(id),
  mode: "spa",
  status,
  origins: [origin],
});
const clients = fakeClients([
  app("01JGBR0000000000000000000A", "active", "https://a.example"),
  app("01JGBR0000000000000000000B", "active", "https://b.example"),
  app("01JGBR0000000000000000000C", "suspended", "https://suspended.example"),
]);

export class ClientsEntrypoint extends WorkerEntrypoint implements ClientsDirectory {
  client(input: typeof ClientRef.Encoded, meta?: HeraRpcInvokeMeta) {
    return clients.client(input, meta);
  }
  originStanding(input: typeof OriginQuery.Encoded, meta?: HeraRpcInvokeMeta) {
    return clients.originStanding(input, meta);
  }
  exchangeToken(input: typeof TokenRequest.Encoded, meta?: HeraRpcInvokeMeta) {
    return clients.exchangeToken(input, meta);
  }
  spendQuota(input: typeof QuotaSpend.Encoded, meta?: HeraRpcInvokeMeta) {
    return clients.spendQuota(input, meta);
  }
  signingKeys(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    return clients.signingKeys(input, meta);
  }
}
export default { fetch: () => new Response(null, { status: 404 }) };
