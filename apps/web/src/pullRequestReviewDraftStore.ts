import {
  REVIEW_DRAFT_STORAGE_KEY,
  createReviewDraftStore,
  decodePersistedReviewDrafts,
  type ReviewDraft,
  type ReviewDraftStore,
} from "@ryco/client-runtime/state/pull-request-review";

import { create } from "zustand";
import { withBrowserStorageLock } from "./browserStorageLock";
import { isHostedHubMode } from "./env";

export const useReviewDraftStorageFailed = create<boolean>(() => false);

// Only the losing window holds this text. It never goes to disk or into
// a submission, and disappears with the draft or on explicit dismissal.
export const useReviewDraftConflicts = create<Readonly<Record<string, ReviewDraft>>>(() => ({}));

export function dismissReviewDraftConflict(key: string) {
  const { [key]: removed, ...rest } = useReviewDraftConflicts.getState();
  if (removed) useReviewDraftConflicts.setState(rest, true);
}

function draftText(draft?: ReviewDraft) {
  return JSON.stringify([draft?.summary, draft?.comments.map((c) => [c.id, c.body])]);
}

function storedDrafts(raw: string | null) {
  try {
    return decodePersistedReviewDrafts(raw ? JSON.parse(raw)?.state : null);
  } catch {
    return {};
  }
}

/** Storage events can arrive after this window has started another edit. Reconcile
 * the current value on writes too. Only compare decoded drafts when it changed. */
function bindReviewDrafts(view: Window) {
  const key = REVIEW_DRAFT_STORAGE_KEY;
  let storage: Storage;
  let observed: string | null;
  try {
    storage = view.localStorage;
    observed = storage.getItem(key);
  } catch {
    useReviewDraftStorageFailed.setState(true);
    return createReviewDraftStore();
  }
  let applying: "read" | "write" | null = null;
  let store: ReviewDraftStore;
  let pending: string | undefined;

  function write(value: string) {
    if (value !== observed) storage.setItem(key, value);
    observed = value;
    useReviewDraftStorageFailed.setState(false);
  }

  function flush() {
    const value = pending;
    pending = undefined;
    if (value !== undefined && !reconcile("write")) write(value);
  }

  function reconcile(mode: "read" | "write") {
    let raw: string | null;
    try {
      raw = storage.getItem(key);
    } catch {
      // Avoid replacing a value we could not read. Keep edits in this window.
      if (mode === "write") useReviewDraftStorageFailed.setState(true);
      return true;
    }
    if (raw === observed) return false;
    const before = storedDrafts(observed);
    const saved = storedDrafts(raw);
    observed = raw;
    const current = store.getState();
    const draftsByKey = mode === "write" ? { ...current.draftsByKey } : saved;
    // Keep references for untouched drafts. Transfer confirmations and submitted
    // comment cleanup use those references to recognize the exact text sent.
    for (const id of new Set([...Object.keys(before), ...Object.keys(saved)])) {
      if (JSON.stringify(before[id]) === JSON.stringify(saved[id])) {
        const existing = current.draftsByKey[id];
        if (mode === "read" && existing) draftsByKey[id] = existing;
        continue;
      }
      const copy = saved[id];
      const local = current.draftsByKey[id];
      if (
        mode === "write" &&
        copy &&
        local &&
        local.slot === copy.slot &&
        local.receivedFor === copy.receivedFor &&
        draftText(local) !== draftText(before[id]) &&
        draftText(local) !== draftText(copy)
      ) {
        useReviewDraftConflicts.setState({ [id]: local });
      }
      if (copy) draftsByKey[id] = copy;
      else delete draftsByKey[id];
    }
    // setState runs the runtime's normal serializer and size limit again. A
    // storage notification only updates memory. A local edit writes that merge.
    applying = mode;
    try {
      store.setState({
        draftsByKey,
        ...(raw === null ? { purgeGeneration: current.purgeGeneration + 1 } : {}),
      });
    } finally {
      applying = null;
    }
    return true;
  }

  store = createReviewDraftStore({
    storage: {
      getItem() {
        // A corrupt JSON envelope must not leave the store waiting for hydration.
        try {
          if (observed) JSON.parse(observed);
        } catch {
          return null;
        }
        return observed;
      },
      setItem(_, value) {
        if (applying === "read") return;
        if (applying === "write") return write(value);
        // Keep typing synchronous. Coalesce pending keystrokes, then merge
        // once under the same lock as the durable write.
        const queued = pending !== undefined;
        pending = value;
        if (queued) return;
        return withBrowserStorageLock(storage, key, flush).catch(() => {
          pending = undefined;
          useReviewDraftStorageFailed.setState(true);
        });
      },
      removeItem() {
        return withBrowserStorageLock(storage, key, () => {
          storage.removeItem(key);
          observed = null;
        });
      },
    },
  });
  store.subscribe((state, previous) => {
    for (const [id, conflict] of Object.entries(useReviewDraftConflicts.getState())) {
      const current = state.draftsByKey[id];
      if (
        state.purgeGeneration !== previous.purgeGeneration ||
        !current ||
        current.slot !== conflict.slot ||
        current.receivedFor !== conflict.receivedFor
      ) {
        dismissReviewDraftConflict(id);
      }
    }
  });
  const onStorage = (event: StorageEvent) => {
    // A pending write reads the latest value itself. Never replace unflushed text.
    if (pending !== undefined || useReviewDraftStorageFailed.getState()) return;
    if (event.storageArea && event.storageArea !== storage) return;
    if (event.key === key || event.key === null) reconcile("read");
  };
  view.addEventListener("storage", onStorage);
  import.meta.hot?.dispose(() => view.removeEventListener("storage", onStorage));
  return store;
}

/**
 * Pending pull request reviews written in this browser. Drafts are the user's
 * own text, so they survive reloads locally; hosted mode keeps them in memory
 * (a hosted browser must not persist anything node-owned or account-scoped).
 */
export const usePullRequestReviewDraftStore =
  typeof window !== "undefined" && !isHostedHubMode()
    ? bindReviewDrafts(window)
    : createReviewDraftStore();
