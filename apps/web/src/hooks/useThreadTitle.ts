import {
  threadTitleReaderWhileSharing,
  threadTitleWhileSharing,
} from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import { useMemo } from "react";

import { useSharingPrivacy } from "../sharingMode";
import { selectSidebarThreadSummaryByRef, useStore } from "../store";

/** The live title of a thread, as sharing mode lets it show; null while unknown here. */
export function useThreadTitle(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
): string | null {
  const ref = useMemo(
    () => (threadId === null ? null : { environmentId, threadId }),
    [environmentId, threadId],
  );
  const privacy = useSharingPrivacy();
  return useStore((state) => {
    const thread = selectSidebarThreadSummaryByRef(state, ref);
    return thread ? threadTitleWhileSharing(thread, privacy) : null;
  });
}

/** The same for any of a machine's threads, by id. */
export function useThreadTitleReader(
  environmentId: EnvironmentId,
): (threadId: ThreadId) => string | undefined {
  const threads = useStore((state) => state.environmentStateById[environmentId]?.threadShellById);
  const privacy = useSharingPrivacy();
  return useMemo(() => threadTitleReaderWhileSharing(threads, privacy), [privacy, threads]);
}
