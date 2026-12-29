import type { ScopedThreadRef } from "@ryco/contracts";
import type { TemporaryThreadRule } from "@ryco/contracts/temporary-thread";

import { toastManager } from "./components/ui/toastManager";
import { DraftId, useComposerDraftStore } from "./composerDraftStore";
import { readEnvironmentApi } from "./environmentApi";
import { getClientSettings } from "./hooks/useSettings";
import { readEnvironmentServerConfig } from "./hooks/useChatsAvailability";
import { type ChatThreadActionContext, startNewThreadFromContext } from "./lib/chatThreadActions";
import { readAppRouter } from "./lib/routeChunkPreload";
import { newCommandId } from "./lib/utils";

/** Changes what deletes a temporary chat, or keeps it (`null`). Rejects when its node did not. */
export async function setTemporaryRule(
  target: ScopedThreadRef,
  rule: TemporaryThreadRule | null,
): Promise<void> {
  const api = readEnvironmentApi(target.environmentId);
  if (!api) throw new Error("This chat's device is not connected.");
  await api.orchestration.dispatchCommand({
    type: "thread.temporary.set",
    commandId: newCommandId(),
    threadId: target.threadId,
    rule,
  });
}

/** "Keep this chat": an ordinary one from now on. A failure is shown here. */
export function keepTemporaryChat(target: ScopedThreadRef): Promise<void> {
  return setTemporaryRule(target, null).catch(() => {
    toastManager.add({
      type: "error",
      title: "The chat could not be kept",
      description: "Its device did not answer. It is still temporary.",
    });
  });
}

/**
 * A new thread that deletes itself, by this app's rule for new temporary chats. A device that
 * cannot delete chats by itself gets an ordinary one, and this says so.
 */
export async function startNewTemporaryChat(context: ChatThreadActionContext): Promise<void> {
  if (await startNewThreadFromContext(context)) markOpenDraftTemporary();
}

function markOpenDraftTemporary(): void {
  const pathname = readAppRouter()?.latestLocation.pathname ?? "";
  const id = /^\/draft\/([^/]+)$/.exec(pathname)?.[1];
  if (id === undefined) return;
  const draftId = DraftId.make(decodeURIComponent(id));
  const drafts = useComposerDraftStore.getState();
  const draft = drafts.getDraftSession(draftId);
  if (draft === null || draft === undefined) return;
  const config = readEnvironmentServerConfig(draft.environmentId);
  if (config?.environment.capabilities.temporaryThreads !== true) {
    toastManager.add({
      type: "warning",
      title: "This is an ordinary chat",
      description: "This device cannot delete chats by itself yet. Update Ryco on it.",
    });
    return;
  }
  if (draft.temporary === undefined) {
    drafts.setDraftThreadContext(draftId, { temporary: getClientSettings().temporaryChatRule });
  }
}
