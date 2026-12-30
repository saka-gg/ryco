import { useSyncExternalStore } from "react";

import {
  isSavedThreadBodyPending,
  subscribeSavedThreadBodies,
} from "@ryco/mobile-core/persistence/savedThreadBodies";
import type { EnvironmentId, ThreadId } from "@ryco/contracts";

/**
 * Whether the thread has a saved body, or its read is running: while its
 * screen has no messages yet, they may be on their way, so it shows no empty
 * state in the meantime.
 */
export function useHasSavedThreadBody(environmentId: EnvironmentId, threadId: ThreadId): boolean {
  return useSyncExternalStore(
    subscribeSavedThreadBodies,
    () => isSavedThreadBodyPending(environmentId, threadId),
    () => isSavedThreadBodyPending(environmentId, threadId),
  );
}
