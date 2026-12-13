import {
  type ComposerSourceControlContext,
  type EnvironmentId,
  ProjectId,
  type ModelSelection,
  type ScopedThreadRef,
  type ThreadId,
} from "@ryco/contracts";
import {
  isChatImageAttachment,
  type ChatMessage,
  DEFAULT_AGENT_TOKEN_MODE,
  type Thread,
} from "../types";
import {
  type ComposerImageAttachment,
  type DraftThreadState,
  isPendingChatDraft,
} from "../composerDraftStore";
import { NEW_CHAT_DRAFT_TITLE } from "./sidebar/sidebarChats.logic";
import { quoteCitationsToInlineText } from "@ryco/shared/quoteCitations";
import { threadHasConversation } from "@ryco/shared/threadFork";
import { DateTime, Schema } from "effect";
import { selectThreadByRef, useStore } from "../store";
import {
  filterTerminalContextsWithText,
  stripInlineTerminalContextPlaceholders,
  type TerminalContextDraft,
} from "../lib/terminalContext";
import type { DraftThreadEnvMode } from "../composerDraftStore";
export {
  deriveProviderSelectionPolicy,
  normalizeInteractionModeForProviderTarget,
  selectionAllowedAtSendBoundary,
  type ProviderSelectionPolicy,
  type ProviderSelectionPolicyReason,
} from "@ryco/client-runtime/state/composer";

export const LAST_INVOKED_SCRIPT_BY_PROJECT_KEY = "ryco:last-invoked-script-by-project";
/**
 * Threads whose terminal drawer stays mounted while another thread shows. Each
 * xterm keeps its 5,000-line scrollback in typed arrays outside the JS heap
 * (about 7 MB per full terminal at a typical drawer width, up to four per
 * thread), so only the few most recently left stay; the others rebuild from the
 * server's history when shown again.
 */
export const MAX_HIDDEN_MOUNTED_TERMINAL_THREADS = 3;

export const LastInvokedScriptByProjectSchema = Schema.Record(ProjectId, Schema.String);

/** Why the chat's saved machine cannot take messages now. */
export interface EnvironmentUnavailableState {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connectionState: "connecting" | "disconnected" | "error" | "switched-off";
}

/**
 * The chat's saved machine, when it cannot take messages now; null when it
 * can (or the chat is on no saved machine). A machine switched off says so:
 * it refuses every connect until it is switched on, so Reconnect is no answer.
 */
export function resolveSavedEnvironmentUnavailableState(input: {
  readonly environmentId: EnvironmentId | null;
  readonly label: string | null;
  readonly switchedOff: boolean;
  readonly connectionState: "connecting" | "connected" | "disconnected" | "error";
}): EnvironmentUnavailableState | null {
  if (!input.environmentId || !input.label) return null;
  if (input.switchedOff) {
    return {
      environmentId: input.environmentId,
      label: input.label,
      connectionState: "switched-off",
    };
  }
  if (input.connectionState === "connected") return null;
  return {
    environmentId: input.environmentId,
    label: input.label,
    connectionState: input.connectionState,
  };
}

export function resolveHeaderLiveAgentCount(input: {
  readonly liveCount: number;
  readonly workspacePanelOpen: boolean;
  readonly workspaceTab: string | null | undefined;
}): number {
  return input.workspacePanelOpen && input.workspaceTab === "agents" ? 0 : input.liveCount;
}

export function buildLocalDraftThread(
  threadId: ThreadId,
  draftThread: DraftThreadState,
  fallbackModelSelection: ModelSelection,
  error: string | null,
): Thread {
  return {
    id: threadId,
    environmentId: draftThread.environmentId,
    codexThreadId: null,
    projectId: draftThread.projectId,
    // An unsent chat reads as it does in the sidebar's Chats section.
    title: isPendingChatDraft(draftThread) ? NEW_CHAT_DRAFT_TITLE : "New thread",
    modelSelection: fallbackModelSelection,
    runtimeMode: draftThread.runtimeMode,
    interactionMode: draftThread.interactionMode,
    tokenMode: draftThread.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
    session: null,
    messages: [],
    error,
    createdAt: draftThread.createdAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    latestTurn: null,
    branch: draftThread.branch,
    worktreePath: draftThread.worktreePath,
    turnDiffSummaries: [],
    activities: [],
    proposedPlans: [],
  };
}

