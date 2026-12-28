import { scopeProjectRef } from "@ryco/client-runtime/scoped";
import type { EnvironmentId, ProjectId, ScopedProjectRef } from "@ryco/contracts";
import type { DraftThreadEnvMode } from "../composerDraftStore";
import type { NewThreadOptions } from "../hooks/useHandleNewThread";

interface ThreadContextLike {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  branch: string | null;
  worktreePath: string | null;
}

interface DraftThreadContextLike extends ThreadContextLike {
  envMode: DraftThreadEnvMode;
}

export interface ChatThreadActionContext {
  readonly activeDraftThread: DraftThreadContextLike | null;
  readonly activeThread: ThreadContextLike | undefined;
  readonly defaultProjectRef: ScopedProjectRef | null;
  readonly defaultThreadEnvMode: DraftThreadEnvMode;
  readonly handleNewThread: (
    projectRef: ScopedProjectRef,
    options?: NewThreadOptions,
  ) => Promise<void>;
  /**
   * The active thread or draft is a "No project" chat. A chat holds one thread,
   * so "new thread" from it starts another chat rather than a second thread in
   * the same chat folder.
   */
  readonly activeContextIsChat?: boolean;
  /**
   * The active thread or draft is on a node that is offline. Nothing can start
   * there, so "new thread" goes to the default project instead of failing on
   * the active one every time.
   */
  readonly activeContextOffline?: boolean;
  /** Where a new "No project" chat starts; null/absent when chats are unavailable. */
  readonly chatTarget?: { readonly environmentId: EnvironmentId } | null;
  readonly handleNewChat?: (
    environmentId: EnvironmentId,
    options?: { localFallback?: boolean },
  ) => Promise<void>;
}

/** Whether the active thread or draft is where a new thread starts, with its branch and worktree. */
function startsFromActiveContext(context: ChatThreadActionContext): boolean {
  // A chat's project is never a "new thread" target, nor is a node that is
  // offline; both fall back to the default.
  return !context.activeContextIsChat && !context.activeContextOffline;
}

export function resolveThreadActionProjectRef(
  context: ChatThreadActionContext,
): ScopedProjectRef | null {
  if (startsFromActiveContext(context)) {
    if (context.activeThread) {
      return scopeProjectRef(context.activeThread.environmentId, context.activeThread.projectId);
    }
    if (context.activeDraftThread) {
      return scopeProjectRef(
        context.activeDraftThread.environmentId,
        context.activeDraftThread.projectId,
      );
    }
  }
  return context.defaultProjectRef;
}

function buildContextualThreadOptions(context: ChatThreadActionContext): NewThreadOptions {
  return {
    branch: context.activeThread?.branch ?? context.activeDraftThread?.branch ?? null,
    worktreePath:
      context.activeThread?.worktreePath ?? context.activeDraftThread?.worktreePath ?? null,
    envMode:
      context.activeDraftThread?.envMode ??
      (context.activeThread?.worktreePath ? "worktree" : "local"),
  };
}

export async function startNewThreadInProjectFromContext(
  context: ChatThreadActionContext,
  projectRef: ScopedProjectRef,
  localFallback: NewThreadOptions["localFallback"] = "same-project",
): Promise<void> {
  const options =
    startsFromActiveContext(context) && (context.activeThread || context.activeDraftThread)
      ? buildContextualThreadOptions(context)
      : {};
  await context.handleNewThread(projectRef, { ...options, localFallback });
}

/** Opens a "No project" chat draft; false when chats are unavailable. */
export async function startNewChatFromContext(context: ChatThreadActionContext): Promise<boolean> {
  if (!context.chatTarget || !context.handleNewChat) {
    return false;
  }
  await context.handleNewChat(context.chatTarget.environmentId, { localFallback: true });
  return true;
}

export async function startNewThreadFromContext(
  context: ChatThreadActionContext,
): Promise<boolean> {
  if (context.activeContextIsChat && (await startNewChatFromContext(context))) {
    return true;
  }
  const projectRef = resolveThreadActionProjectRef(context);
  if (!projectRef) {
    // Without any project the only place to start is a chat.
    return startNewChatFromContext(context);
  }

  await startNewThreadInProjectFromContext(context, projectRef, "default");
  return true;
}

/** A new thread that deletes itself, by this app's rule for new temporary chats. */
export async function startNewTemporaryChatFromContext(
  context: ChatThreadActionContext,
): Promise<boolean> {
  const opened = await startNewThreadFromContext(context);
  if (opened) (await import("../temporaryChats")).markOpenDraftTemporary();
  return opened;
}

export async function startNewLocalThreadFromContext(
  context: ChatThreadActionContext,
): Promise<boolean> {
  if (context.activeContextIsChat && (await startNewChatFromContext(context))) {
    return true;
  }
  const projectRef = resolveThreadActionProjectRef(context);
  if (!projectRef) {
    return startNewChatFromContext(context);
  }

  await context.handleNewThread(projectRef, { localFallback: "default" });
  return true;
}
