/**
 * What a builder does with their apps, for `/developers`, over the clients Worker's binding.
 *
 * Invariants:
 *  - The accounts Worker answers whose session this is, and only that user id goes on to the clients Worker.
 *  - A request that names a passenger other than its bearer's is refused before any Worker hears of it.
 *  - Every write is counted against its caller's network first. With no limiter, it is refused.
 *  - These routes are on the internal door. The public one has none of them.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Hera } from "@sibylline-labs/hera";
import { AppDetails, ClientId, ContactCode, GithubReturn } from "../../clients/src/contract.ts";
import { type AccountsEnv, count, namedSession } from "./accounts.ts";
import type { GatewayClients } from "./clients.ts";
import { serveAtEdge } from "./edge.ts";

const SERVICE = "open-gbr-gateway";
/** Five origins, five redirect addresses and the rest, each at its longest. */
const MAX_BODY_BYTES = 16_384;

export const isDevelopersPath = (pathname: string): boolean =>
  pathname === "/v1/developers" || pathname.startsWith("/v1/developers/");

export function makeDevelopersRoutes({
  env,
  clients: { accounts, registry },
}: {
  readonly env: AccountsEnv;
  readonly clients: Pick<GatewayClients, "accounts" | "registry">;
}) {
  const builder = Hera.fn("Gateway.builder")(function* (request: Request) {
    const { userId } = yield* accounts.account(yield* namedSession(request));
    return userId;
  });
  /** Counted by route and not by app, or each app's id would have an allowance of its own. */
  const change = (request: Request, route: string) =>
    Effect.andThen(count(request, env.SIGN_IN_LIMIT, route), builder(request));

  const service = { service: SERVICE } as const;
  const body = { ...service, maxBodyBytes: MAX_BODY_BYTES } as const;
  const params = Schema.Struct({ clientId: ClientId });

  const router = Hera.router([
    Hera.publicRoute({
      ...service,
      method: "GET",
      name: "Gateway.builderPortal",
      path: "/v1/developers",
      handler: ({ request }) => Effect.flatMap(builder(request), (id) => registry.builderPortal({ builder: id })),
    }),
    Hera.publicRoute({
      ...body,
      method: "POST",
      name: "Gateway.startGithubLink",
      path: "/v1/developers/github/start",
      handler: ({ request }) =>
        Effect.flatMap(change(request, "github"), (id) => registry.startGithubLink({ builder: id })),
    }),
    Hera.publicRoute({
      ...body,
      method: "POST",
      name: "Gateway.finishGithubLink",
      path: "/v1/developers/github/finish",
      body: GithubReturn,
      handler: ({ request, body: proof }) =>
        Effect.flatMap(change(request, "github"), (id) => registry.finishGithubLink({ builder: id, ...proof })),
    }),
    Hera.publicRoute({
      ...service,
      method: "DELETE",
      name: "Gateway.unlinkGithub",
      path: "/v1/developers/github",
      handler: ({ request }) => Effect.flatMap(change(request, "github"), (id) => registry.unlinkGithub({ builder: id })),
    }),
    Hera.publicRoute({
      ...body,
      method: "POST",
      name: "Gateway.registerApp",
      path: "/v1/developers/apps",
      body: AppDetails,
      handler: ({ request, body: app }) =>
        Effect.flatMap(change(request, "apps"), (id) => registry.registerApp({ builder: id, app })),
    }),
    Hera.publicRoute({
      ...body,
      method: "PUT",
      name: "Gateway.updateApp",
      path: "/v1/developers/apps/:clientId",
      params,
      body: AppDetails,
      handler: ({ request, params: { clientId }, body: app }) =>
        Effect.flatMap(change(request, "apps"), (id) => registry.updateApp({ builder: id, clientId, app })),
    }),
    Hera.publicRoute({
      ...service,
      method: "DELETE",
      name: "Gateway.deleteApp",
      path: "/v1/developers/apps/:clientId",
      params,
      handler: ({ request, params: { clientId } }) =>
        Effect.flatMap(change(request, "apps"), (id) => registry.deleteApp({ builder: id, clientId })),
    }),
    Hera.publicRoute({
      ...body,
      method: "POST",
      name: "Gateway.startContact",
      path: "/v1/developers/apps/:clientId/contact/start",
      params,
      handler: ({ request, params: { clientId } }) =>
        Effect.andThen(
          count(request, env.EMAIL_LIMIT, "contact"),
          Effect.flatMap(builder(request), (id) => registry.startContact({ builder: id, clientId })),
        ),
    }),
    Hera.publicRoute({
      ...body,
      method: "POST",
      name: "Gateway.verifyContact",
      path: "/v1/developers/apps/:clientId/contact/verify",
      params,
      body: ContactCode,
      handler: ({ request, params: { clientId }, body: { code } }) =>
        Effect.flatMap(change(request, "contact"), (id) => registry.verifyContact({ builder: id, clientId, code })),
    }),
  ]);
  return serveAtEdge(router);
}
