/**
 * Network Rail's reference files. CORPUS names places and SMART says which signal berths are at them, so without both
 * no train can be put on the map. They come with the same login as the feeds, and change every month or so.
 */
import * as Effect from "effect/Effect";
import { gunzipBounded, HeraHttp } from "@sibylline-labs/hera/http";
import { defineClient } from "@sibylline-labs/hera/v1/descriptors";
import { buildReference, type RailReference } from "@open-gbr/live-rail";
import type { NetworkRailLogin } from "../config.ts";
import type { EngineLogger } from "../log.ts";
import { keepLoaded } from "./keep-loaded.ts";

export const referenceFilesClient = defineClient({ to: "srn:res:network-rail/service/reference-files" });

const FILES = "https://publicdatafeeds.networkrail.co.uk/ntrod/SupportingFileAuthenticate";
const ANSWER_MS = 30_000;
/** Unpacked, each is about 10 MB. */
const LARGEST_BYTES = 64 * 1_048_576;

const REFRESH_MS = 24 * 3_600_000;

async function readFile(type: "CORPUS" | "SMART", { username, password }: NetworkRailLogin, from: string): Promise<string> {
  // The answer may be a redirect to where the file is stored. `fetch` does not take the login along to another site.
  const { bytes } = await Effect.runPromise(
    HeraHttp.requestBytes({
      url: `${from}?type=${type}`,
      headers: { authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}` },
      timeoutMs: ANSWER_MS,
      maxBytes: LARGEST_BYTES,
    }),
  );
  // The file itself is gzip. It is plain by now only if the reply also said so in its headers.
  const isGzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const plain = isGzip ? await gunzipBounded(bytes, LARGEST_BYTES) : bytes;
  if (plain === null) throw new Error(`${type} is larger than expected`);
  return new TextDecoder().decode(plain);
}

/** Fails when either file is missing or holds nothing that can be read. */
export async function loadReference(login: NetworkRailLogin, from = FILES): Promise<RailReference> {
  const [corpus, smart] = await Promise.all([readFile("CORPUS", login, from), readFile("SMART", login, from)]);
  const reference = buildReference({ corpus, smart });
  if (reference.size.places === 0 || reference.size.berths === 0) throw new Error("The reference files name no places");
  return reference;
}

export interface KeepReferenceOptions {
  readonly log: EngineLogger;
  readonly load: () => Promise<RailReference>;
  readonly use: (reference: RailReference) => void;
  readonly wait?: (ms: number) => Promise<void>;
}

/** Loads the reference now and again every day. Resolves when the first try has ended. */
export function keepReference({ log, load, use, wait }: KeepReferenceOptions): Promise<void> {
  return keepLoaded({
    everyMs: REFRESH_MS,
    ...(wait && { wait }),
    load: async () => {
      const reference = await load();
      use(reference);
      log.sync.info("live.reference_loaded", { ...reference.size, rowsRefused: reference.rowsRefused });
    },
    onFailed: (retryMs, error) => log.sync.warn("live.reference_failed", { retryMs, error }),
  });
}