export function shouldWriteThreadErrorToCurrentServerThread(input: {
  serverThread:
    | {
        environmentId: EnvironmentId;
        id: ThreadId;
      }
    | null
    | undefined;
  routeThreadRef: ScopedThreadRef;
  targetThreadId: ThreadId;
}): boolean {
  return Boolean(
    input.serverThread &&
    input.targetThreadId === input.routeThreadRef.threadId &&
    input.serverThread.environmentId === input.routeThreadRef.environmentId &&
    input.serverThread.id === input.targetThreadId,
  );
}

export function reconcileMountedTerminalThreadIds(input: {
  currentThreadIds: ReadonlyArray<string>;
  openThreadIds: ReadonlyArray<string>;
  activeThreadId: string | null;
  activeThreadTerminalOpen: boolean;
  maxHiddenThreadCount?: number;
}): string[] {
  const openThreadIdSet = new Set(input.openThreadIds);
  const hiddenThreadIds = input.currentThreadIds.filter(
    (threadId) => threadId !== input.activeThreadId && openThreadIdSet.has(threadId),
  );
  const maxHiddenThreadCount = Math.max(
    0,
    input.maxHiddenThreadCount ?? MAX_HIDDEN_MOUNTED_TERMINAL_THREADS,
  );
  const nextThreadIds =
    hiddenThreadIds.length > maxHiddenThreadCount
      ? hiddenThreadIds.slice(-maxHiddenThreadCount)
      : hiddenThreadIds;

  if (
    input.activeThreadId &&
    input.activeThreadTerminalOpen &&
    !nextThreadIds.includes(input.activeThreadId)
  ) {
    nextThreadIds.push(input.activeThreadId);
  }

  return nextThreadIds;
}

/**
 * The mounted terminal threads an idle trim keeps: only the active thread's.
 * Returns `currentThreadIds` itself when nothing is hidden.
 */
export function trimHiddenMountedTerminalThreadIds<ThreadKey extends string>(
  currentThreadIds: ThreadKey[],
  activeThreadId: string | null,
): ThreadKey[] {
  const kept = currentThreadIds.filter((threadId) => threadId === activeThreadId);
  return kept.length === currentThreadIds.length ? currentThreadIds : kept;
}

export function revokeBlobPreviewUrl(previewUrl: string | undefined): void {
  if (!previewUrl || typeof URL === "undefined" || !previewUrl.startsWith("blob:")) {
    return;
  }
  URL.revokeObjectURL(previewUrl);
}

export function revokeUserMessagePreviewUrls(message: ChatMessage): void {
  if (message.role !== "user" || !message.attachments) {
    return;
  }
  for (const attachment of message.attachments) {
    if (!isChatImageAttachment(attachment)) {
      continue;
    }
    revokeBlobPreviewUrl(attachment.previewUrl);
  }
}

export function collectUserMessageBlobPreviewUrls(message: ChatMessage): string[] {
  if (message.role !== "user" || !message.attachments) {
    return [];
  }
  const previewUrls: string[] = [];
  for (const attachment of message.attachments) {
    if (!isChatImageAttachment(attachment)) continue;
    if (!attachment.previewUrl || !attachment.previewUrl.startsWith("blob:")) continue;
    previewUrls.push(attachment.previewUrl);
  }
  return previewUrls;
}

export interface PullRequestDialogState {
  initialReference: string | null;
  key: number;
}

export function resolveSendEnvMode(input: {
  requestedEnvMode: DraftThreadEnvMode;
  isGitRepo: boolean;
}): DraftThreadEnvMode {
  return input.isGitRepo ? input.requestedEnvMode : "local";
}

