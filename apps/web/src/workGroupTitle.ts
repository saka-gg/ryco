import type { EnvironmentId, ScopedThreadRef } from "@ryco/contracts";

import { toastManager } from "./components/ui/toast";
import { readEnvironmentApi } from "./environmentApi";
import { readEnvironmentServerConfig } from "./hooks/useChatsAvailability";
import { errorMessage } from "./lib/errorMessage";
import { newCommandId } from "./lib/utils";

const FAILED_TITLE = "Could not rename group";

/** Whether the thread's node keeps work groups (older nodes do not). */
export function environmentSupportsWorkGroups(environmentId: EnvironmentId): boolean {
  return (
    readEnvironmentServerConfig(environmentId)?.environment.capabilities.threadWorkGroups === true
  );
}

export interface WorkGroupRenameTarget {
  /** The thread that takes a new title. */
  readonly target: ScopedThreadRef;
  /** The group's threads that keep a title of the user's; all are cleared to drop it. */
  readonly titled: ReadonlyArray<ScopedThreadRef>;
  readonly currentTitle: string;
}

/**
 * Sets the group title a thread keeps; null returns to the generated one. Resolves whether the
 * node took it; failures are shown here.
 */
export async function renameWorkGroup(
  target: ScopedThreadRef,
  title: string | null,
): Promise<boolean> {
  const api = readEnvironmentApi(target.environmentId);
  if (!api) {
    toastManager.add({
      type: "error",
      title: FAILED_TITLE,
      description: "The owning machine is not connected.",
    });
    return false;
  }
  try {
    await api.orchestration.dispatchCommand({
      type: "thread.work-group.rename",
      commandId: newCommandId(),
      threadId: target.threadId,
      title,
    });
    return true;
  } catch (error) {
    toastManager.add({
      type: "error",
      title: FAILED_TITLE,
      description: errorMessage(error, "The request failed."),
    });
    return false;
  }
}

/** Opens "Rename group…". The dialog loads on first use, so the menu adds nothing to boot. */
export function openWorkGroupRename(group: WorkGroupRenameTarget): void {
  void import("./components/WorkGroupRenameDialog")
    .then((dialog) => dialog.openWorkGroupRenameDialog(group))
    .catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: FAILED_TITLE,
        description: errorMessage(error, "The request failed."),
      });
    });
}
