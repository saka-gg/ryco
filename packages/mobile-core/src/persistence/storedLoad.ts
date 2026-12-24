/** Waits between the reads of a store that does not answer; then only `retry` reads again. */
export const STORED_READ_RETRY_DELAYS_MS: ReadonlyArray<number> = [250, 1_000, 4_000];

/**
 * Reads what an earlier launch stored, once, for a store that keeps its values in memory and
 * writes them back whole. A read that fails says nothing about what is stored, so its owner must
 * not write until `isRead`: a write would replace everything it could not see. The owner merges
 * what came up meanwhile in `onRead`.
 *
 * Content that was read and makes no sense is another matter: `parseStored` drops it.
 */
export function createStoredLoad<Stored>(options: {
  /** Rejects when the storage did not answer. */
  readonly read: () => Promise<Stored>;
  /** Runs once, before anybody waiting hears of it. */
  readonly onRead: (stored: Stored) => void;
  /** The first read failed: go on without what is stored. */
  readonly onUnreadable?: () => void;
  /** The last timed retry failed too. */
  readonly onGaveUp?: () => void;
}) {
  let state: "idle" | "unreadable" | "read" = "idle";
  let attempt: Promise<boolean> | null = null;
  let retries = 0;
  let gaveUp = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  /** Bumped by a reset, so a read still on its way lands nowhere. */
  let generation = 0;
  let waiting: Array<() => void> = [];

  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const failed = () => {
    const first = state === "idle";
    state = "unreadable";
    const delay = STORED_READ_RETRY_DELAYS_MS[retries];
    if (timer === null && !stopped && delay !== undefined) {
      timer = setTimeout(() => {
        timer = null;
        retries += 1;
        void readNow();
      }, delay);
    }
    if (first) options.onUnreadable?.();
    if (delay === undefined && !gaveUp) {
      gaveUp = true;
      options.onGaveUp?.();
    }
  };

  function readNow(): Promise<boolean> {
    const started = generation;
    const current = (attempt ??= options.read().then(
      (stored) => {
        if (started !== generation) return false;
        attempt = null;
        stopTimer();
        state = "read";
        gaveUp = false;
        options.onRead(stored);
        for (const resolve of waiting.splice(0)) resolve();
        return true;
      },
      () => {
        if (started !== generation) return false;
        attempt = null;
        failed();
        return false;
      },
    ));
    return current;
  }

  return {
    /** Starts the read; false when it failed, though a later one may still succeed. */
    load: (): Promise<boolean> => {
      stopped = false;
      return state === "idle" ? readNow() : Promise.resolve(state === "read");
    },
    /** Reads again now if nothing was read yet: before a write, or when the app is back in front. */
    retry: (): void => {
      if (state !== "read") void readNow();
    },
    isRead: () => state === "read",
    /** It stays unreadable: worth telling the person. */
    hasGivenUp: () => gaveUp,
    whenRead: (): Promise<void> =>
      state === "read" ? Promise.resolve() : new Promise((resolve) => waiting.push(resolve)),
    /** No more timed reads, until the next `load`. */
    stop: (): void => {
      stopped = true;
      stopTimer();
    },
    resetForTests: (): void => {
      generation += 1;
      stopTimer();
      state = "idle";
      attempt = null;
      retries = 0;
      gaveUp = false;
      stopped = false;
      waiting = [];
    },
  };
}

/**
 * The stored JSON, or null when nothing is stored. What cannot be parsed was read and is of no
 * use: it counts as nothing and the next write replaces it. The log never quotes it.
 */
export function parseStored(raw: string | null, what: string): unknown {
  if (raw === null || raw.trim() === "") return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    console.warn(`${what} on this device could not be understood and will be replaced.`);
    return null;
  }
}
