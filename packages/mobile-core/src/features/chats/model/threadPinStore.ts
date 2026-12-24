import type { KVService } from "@ryco/client-runtime/platform";
import {
  pinnedThreadKeyList,
  sanitizePinnedThreadKeys,
  setThreadKeyPinned,
  type PinnedThreadKeys,
  type ThreadPinStore,
} from "@ryco/client-runtime/state/threads/threadPins";

const STORAGE_KEY = "ryco.pinnedThreadKeys";
const EMPTY: PinnedThreadKeys = {};

export interface DeviceThreadPinStore extends ThreadPinStore {
  readonly read: () => PinnedThreadKeys;
  /** Reads the saved pins once; pins changed meanwhile win over the saved ones. */
  readonly hydrate: () => void;
  /** Forgets everything, as a new process would. */
  readonly reset: () => void;
}

/**
 * Pinned threads on this device, by scoped thread key. Pins are UI state, not
 * node state: web keeps its own, the phone keeps these. Pinned threads lead
 * the Inbox in their own section and never auto-settle.
 */
export function createDeviceThreadPinStore(
  kv: Pick<KVService, "getItem" | "setItem">,
): DeviceThreadPinStore {
  let state: PinnedThreadKeys = EMPTY;
  let hydration: "idle" | "loading" | "done" = "idle";
  /** Pins changed while the saved ones load; they win over the saved ones. */
  let pendingChanges: Map<string, boolean> | null = null;
  const listeners = new Set<() => void>();

  const setState = (next: PinnedThreadKeys): void => {
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };

  const persist = (): void => {
    // Writing before the saved pins are read would drop them; hydration saves the merge.
    if (hydration !== "done") return;
    void kv.setItem(STORAGE_KEY, JSON.stringify(pinnedThreadKeyList(state))).catch(() => {
      // Best effort: an unsaved pin is lost on restart, nothing else.
    });
  };

  const hydrate = (): void => {
    if (hydration !== "idle") return;
    hydration = "loading";
    const changedBeforeHydration = new Map<string, boolean>();
    pendingChanges = changedBeforeHydration;
    void kv
      .getItem(STORAGE_KEY)
      .then((raw) => {
        let merged: PinnedThreadKeys;
        try {
          merged = raw === null ? EMPTY : sanitizePinnedThreadKeys(JSON.parse(raw));
        } catch {
          merged = EMPTY;
        }
        for (const [threadKey, pinned] of changedBeforeHydration) {
          merged = setThreadKeyPinned(merged, threadKey, pinned);
        }
        hydration = "done";
        pendingChanges = null;
        setState(merged);
        if (changedBeforeHydration.size > 0) persist();
      })
      .catch(() => {
        // Unreadable: keep what changed meanwhile and save it over the unreadable copy.
        hydration = "done";
        pendingChanges = null;
        if (changedBeforeHydration.size > 0) persist();
      });
  };

  return {
    read: () => state,
    hydrate,
    isPinned: (threadKey) => state[threadKey] === true,
    setPinned: (threadKey, pinned) => {
      hydrate();
      pendingChanges?.set(threadKey, pinned);
      setState(setThreadKeyPinned(state, threadKey, pinned));
      persist();
    },
    subscribe: (listener) => {
      hydrate();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reset: () => {
      state = EMPTY;
      hydration = "idle";
      pendingChanges = null;
      listeners.clear();
    },
  };
}