export function resolveChatSendWorktreePlan(input: {
  isServerThread: boolean;
  isFirstMessage: boolean;
  threadWorktreePath: string | null;
  activeThreadBranch: string | null;
  currentGitRefName: string | null;
  sendEnvMode: DraftThreadEnvMode;
}): {
  shouldMaterializeLegacyBranchWorktree: boolean;
  baseBranchForWorktree: string | null;
  shouldCreateWorktree: boolean;
} {
  const shouldMaterializeLegacyBranchWorktree =
    input.isServerThread &&
    !input.isFirstMessage &&
    input.threadWorktreePath === null &&
    input.activeThreadBranch !== null &&
    input.currentGitRefName !== null &&
    input.currentGitRefName !== input.activeThreadBranch;

  const baseBranchForWorktree =
    input.isFirstMessage && input.sendEnvMode === "worktree" && !input.threadWorktreePath
      ? input.activeThreadBranch
      : shouldMaterializeLegacyBranchWorktree
        ? input.activeThreadBranch
        : null;

  const shouldCreateWorktree =
    (input.isFirstMessage && input.sendEnvMode === "worktree" && !input.threadWorktreePath) ||
    shouldMaterializeLegacyBranchWorktree;

  return {
    shouldMaterializeLegacyBranchWorktree,
    baseBranchForWorktree,
    shouldCreateWorktree,
  };
}

export function buildChatSendTitleSeed(input: {
  trimmedPrompt: string;
  firstImageName: string | null;
  firstTerminalContextLabel: string | null;
  firstFileReferenceTitle?: string | null;
}): string {
  // A quote chip names the thread by its quoted preview, not by its token.
  const normalizedPrompt = quoteCitationsToInlineText(input.trimmedPrompt).trim();
  if (normalizedPrompt.length > 0) {
    return normalizedPrompt;
  }
  if (input.firstImageName) {
    return `Attachment: ${input.firstImageName}`;
  }
  if (input.firstTerminalContextLabel) {
    return input.firstTerminalContextLabel;
  }
  if (input.firstFileReferenceTitle) {
    return input.firstFileReferenceTitle;
  }
  return "New thread";
}

export function cloneComposerImageForRetry(
  image: ComposerImageAttachment,
): ComposerImageAttachment {
  if (typeof URL === "undefined" || !image.previewUrl.startsWith("blob:") || !image.file) {
    return image;
  }
  try {
    return {
      ...image,
      previewUrl: URL.createObjectURL(image.file),
    };
  } catch {
    return image;
  }
}

export function deriveComposerSendState(options: {
  prompt: string;
  imageCount: number;
  terminalContexts: ReadonlyArray<TerminalContextDraft>;
  fileReferences?: ReadonlyArray<unknown>;
  sourceControlContexts?: ReadonlyArray<unknown>;
}): {
  trimmedPrompt: string;
  sendableTerminalContexts: TerminalContextDraft[];
  expiredTerminalContextCount: number;
  hasSendableContent: boolean;
} {
  const trimmedPrompt = stripInlineTerminalContextPlaceholders(options.prompt).trim();
  const sendableTerminalContexts = filterTerminalContextsWithText(options.terminalContexts);
  const expiredTerminalContextCount =
    options.terminalContexts.length - sendableTerminalContexts.length;
  const sourceControlContextCount = options.sourceControlContexts?.length ?? 0;
  const fileReferenceCount = options.fileReferences?.length ?? 0;
  return {
    trimmedPrompt,
    sendableTerminalContexts,
    expiredTerminalContextCount,
    hasSendableContent:
      trimmedPrompt.length > 0 ||
      options.imageCount > 0 ||
      sendableTerminalContexts.length > 0 ||
      fileReferenceCount > 0 ||
      sourceControlContextCount > 0,
  };
}

