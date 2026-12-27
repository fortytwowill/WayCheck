import { useState } from "react";

/** One row action at a time: its button shows a spinner and the others wait until it ends. */
export function useRowActions() {
  const [pending, setPending] = useState<string | null>(null);

  const run = async (key: string, action: () => Promise<void>) => {
    setPending(key);
    try {
      await action();
    } finally {
      setPending(null);
    }
  };

  const busy = (key: string) => ({
    loading: pending === key,
    disabled: pending !== null && pending !== key,
  });

  return { run, busy, anyBusy: pending !== null };
}
