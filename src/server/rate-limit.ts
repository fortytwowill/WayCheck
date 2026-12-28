/**
 * A fixed-window counter per key, in this process's memory. One web process
 * serves an installation, so nothing has to be shared; a restart forgets the
 * counts. Time is passed in (invariant 6).
 */

export interface RateLimitOptions {
  /** Requests one key may make in a window. */
  readonly max: number;
  readonly windowMs: number;
  /** Keys remembered at once. A caller can invent keys, so memory is bounded. */
  readonly maxKeys?: number;
}

export interface RateLimiter {
  /** Counts one request. False when the key has used up its window. */
  take(key: string, now: Date): boolean;
}

const MAX_KEYS_DEFAULT = 10_000;

export function createRateLimiter(options: RateLimitOptions): RateLimiter {
  const { max, windowMs, maxKeys = MAX_KEYS_DEFAULT } = options;
  // Insertion order is window order: a key is inserted when its window starts.
  const windows = new Map<string, { startMs: number; count: number }>();

  /** Makes room for one key. One that used up its window goes last, so a flood of invented keys does not unblock it. */
  const makeRoom = (nowMs: number): void => {
    for (const [key, window] of windows) {
      if (nowMs - window.startMs < windowMs) break;
      windows.delete(key);
    }
    if (windows.size < maxKeys) return;
    let victim = windows.keys().next().value;
    for (const [key, window] of windows) {
      if (window.count < max) {
        victim = key;
        break;
      }
    }
    if (victim !== undefined) windows.delete(victim);
  };

  return {
    take(key, now) {
      const nowMs = now.getTime();
      const current = windows.get(key);
      if (current && nowMs - current.startMs < windowMs) {
        if (current.count >= max) return false;
        current.count += 1;
        return true;
      }
      windows.delete(key);
      makeRoom(nowMs);
      windows.set(key, { startMs: nowMs, count: 1 });
      return true;
    },
  };
}