export function buildExpiredTerminalContextToastCopy(
  expiredTerminalContextCount: number,
  variant: "omitted" | "empty",
): { title: string; description: string } {
  const count = Math.max(1, Math.floor(expiredTerminalContextCount));
  const noun = count === 1 ? "Expired terminal context" : "Expired terminal contexts";
  if (variant === "empty") {
    return {
      title: `${noun} won't be sent`,
      description: "Remove it or re-add it to include terminal output.",
    };
  }
  return {
    title: `${noun} omitted from message`,
    description: "Re-add it if you want that terminal output included.",
  };
}

/**
 * For each context whose `staleAfter` timestamp has passed, calls `fetcher`
 * to re-fetch detail and returns a new context with bumped timestamps.
 * On any failure the original context is kept (best-effort semantics).
 */
export async function refreshStaleSourceControlContexts(
  contexts: ReadonlyArray<ComposerSourceControlContext>,
  options: {
    fetcher: (context: ComposerSourceControlContext) => Promise<ComposerSourceControlContext>;
  },
): Promise<ComposerSourceControlContext[]> {
  const now = DateTime.fromDateUnsafe(new Date());
  return Promise.all(
    contexts.map(async (ctx) => {
      const isStale = DateTime.isLessThanOrEqualTo(ctx.staleAfter, now);
      if (!isStale) return ctx;
      try {
        return await options.fetcher(ctx);
      } catch {
        // best-effort: keep original on failure
        return ctx;
      }
    }),
  );
}

export function threadHasStarted(thread: Thread | null | undefined): boolean {
  return Boolean(
    thread && (thread.latestTurn !== null || thread.messages.length > 0 || thread.session !== null),
  );
}

// The draft -> server route swap remounts ChatView, which drops component-local
// optimistic send state. Wait for runtime state that can independently render
// "Working for ..." instead of swapping as soon as the user message is persisted.
export function threadIsPromotedAndPersisted(thread: Thread | null | undefined): boolean {
  return Boolean(thread && (thread.latestTurn !== null || thread.messages.length > 0));
}

export async function waitForStartedServerThread(
  threadRef: ScopedThreadRef,
  timeoutMs = 1_000,
): Promise<boolean> {
  const getThread = () => selectThreadByRef(useStore.getState(), threadRef);
  const thread = getThread();

  if (threadHasStarted(thread)) {
    return true;
  }

  return await new Promise<boolean>((resolve) => {
    let settled = false;
    let timeoutId: ReturnType<typeof globalThis.setTimeout> | null = null;
    const finish = (result: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timeoutId !== null) {
        globalThis.clearTimeout(timeoutId);
      }
      unsubscribe();
      resolve(result);
    };

    const unsubscribe = useStore.subscribe((state) => {
      if (!threadHasStarted(selectThreadByRef(state, threadRef))) {
        return;
      }
      finish(true);
    });

    if (threadHasStarted(getThread())) {
      finish(true);
      return;
    }

    timeoutId = globalThis.setTimeout(() => {
      finish(false);
    }, timeoutMs);
  });
}

export {
  createLocalDispatchSnapshot,
  hasServerAcknowledgedLocalDispatch,
  type LocalDispatchSnapshot,
} from "@ryco/client-runtime/state/session";

/**
 * Whether to replace the timeline with the new-thread surface (hero + "Work in
 * …" sentence).
 *
 * Three conditions, each learned the hard way:
 * - No messages *and* no optimistic sends, so the surface disappears the moment
 *   a turn starts rather than after the server acknowledges it.
 * - No other timeline entries either. A thread can carry work-log rows, a
 *   proposed plan, or setup-script activity from worktree creation while
 *   `messages` is still empty; showing the hero then would hide real progress
 *   and real failures.
 * - Not the phone tier. `apps/web`'s phone presentation is frozen and
 *   `apps/mobile` owns that experience (AGENTS.md), so this surface is
 *   desktop-only.
 */
