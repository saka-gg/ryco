import { createTaskCacheStorage } from "@ryco/mobile-core/features/tasks/cacheStorage";

import { mobileKV, removeMobileKeysWithPrefix } from "../../platform/kv";

export const TASK_CACHE_KEY_PREFIX = "ryco.tasks.cache.v1:";
const LEGACY_INDEX = "ryco.tasks.cache.v1.index";

/** The machines' saved task lists (`createTaskCacheStorage`), one plain key each. */
export const taskCacheStorage = createTaskCacheStorage({
  read: (environmentId) => mobileKV.getItem(TASK_CACHE_KEY_PREFIX + environmentId),
  write: (environmentId, copy) => {
    const key = TASK_CACHE_KEY_PREFIX + environmentId;
    return copy === null ? mobileKV.removeItem(key) : mobileKV.setItem(key, copy);
  },
  // Older versions could lose entries from the index during simultaneous
  // saves. Enumerate the actual keys only on opt-out, never on a write.
  removeAll: async () => {
    await removeMobileKeysWithPrefix(TASK_CACHE_KEY_PREFIX);
    await mobileKV.removeItem(LEGACY_INDEX);
  },
});

export const { onTaskCachePurge, purgeTaskCache, readTaskCacheBytes } = taskCacheStorage;
