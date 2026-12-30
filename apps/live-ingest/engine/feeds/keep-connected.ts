import type { EngineLogger } from "../log.ts";

const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 60_000;

export interface KeepConnectedOptions {
  readonly name: string;
  readonly log: EngineLogger;
  /** Runs until the connection ends, and calls `up` once it is receiving. */
  readonly connect: (up: () => void) => Promise<void>;
  readonly wait?: (ms: number) => Promise<void>;
}

/** Holds one upstream connection open for the life of the process, however often it drops. */
export async function keepConnected({ name, log, connect, wait = Bun.sleep }: KeepConnectedOptions): Promise<never> {
  let retryMs = FIRST_WAIT_MS;
  for (;;) {
    try {
      await connect(() => {
        retryMs = FIRST_WAIT_MS;
        log.sync.info("live.feed_connected", { feed: name });
      });
      log.sync.warn("live.feed_lost", { feed: name, retryMs });
    } catch (error) {
      log.sync.warn("live.feed_lost", { feed: name, retryMs, error });
    }
    await wait(retryMs);
    retryMs = Math.min(retryMs * 2, LONGEST_WAIT_MS);
  }
}
