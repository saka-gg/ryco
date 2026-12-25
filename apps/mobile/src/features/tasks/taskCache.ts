import { createTaskCache } from "@ryco/mobile-core/features/tasks/cache";

import {
  isPreferencesHydrated,
  isThreadContentCacheEnabled,
  whenPreferencesHydrated,
} from "../../state/preferencesStore";
import { taskCacheStorage } from "./taskCacheKeys";

/** Each machine's last read task list, kept on this device (`createTaskCache`). */
export const taskCache = createTaskCache({
  storage: taskCacheStorage,
  preferences: { isPreferencesHydrated, isThreadContentCacheEnabled, whenPreferencesHydrated },
});
