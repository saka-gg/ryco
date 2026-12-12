import type { EnvironmentId } from "@ryco/contracts";
import { utf8ByteLength } from "@ryco/shared/byteSize";

import { mobileKV, removeMobileKeysWithPrefix } from "../../platform/kv";

/**
 * The snapshot cache clears a machine's tasks even before Tasks first opens.
 * Keep the storage and its purge hook separate from the task runtime.
 */
export const TASK_CACHE_KEY_PREFIX = "ryco.tasks.cache.v1:";
const LEGACY_INDEX = "ryco.tasks.cache.v1.index";

type PurgeListener = (environmentId: EnvironmentId | null) => void;
const purgeListeners = new Set<PurgeListener>();

/** Called synchronously when one machine's copy, or all copies (null), must go. */
export function onTaskCachePurge(listener: PurgeListener): () => void {
  purgeListeners.add(listener);
  return () => purgeListeners.delete(listener);
}

// A purge must finish after any pending write. Opt-out spans every machine,
// so all task writes and removals share a queue. Reads can run in parallel.
let pending = Promise.resolve();
function enqueue(action: () => Promise<void>): Promise<void> {
  const operation = pending.then(action);
  pending = operation.catch(() => undefined);
  return operation;
}

export async function readTaskCache(environmentId: EnvironmentId): Promise<string | null> {
  await pending;
  return mobileKV.getItem(TASK_CACHE_KEY_PREFIX + environmentId);
}

export function writeTaskCache(environmentId: EnvironmentId, copy: string | null): Promise<void> {
  const key = TASK_CACHE_KEY_PREFIX + environmentId;
  return enqueue(() => (copy === null ? mobileKV.removeItem(key) : mobileKV.setItem(key, copy)));
}

export function purgeTaskCache(environmentId: EnvironmentId | null): Promise<void> {
  // Register the removal first so reads started by listeners wait for it.
  const removal =
    environmentId === null
      ? enqueue(async () => {
          // Older versions could lose entries from the index during simultaneous
          // saves. Enumerate the actual keys only on opt-out, never on a write.
          await removeMobileKeysWithPrefix(TASK_CACHE_KEY_PREFIX);
          await mobileKV.removeItem(LEGACY_INDEX);
        })
      : writeTaskCache(environmentId, null);
  for (const listener of purgeListeners) listener(environmentId);
  return removal;
}

/** The UTF-8 bytes one machine's copy takes on the device (Settings' cache usage). */
export async function readTaskCacheBytes(environmentId: EnvironmentId): Promise<number> {
  try {
    const encoded = await readTaskCache(environmentId);
    return encoded === null ? 0 : utf8ByteLength(encoded);
  } catch {
    return 0;
  }
}
