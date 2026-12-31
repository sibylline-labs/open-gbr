/**
 * What `open-gbr-gateway` asks `open-gbr-clients` about the apps other people build on the public API.
 *
 * Invariants:
 *  - An origin is an exact `https://` host, with a port if it has one. A pattern, a path or a trailing slash is none.
 *  - Only an `active` app has an origin the gateway may answer to.
 *  - Every input is closed and bounded, and every refusal text is fixed and names no value.
 */
import { HeraError } from "@sibylline-labs/hera/errors";
import type { HeraRpcInvokeMeta, HeraRpcResult } from "@sibylline-labs/hera/rpc";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { Schema } from "effect";

export const ORIGINS_PER_CLIENT = 5;

export const ClientId = HeraSchema.brandedId("ClientId", /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
export type ClientId = typeof ClientId.Type;

/** An origin exactly as a browser sends it, so that the two are compared byte for byte. */
export const AppOrigin = Schema.String.check(
  Schema.isPattern(/^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::[1-9]\d{0,4})?$/),
  Schema.isMaxLength(267),
);

/** `bff` calls from its own server. `spa` calls from its visitors' browsers. */
export const ClientMode = Schema.Literals(["bff", "spa"]);
export const ClientStatus = Schema.Literals(["pending_contact", "active", "suspended", "deleted_retired"]);

export const ClientRef = HeraSchema.closedStruct({ clientId: ClientId });
/** @pragma:obj srn:obj:clients/app#presented (entry) */
export type ClientRef = typeof ClientRef.Type;

export const OriginQuery = HeraSchema.closedStruct({ origin: AppOrigin });
export type OriginQuery = typeof OriginQuery.Type;

/** What the gateway needs to know of an app to serve it, and no more. */
export const ClientStanding = HeraSchema.closedStruct({
  clientId: ClientId,
  mode: ClientMode,
  status: ClientStatus,
  origins: Schema.Array(AppOrigin).check(Schema.isMaxLength(ORIGINS_PER_CLIENT)),
});
export type ClientStanding = typeof ClientStanding.Type;

export interface OriginStanding {
  /** Whether an active app registered this exact origin. */
  readonly registered: boolean;
}

export const ClientsCodes = HeraError.codes("open_gbr", {
  invalid_client: { status: 401, publicMessage: "This app is not registered" },
  contact_unverified: { status: 403, publicMessage: "This app's contact address is not confirmed yet" },
  client_suspended: { status: 403, publicMessage: "This app is suspended" },
  unavailable: { status: 503, publicMessage: "App registration is unavailable. Try again later" },
});

type Rpc<Input, Output> = (input: Input, meta?: HeraRpcInvokeMeta) => Promise<HeraRpcResult<Output>>;

/** `srn:door:open-gbr-clients/registry`. */
export interface ClientsBinding {
  /** Refused with `invalid_client` for an app nobody registered. Any other app is answered with its status. */
  client: Rpc<typeof ClientRef.Encoded, ClientStanding>;
  originStanding: Rpc<typeof OriginQuery.Encoded, OriginStanding>;
}