export function shouldShowNewThreadSurface(input: {
  readonly hasThread: boolean;
  readonly messageCount: number;
  readonly optimisticMessageCount: number;
  readonly timelineEntryCount: number;
  readonly presentationTier: string;
  /** {@link isServerThreadHistoryPending}: an existing thread is not a new one. */
  readonly historyPending: boolean;
}): boolean {
  return (
    input.hasThread &&
    !input.historyPending &&
    input.messageCount === 0 &&
    input.optimisticMessageCount === 0 &&
    input.timelineEntryCount === 0 &&
    input.presentationTier !== "phone"
  );
}

/**
 * Whether an existing server thread's history is still on its way. The shell
 * lists a thread (with its latest turn and last user message time) before its
 * message window arrives, so a thread that has started but shows no messages
 * yet is loading, not new. A fresh fork has neither (its inherited prompts are
 * not its own recency and it ran no turn yet) but holds a conversation through
 * its lineage. Messages already at hand (a read cache) render.
 */
export function isServerThreadHistoryPending(input: {
  readonly isServerThread: boolean;
  readonly detailLoaded: boolean;
  readonly messageCount: number;
  readonly hasLatestTurn: boolean;
  readonly latestUserMessageAt: string | null;
  readonly lineage: { readonly relationship: string } | null;
}): boolean {
  return (
    input.isServerThread &&
    !input.detailLoaded &&
    input.messageCount === 0 &&
    (input.hasLatestTurn ||
      threadHasConversation({
        latestUserMessageAt: input.latestUserMessageAt,
        lineage: input.lineage,
      }))
  );
}

/**
 * What the focused thread's read marker does with its latest completed turn:
 * mark it read (`visit`), nothing when it is read already (`read`), or keep it
 * unread (`hold`) after the user marked a turn unread that this focus of the
 * thread already showed as read. A new turn, or the thread focused again, is
 * read as before.
 */
export function resolveThreadVisit(input: {
  readonly completedAt: string;
  readonly lastVisitedAt: string | undefined;
  /** The completed turn this focus of the thread showed as read, if any. */
  readonly seenCompletedAt: string | null;
}): "visit" | "read" | "hold" {
  const lastVisitedAtMs = input.lastVisitedAt ? Date.parse(input.lastVisitedAt) : Number.NaN;
  if (lastVisitedAtMs >= Date.parse(input.completedAt)) return "read";
  return input.seenCompletedAt === input.completedAt ? "hold" : "visit";
}

/**
 * Per-thread "a send is in flight" flags. ChatView follows thread navigation
 * instead of remounting, so a send still running for one thread must neither
 * block the thread the user moved on to nor be cleared by a send there.
 */
export function createThreadSendFlags() {
  const threadKeys = new Set<string>();
  return {
    has(threadKey: string | null): boolean {
      return threadKey !== null && threadKeys.has(threadKey);
    },
    /** One thread's flag, in the `{ current }` shape the send pipeline writes. */
    ref(threadKey: string | null): { current: boolean } {
      return {
        get current() {
          return threadKey !== null && threadKeys.has(threadKey);
        },
        set current(inFlight: boolean) {
          if (threadKey === null) return;
          if (inFlight) threadKeys.add(threadKey);
          else threadKeys.delete(threadKey);
        },
      };
    },
  };
}

/**
 * One composer submit in flight per thread. ChatView follows thread navigation
 * instead of remounting, so a slow send in one thread (worktree setup, say)
 * must not swallow a send in the thread the user moved on to, while a second
 * submit of the same thread (a double Enter) is still dropped.
 */
export function createThreadSubmitGuard() {
  const pendingThreadKeys = new Set<string>();
  return {
    /** Runs `submit` unless `threadKey` has one in flight; false when dropped. */
    run(threadKey: string, submit: () => Promise<unknown>): boolean {
      if (pendingThreadKeys.has(threadKey)) return false;
      pendingThreadKeys.add(threadKey);
      void submit().finally(() => {
        pendingThreadKeys.delete(threadKey);
      });
      return true;
    },
  };
}
