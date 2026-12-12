import {
  hydratePromptStashState,
  partitionPromptStashAttachments,
  partitionPromptStashEntries,
  PROMPT_STASH_STORAGE_KEY,
  promptStashEntriesAttachmentCharacters,
  PromptStashEntry,
  type PersistedComposerImageAttachment,
  type PromptStashEntry as PromptStashEntryType,
} from "@ryco/client-runtime/state/composer";
import * as Schema from "effect/Schema";
import { create } from "zustand";

import { withBrowserStorageLock } from "./browserStorageLock";
import { isHostedHubMode } from "./env";

export interface PromptStashStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

interface PromptStashPersistenceResult {
  written: boolean;
  durable: boolean;
}

interface PromptStashPersistence {
  /** Undefined means unchanged or no longer shared. Null means another window cleared it. */
  readChange: () => string | null | undefined;
  write: (entries: ReadonlyArray<PromptStashEntryType>) => PromptStashPersistenceResult;
  mutate: <T>(operation: () => T) => Promise<T>;
  removeMalformed: (raw: string) => void;
}

export interface PromptStashStoreOptions {
  hosted?: boolean;
  getDurableStorage?: () => PromptStashStorage | null;
  memoryStorage?: PromptStashStorage;
}

function createSessionMemoryStorage(): PromptStashStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

function defaultDurableStorage(): PromptStashStorage | null {
  try {
    if (typeof window === "undefined") {
      return null;
    }
    // Reading the property itself can throw in sandboxed/blocked contexts.
    return window.localStorage;
  } catch {
    return null;
  }
}

function createPromptStashPersistence(options: PromptStashStoreOptions): PromptStashPersistence {
  const memoryStorage = options.memoryStorage ?? createSessionMemoryStorage();
  const hosted = options.hosted ?? false;
  let memoryOnly = hosted;
  let durableStorage: PromptStashStorage | null | undefined;
  let observed: string | null | undefined;

  const resolveDurableStorage = (): PromptStashStorage | null => {
    if (memoryOnly) return null;
    if (durableStorage !== undefined) return durableStorage;
    try {
      durableStorage = (options.getDurableStorage ?? defaultDurableStorage)();
    } catch {
      durableStorage = null;
    }
    if (!durableStorage) {
      memoryOnly = true;
    }
    return durableStorage;
  };

  const readFromMemory = (): string | null => {
    try {
      return memoryStorage.getItem(PROMPT_STASH_STORAGE_KEY);
    } catch {
      return null;
    }
  };

  // Keep the entire read/modify/write in the same synchronous critical section.
  // Hosted queues and storage failures stay private to this renderer.
  const mutate = async <T>(operation: () => T): Promise<T> => {
    const durable = resolveDurableStorage();
    return durable
      ? withBrowserStorageLock(durable, PROMPT_STASH_STORAGE_KEY, operation)
      : operation();
  };

  return {
    mutate,
    readChange: () => {
      const durable = resolveDurableStorage();
      if (durable) {
        try {
          const raw = durable.getItem(PROMPT_STASH_STORAGE_KEY);
          if (raw === observed) return undefined;
          observed = raw;
          return raw;
        } catch {
          memoryOnly = true;
        }
      }
      // A late storage failure must keep the queue already in this renderer.
      if (observed !== undefined) return undefined;
      observed = readFromMemory();
      return observed;
    },
    write: (entries) => {
      const serialized = JSON.stringify({ entries });
      const durable = resolveDurableStorage();
      if (durable) {
        try {
          durable.setItem(PROMPT_STASH_STORAGE_KEY, serialized);
          observed = serialized;
          return { written: true, durable: true };
        } catch {
          memoryOnly = true;
        }
      }
      try {
        memoryStorage.setItem(PROMPT_STASH_STORAGE_KEY, serialized);
        return { written: true, durable: false };
      } catch {
        return { written: false, durable: false };
      }
    },
    removeMalformed: (raw) => {
      // Hydration can run outside the lock. A peer can repair the queue
      // before cleanup runs, so compare again before removing anything.
      void mutate(() => {
        const storage = resolveDurableStorage() ?? memoryStorage;
        if (storage.getItem(PROMPT_STASH_STORAGE_KEY) === raw) {
          storage.removeItem(PROMPT_STASH_STORAGE_KEY);
        }
      }).catch(() => {
        // A cleanup failure must not make hydration throw.
      });
    },
  };
}

export interface PromptStashImageFinalization {
  attachments: ReadonlyArray<PersistedComposerImageAttachment>;
  droppedImageNames: ReadonlyArray<string>;
  unreadableImageNames: ReadonlyArray<string>;
}

export interface PromptStashStoreState {
  entries: ReadonlyArray<PromptStashEntryType>;
  hydrate: () => void;
  getEntries: () => ReadonlyArray<PromptStashEntryType>;
  getCount: () => number;
  stashEntry: (entry: PromptStashEntryType) => Promise<{
    evicted: PromptStashEntryType | null;
    written: boolean;
    durable: boolean;
  }>;
  takeEntry: (
    id: string,
    canTake?: () => boolean,
  ) => Promise<{
    entry: PromptStashEntryType | null;
    durable: boolean;
  }>;
  finalizeEntryImages: (
    id: string,
    result: PromptStashImageFinalization,
  ) => Promise<{
    attached: boolean;
    written: boolean;
    durable: boolean;
  }>;
}

