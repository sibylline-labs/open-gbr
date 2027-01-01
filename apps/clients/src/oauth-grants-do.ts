/**
 * What one passenger has let apps do in their name, and which assertions one server app has used: Hera's grants object, with
 * the list this site shows a passenger. `namer.ts` says which methods are for which.
 */
import type { HeraRpcInvokeMeta } from "@sibylline-labs/hera";
import { OAuthGrants } from "@sibylline-labs/hera/oauth";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Effect, Schema } from "effect";
import { ClientId, Nothing, Scope } from "./contract.ts";
import { type ClientsEnv, SERVICE } from "./env.ts";
import { grantsKey } from "./namer.ts";
import { REPLAY_WINDOW_MS } from "./proof.ts";
import { answer } from "./rpc.ts";
import { GRANTS_MIGRATIONS } from "./schema.ts";

/** How long a code works. An unused one is listed as granted that long before it runs out. */
const CODE_TTL_MS = 60 * 1000;
/** More than any passenger will consent to. It bounds the reply and the registry reads that follow. */
const APPS_LISTED = 200;
const readScopes = HeraSchema.decodeSync(Schema.fromJsonString(Schema.Array(Scope)));

const Base = OAuthGrants.configure<ClientsEnv, Scope>({
  service: SERVICE,
  scope: Scope,
  key: grantsKey,
  migrations: GRANTS_MIGRATIONS,
  codeTtlMs: CODE_TTL_MS,
  assertionWindowMs: REPLAY_WINDOW_MS,
});

export class OAuthGrantsDO extends Base {
  /** What can still be refreshed or redeemed: one row for each app and set of scopes, with its oldest grant's date, oldest first. */
  listApps(input: typeof Nothing.Encoded, meta?: HeraRpcInvokeMeta) {
    const now = this.now();
    return answer("grants.listApps", Nothing, input, () =>
      Effect.map(
        this.isInitialized()
          ? this.db.query<{ client_id: string; scopes: string; created_at: number }>(
              `WITH live AS (
                 SELECT client_id, scopes, created_at FROM grants g WHERE EXISTS
                   (SELECT 1 FROM refresh_tokens t WHERE t.grant_id = g.id AND t.spent = 0 AND t.expires_at > ?)
                 UNION ALL
                 SELECT client_id, scopes, expires_at - ? AS created_at FROM codes WHERE grant_id IS NULL AND expires_at > ?
               )
               SELECT client_id, scopes, MIN(created_at) AS created_at FROM live
               WHERE client_id IN (SELECT client_id FROM live GROUP BY client_id ORDER BY MIN(created_at) LIMIT ?)
               GROUP BY client_id, scopes ORDER BY created_at`,
              [now, CODE_TTL_MS, now, APPS_LISTED],
            )
          : Effect.succeed([]),
        (rows) => ({
          grants: rows.map((row) => ({
            clientId: ClientId.make(row.client_id),
            scopes: readScopes(row.scopes),
            createdAt: row.created_at,
          })),
        }),
      ), meta);
  }
}

export type PassengerGrantMethods = Pick<
  OAuthGrantsDO,
  "storeCode" | "redeem" | "rotate" | "listApps" | "revokeClient" | "retireClient" | "close"
>;
export type AssertionMethods = Pick<OAuthGrantsDO, "spendAssertion">;
