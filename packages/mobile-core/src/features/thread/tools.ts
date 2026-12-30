import { scopeProjectRef, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  createThreadSelectorByRef,
  selectProjectByRef,
  selectSidebarWorktreesAcrossEnvironments,
  useStore,
} from "@ryco/client-runtime/state/threads";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";

import type { ThreadParams } from "./contract.ts";
import { findThreadWorktree, threadToolVisibility } from "./model/threadHeaderModel.ts";

const NONE: ReturnType<typeof threadToolVisibility> = {
  filesVisible: false,
  reviewVisible: false,
  terminalVisible: false,
};

/** What a chat's header offers of its files, terminal and changes, for others than its screen. */
export function threadTools(params: ThreadParams) {
  const environmentId = EnvironmentId.make(params.environmentId);
  const selectThread = createThreadSelectorByRef(
    scopeThreadRef(environmentId, ThreadId.make(params.threadId)),
  );
  return {
    read: () => {
      const state = useStore.getState();
      const thread = selectThread(state);
      if (!thread) return NONE;
      return threadToolVisibility({
        thread,
        project:
          selectProjectByRef(state, scopeProjectRef(environmentId, thread.projectId)) ?? null,
        worktree: findThreadWorktree(thread, selectSidebarWorktreesAcrossEnvironments(state)),
      });
    },
    subscribe: (listener: () => void) => useStore.subscribe(listener),
  };
}
