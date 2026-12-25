import type { KVService } from "@ryco/client-runtime/platform";

import {
  DEFAULT_PULL_REQUEST_TAB_STATE,
  PULL_REQUEST_TAB_STATE_KEY,
  sanitizePullRequestTabState,
  type PullRequestTabState,
} from "./model/pullRequestTabStateModel.ts";

function parseSaved(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/**
 * The tab's place, one copy per app: the tab and a pushed per-repository list
 * share it, and it outlives the screen so returning to the tab keeps its
 * place. The saved state is read with the first subscription.
 */
export function createPullRequestTabStateStore(kv: KVService) {
  let current: PullRequestTabState = DEFAULT_PULL_REQUEST_TAB_STATE;
  let loaded = false;
  let loading: Promise<void> | null = null;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of [...listeners]) listener();
  };

  const load = () => {
    if (loaded || loading !== null) return;
    loading = kv
      .getItem(PULL_REQUEST_TAB_STATE_KEY)
      .then((raw) => {
        // A change made before the saved state arrived wins over it.
        if (!loaded) current = sanitizePullRequestTabState(parseSaved(raw));
      })
      .catch(() => undefined)
      .finally(() => {
        loaded = true;
        emit();
      });
  };

  return {
    read: (): PullRequestTabState => current,
    /** Whether the saved state has been read (the picker waits for it before choosing). */
    isLoaded: (): boolean => loaded,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      load();
      return () => {
        listeners.delete(listener);
      };
    },
    update: (change: (state: PullRequestTabState) => PullRequestTabState): void => {
      const next = change(current);
      loaded = true;
      if (next === current) return;
      current = next;
      emit();
      void kv.setItem(PULL_REQUEST_TAB_STATE_KEY, JSON.stringify(next)).catch(() => undefined);
    },
    /**
     * Back to the defaults, on the device too: the saved state names a
     * repository, so it goes with the cached content of the machines it came
     * from.
     */
    reset: (): void => {
      loaded = true;
      if (current !== DEFAULT_PULL_REQUEST_TAB_STATE) {
        current = DEFAULT_PULL_REQUEST_TAB_STATE;
        emit();
      }
      void kv.removeItem(PULL_REQUEST_TAB_STATE_KEY).catch(() => undefined);
    },
  };
}

export type PullRequestTabStateStore = ReturnType<typeof createPullRequestTabStateStore>;
