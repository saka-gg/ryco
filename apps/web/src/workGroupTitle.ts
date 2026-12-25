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

/**
 * Titles the work group that starts from `target`; null returns to the generated title. Resolves
 * whether the node took it; failures are shown here.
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
export function openWorkGroupRename(target: ScopedThreadRef, currentTitle: string): void {
  void import("./components/WorkGroupRenameDialog")
    .then((dialog) => dialog.openWorkGroupRenameDialog(target, currentTitle))
    .catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: FAILED_TITLE,
        description: errorMessage(error, "The request failed."),
      });
    });
}
