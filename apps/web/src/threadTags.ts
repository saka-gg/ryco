import type { EnvironmentId, ScopedThreadRef } from "@ryco/contracts";

import { toastManager } from "./components/ui/toast";
import { readEnvironmentApi } from "./environmentApi";
import { readEnvironmentServerConfig } from "./hooks/useChatsAvailability";
import { errorMessage } from "./lib/errorMessage";
import { newCommandId } from "./lib/utils";

/** Whether the thread's node takes `thread.tag.set` (older nodes do not). */
export function environmentSupportsThreadTags(environmentId: EnvironmentId): boolean {
  return readEnvironmentServerConfig(environmentId)?.environment.capabilities.threadTags === true;
}

/**
 * Adds (`tagged`) or removes a tag on a thread. `tag` is already normalized
 * (`parseThreadTagInput`). Resolves whether the node took it; failures are shown here.
 */
export async function setThreadTagged(
  target: ScopedThreadRef,
  tag: string,
  tagged: boolean,
): Promise<boolean> {
  const title = tagged ? "Could not add tag" : "Could not remove tag";
  const api = readEnvironmentApi(target.environmentId);
  if (!api) {
    toastManager.add({ type: "error", title, description: "The owning machine is not connected." });
    return false;
  }
  try {
    await api.orchestration.dispatchCommand({
      type: "thread.tag.set",
      commandId: newCommandId(),
      threadId: target.threadId,
      tag,
      tagged,
    });
    return true;
  } catch (error) {
    toastManager.add({
      type: "error",
      title,
      description: errorMessage(error, "The request failed."),
    });
    return false;
  }
}

/**
 * Opens the tag editor of a thread ("Tags…" in a thread menu). The dialog loads on first use,
 * so the menus offering it add nothing to boot.
 */
export function openThreadTagEditor(target: ScopedThreadRef): void {
  void import("./components/ThreadTagsDialog")
    .then((dialog) => dialog.openThreadTagsDialog(target))
    .catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: "Could not open tags",
        description: errorMessage(error, "The request failed."),
      });
    });
}
