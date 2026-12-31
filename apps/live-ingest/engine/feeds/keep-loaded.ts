/** Keeps a slow-moving input fresh: loads it now, again on a timer, and sooner after a failure. */
export interface KeepLoadedOptions {
  readonly load: () => Promise<void>;
  readonly onFailed: (retryMs: number, error: unknown) => void;
  readonly everyMs: number;
  readonly wait?: (ms: number) => Promise<void>;
}

const FIRST_WAIT_MS = 5_000;
const LONGEST_WAIT_MS = 600_000;

/**
 * The last good load stays in use meanwhile. Resolves when the first try has ended, whichever way it went.
 */
export function keepLoaded({ load, onFailed, everyMs, wait = Bun.sleep }: KeepLoadedOptions): Promise<void> {
  const { promise: tried, resolve } = Promise.withResolvers<void>();
  const run = async (): Promise<never> => {
    let retryMs = FIRST_WAIT_MS;
    for (;;) {
      let waitMs = everyMs;
      try {
        await load();
        retryMs = FIRST_WAIT_MS;
      } catch (error) {
        onFailed(retryMs, error);
        waitMs = retryMs;
        retryMs = Math.min(retryMs * 2, LONGEST_WAIT_MS);
      }
      resolve();
      await wait(waitMs);
    }
  };
  void run();
  return tried;
}
