import type { Effect } from "effect";
import type { HeraError, HeraHttpRpcClient, HeraRpcClient } from "@sibylline-labs/hera";
import type { DarwinBoardBinding } from "@open-gbr/darwin-ingest/contract";
import type { Rsps3001DecodedBarcode } from "@open-gbr/rail-core";

/** What the tools read from. An absent one answers 503 to the tools that need it, and leaves the rest alone. */
export interface RailReadPorts {
  readonly journey: HeraHttpRpcClient | undefined;
  readonly darwin: HeraRpcClient<DarwinBoardBinding> | undefined;
  /** HTTP, as the live Worker's own stream is. */
  readonly live: { fetch(request: Request): Promise<Response> } | undefined;
  /** Checks a barcode's signature and opens it. */
  readonly openBarcode: (barcode233: string) => Effect.Effect<Rsps3001DecodedBarcode, HeraError>;
}
