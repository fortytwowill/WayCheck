import { useEffect, useMemo, useState } from "react";

const SAVED_MS = 2000;

export interface SavedTimer {
  flash(): void;
  cancel(): void;
}

/** Sets `saved` on for two seconds per `flash()`; a second save restarts the count. */
export function savedTimer(setSaved: (saved: boolean) => void): SavedTimer {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    flash() {
      setSaved(true);
      clearTimeout(timer);
      timer = setTimeout(() => setSaved(false), SAVED_MS);
    },
    cancel() {
      clearTimeout(timer);
    },
  };
}

/** True for two seconds after `flash()`: a Save button shows "Saved" on itself. */
export function useSavedFlash(): [boolean, () => void] {
  const [saved, setSaved] = useState(false);
  const timer = useMemo(() => savedTimer(setSaved), []);
  useEffect(() => () => timer.cancel(), [timer]);
  return [saved, timer.flash];
}
