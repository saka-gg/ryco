import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import { type EnvironmentId, type ScopedThreadRef, WS_METHODS } from "@ryco/contracts";

import { isHostedHubMode } from "./env";

import { stackedThreadToast } from "./components/ui/toastHelpers";
import { toastManager } from "./components/ui/toastManager";
import { readEnvironmentApi } from "./environmentApi";
import { readEnvironmentServerConfig } from "./hooks/useChatsAvailability";
import { errorMessage } from "~/lib/errorMessage";

/**
 * "Regenerate title": the thread menu item and the `thread.regenerateTitle` shortcut both run
 * {@link regenerateThreadTitle}, so they share the pending state, the guards and the feedback.
 */

/** Threads whose regeneration this client is waiting for, by scoped thread key. */
const pendingThreadKeys = new Set<string>();

/** Whether this client is waiting for a new title of the thread. */
export function isThreadTitleRegenerating(target: ScopedThreadRef): boolean {
  return pendingThreadKeys.has(scopedThreadKey(target));
}

/**
 * Whether the thread's node can regenerate titles (`threadTitleRegeneration`). In hosted mode the
 * session's role is checked when the action runs ({@link regenerateThreadTitle}), so the hosted
 * modules stay out of the boot bundle; the node checks every call either way.
 */
export function canRegenerateThreadTitle(environmentId: EnvironmentId): boolean {
  return (
    readEnvironmentServerConfig(environmentId)?.environment.capabilities.threadTitleRegeneration ===
    true
  );
}

/** Hosted builds only: whether this session's role on the node may regenerate titles now. */
async function hostedRoleMayRegenerateTitle(environmentId: EnvironmentId): Promise<boolean> {
  if (!isHostedHubMode()) return true;
  const { readHostedRpcCapability } = await import("./hostedHub/capabilities");
  return readHostedRpcCapability(WS_METHODS.threadsRegenerateTitle, environmentId).allowed;
}

/**
 * Asks the thread's node for a new title from the conversation. One request per thread at a
 * time: while one is pending, another does nothing. Failures show a toast; never rejects.
 */
export async function regenerateThreadTitle(target: ScopedThreadRef): Promise<void> {
  const key = scopedThreadKey(target);
  if (pendingThreadKeys.has(key)) return;
  const regenerate = readEnvironmentApi(target.environmentId)?.threads?.regenerateTitle;
  if (!regenerate || !canRegenerateThreadTitle(target.environmentId)) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Cannot regenerate the title",
        description: "This device does not offer it. Update it, or check that it is connected.",
      }),
    );
    return;
  }
  pendingThreadKeys.add(key);
  try {
    if (!(await hostedRoleMayRegenerateTitle(target.environmentId))) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Cannot regenerate the title",
          description: "Your access to this device does not allow changing threads.",
        }),
      );
      return;
    }
    const result = await regenerate({ threadId: target.threadId });
    if (!result.applied) {
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: "Kept the new name",
          description: "The thread was renamed while its title was generated.",
        }),
      );
    }
  } catch (error) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Failed to regenerate thread title",
        description: errorMessage(error, "An error occurred."),
      }),
    );
  } finally {
    pendingThreadKeys.delete(key);
  }
}
