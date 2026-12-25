import type { EnvironmentId } from "@ryco/contracts";
import { utf8ByteLength } from "@ryco/shared/byteSize";

/** Where the device keeps one copy per machine. */
export interface TaskCopies {
  readonly read: (environmentId: EnvironmentId) => Promise<string | null>;
  /** Null removes it. */
  readonly write: (environmentId: EnvironmentId, copy: string | null) => Promise<void>;
  readonly removeAll: () => Promise<void>;
}

type PurgeListener = (environmentId: EnvironmentId | null) => void;

/**
 * The snapshot cache clears a machine's tasks even before Tasks first opens.
 * Keep the storage and its purge hook separate from the task runtime.
 */
export function createTaskCacheStorage(copies: TaskCopies) {
  const purgeListeners = new Set<PurgeListener>();

  // A purge must finish after any pending write. Opt-out spans every machine,
  // so all task writes and removals share a queue. Reads can run in parallel.
  let pending = Promise.resolve();
  function enqueue(action: () => Promise<void>): Promise<void> {
    const operation = pending.then(action);
    pending = operation.catch(() => undefined);
    return operation;
  }

  async function readTaskCache(environmentId: EnvironmentId): Promise<string | null> {
    await pending;
    return copies.read(environmentId);
  }

  const writeTaskCache = (environmentId: EnvironmentId, copy: string | null): Promise<void> =>
    enqueue(() => copies.write(environmentId, copy));

  return {
    /** Called synchronously when one machine's copy, or all copies (null), must go. */
    onTaskCachePurge: (listener: PurgeListener): (() => void) => {
      purgeListeners.add(listener);
      return () => purgeListeners.delete(listener);
    },
    readTaskCache,
    writeTaskCache,
    purgeTaskCache: (environmentId: EnvironmentId | null): Promise<void> => {
      // Register the removal first so reads started by listeners wait for it.
      const removal =
        environmentId === null ? enqueue(copies.removeAll) : writeTaskCache(environmentId, null);
      for (const listener of purgeListeners) listener(environmentId);
      return removal;
    },
    /** The UTF-8 bytes one machine's copy takes on the device (Settings' cache usage). */
    readTaskCacheBytes: async (environmentId: EnvironmentId): Promise<number> => {
      try {
        const encoded = await readTaskCache(environmentId);
        return encoded === null ? 0 : utf8ByteLength(encoded);
      } catch {
        return 0;
      }
    },
  };
}

export type TaskCacheStorage = ReturnType<typeof createTaskCacheStorage>;