// A cold reader treats unfinished images as orphaned. In the window still
// encoding them, Restore can use the live in-memory snapshot. Keep that
// marker only for entries still present after the latest storage read.
function withPendingImages(
  entries: readonly PromptStashEntryType[],
  held: readonly PromptStashEntryType[],
) {
  const pending = new Map(
    held.filter((entry) => entry.pendingImageCount > 0).map((entry) => [entry.id, entry]),
  );
  if (!pending.size) return entries;
  return entries.map((entry) => {
    const local = pending.get(entry.id);
    if (
      !local ||
      local.createdAt !== entry.createdAt ||
      local.prompt !== entry.prompt ||
      local.attachments.length > 0 ||
      entry.attachments.length > 0
    )
      return entry;
    return local;
  });
}

export function createPromptStashStore(options: PromptStashStoreOptions = {}) {
  const persistence = createPromptStashPersistence(options);
  // Storage events may be delayed behind the next click or an image encoder
  // finishing. Re-read before each mutation as well as on notification.
  const latest = (get: () => PromptStashStoreState) => {
    get().hydrate();
    return get().entries;
  };
  const store = create<PromptStashStoreState>()((set, get) => ({
    entries: [],
    hydrate: () => {
      const raw = persistence.readChange();
      if (raw === undefined) return;
      if (!raw) {
        set({ entries: [] });
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        persistence.removeMalformed(raw);
        set({ entries: [] });
        return;
      }
      const entries = hydratePromptStashState(parsed).entries;
      set({ entries: withPendingImages(entries, get().entries) });
    },
    getEntries: () => get().entries,
    getCount: () => get().entries.length,
    stashEntry: (entry) =>
      persistence.mutate(() => {
        if (!Schema.is(PromptStashEntry)(entry)) {
          return { evicted: null, written: false, durable: false };
        }

        const entries = latest(get);
        const entryPartition = partitionPromptStashEntries([entry, ...entries]);
        const retainedEntries = entryPartition.kept.slice(1);
        const evicted = entryPartition.evicted[0] ?? null;
        const partition = partitionPromptStashAttachments(
          entry.attachments,
          promptStashEntriesAttachmentCharacters(retainedEntries),
        );
        const nextEntry: PromptStashEntryType = {
          ...entry,
          attachments: partition.kept,
          droppedImageNames: [...entry.droppedImageNames, ...partition.droppedNames],
        };
        const nextEntries = [nextEntry, ...retainedEntries];
        const write = persistence.write(nextEntries);
        if (!write.written) {
          return { evicted: null, ...write };
        }
        set({ entries: nextEntries });
        return { evicted, ...write };
      }),
    takeEntry: (id, canTake) =>
      persistence.mutate(() => {
        if (canTake && !canTake()) return { entry: null, durable: true };
        const entries = latest(get);
        const entry = entries.find((candidate) => candidate.id === id) ?? null;
        if (!entry) {
          return { entry: null, durable: true };
        }
        const nextEntries = entries.filter((candidate) => candidate.id !== id);
        const write = persistence.write(nextEntries);
        // Taking is deliberately atomic in visible state even when the durable
        // delete fails; the durability result tells callers it may reappear.
        set({ entries: nextEntries });
        return { entry, durable: write.durable };
      }),
    finalizeEntryImages: (id, result) =>
      persistence.mutate(() => {
        const entries = latest(get);
        const index = entries.findIndex((candidate) => candidate.id === id);
        const current = index < 0 ? undefined : entries[index];
        if (!current) {
          return { attached: false, written: true, durable: true };
        }
        const partition = partitionPromptStashAttachments(
          result.attachments,
          promptStashEntriesAttachmentCharacters(entries, id),
        );
        const nextEntries = [...entries];
        nextEntries[index] = {
          ...current,
          attachments: partition.kept,
          droppedImageNames: [...result.droppedImageNames, ...partition.droppedNames],
          unreadableImageNames: [...result.unreadableImageNames],
          pendingImageCount: 0,
        };
        const write = persistence.write(nextEntries);
        if (!write.written) {
          return { attached: false, ...write };
        }
        set({ entries: nextEntries });
        return { attached: true, ...write };
      }),
  }));

  store.getState().hydrate();
  return store;
}

export const usePromptStashStore = createPromptStashStore({
  hosted: isHostedHubMode(),
});

if (typeof globalThis.window?.addEventListener === "function" && !isHostedHubMode()) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === PROMPT_STASH_STORAGE_KEY || event.key === null) {
      usePromptStashStore.getState().hydrate();
    }
  };
  window.addEventListener("storage", onStorage);
  import.meta.hot?.dispose(() => window.removeEventListener("storage", onStorage));
}
