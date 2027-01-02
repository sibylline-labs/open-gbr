import { useCallback, useState } from "react";

/** Runs one action at a time and keeps what the last one failed with. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<unknown>(null);
  const run = async (action: () => Promise<unknown>) => {
    setRefusal(null);
    setBusy(true);
    try {
      await action();
    } catch (reason) {
      setRefusal(reason);
    } finally {
      setBusy(false);
    }
  };
  const clear = useCallback(() => setRefusal(null), []);
  return { busy, refusal, run, clear };
}
