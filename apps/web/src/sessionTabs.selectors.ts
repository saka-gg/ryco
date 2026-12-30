import { scopeThreadRef, scopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  isThreadHiddenWhileSharing,
  type SharingPrivacy,
} from "@ryco/client-runtime/state/threads";
import type { ThreadId } from "@ryco/contracts";
import type { DraftThreadState } from "./composerDraftStore";
import {
  deriveStatusBucket,
  resolveThreadStatusPill,
  type SidebarStatusBucket,
} from "./components/Sidebar.logic";
import {
  DEFAULT_AGENT_TOKEN_MODE,
  isUnarchivedThreadEntry,
  type SidebarThreadOrStub,
  type SidebarThreadSummary,
} from "./types";

export interface SessionTabItem {
  key: string;
  title: string;
  bucket: SidebarStatusBucket;
}

export interface SessionTabsFilter {
  worktreeId: string | null | undefined;
  worktreePath: string | null | undefined;
  /** Leaves out the chats sharing mode hides, but for the open one. */
  sharing?: { readonly privacy: SharingPrivacy; readonly openThreadId: ThreadId };
}

// Adapt a composerDraftStore draft thread into the SidebarThreadSummary
// shape so the session-tabs selector can treat drafts and server threads
// uniformly. Mirrors adaptDraftThreadForSidebarTree in
// components/sidebar/sidebarTreeAdapters.ts.
export function draftThreadToSidebarSummary(draft: DraftThreadState): SidebarThreadSummary {
  return {
    id: draft.threadId,
    environmentId: draft.environmentId,
    projectId: draft.projectId,
    title: "Empty Session",
    interactionMode: draft.interactionMode,
    tokenMode: draft.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
    session: null,
    createdAt: draft.createdAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    updatedAt: draft.createdAt,
    latestTurn: null,
    branch: draft.branch,
    worktreePath: draft.worktreePath,
    manualStatusBucket: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
  };
}

interface CachedItem {
  item: SessionTabItem;
  inputs: {
    title: string;
    bucket: SidebarStatusBucket;
  };
}

// Mirrors sidebar/hooks/useSidebarTree.ts's belongsToWorktree: prefer
// worktreeId match, fall back to worktreePath even when worktreeId is
// set but doesn't match the active session, and treat
// "no worktreePath, no worktreeId" as the main worktree (groups threads
// with worktreePath === null together).
function threadBelongsToFilter(thread: SidebarThreadSummary, filter: SessionTabsFilter): boolean {
  if (thread.worktreeId !== undefined && thread.worktreeId !== null && filter.worktreeId) {
    if (thread.worktreeId === filter.worktreeId) return true;
  }
  if (filter.worktreePath && thread.worktreePath === filter.worktreePath) {
    return true;
  }
  if (!filter.worktreeId && !filter.worktreePath) {
    return thread.worktreePath === null;
  }
  return false;
}

const NO_DRAFT_THREADS: ReadonlyArray<SidebarThreadSummary> = [];

function threadRecencyMs(thread: SidebarThreadSummary): number {
  return Date.parse(thread.updatedAt ?? thread.createdAt ?? "") || 0;
}

/**
 * The session tabs of a worktree, newest first. Runs as a store selector, so on
 * every store commit (each streamed frame): it answers from its last result
 * while the thread rows, drafts and filter are the same objects, which the
 * store keeps them across commits that do not touch the sidebar summaries.
 */
export function createSessionTabsSelector(): (
  threads: ReadonlyArray<SidebarThreadOrStub>,
  filter: SessionTabsFilter,
  drafts?: ReadonlyArray<SidebarThreadSummary>,
) => ReadonlyArray<SessionTabItem> {
  const cache = new Map<string, CachedItem>();
  let lastResult: ReadonlyArray<SessionTabItem> | null = null;
  let lastInputs: {
    readonly threads: ReadonlyArray<SidebarThreadOrStub>;
    readonly drafts: ReadonlyArray<SidebarThreadSummary>;
    readonly worktreeId: string | null | undefined;
    readonly worktreePath: string | null | undefined;
    readonly privacy: SharingPrivacy | undefined;
    readonly openThreadId: ThreadId | undefined;
  } | null = null;

  return (threads, filter, drafts = NO_DRAFT_THREADS) => {
    // Only matters, so only recomputes, while sharing.
    const sharing = filter.sharing?.privacy.active ? filter.sharing : undefined;
    if (
      lastResult !== null &&
      lastInputs !== null &&
      lastInputs.threads === threads &&
      lastInputs.drafts === drafts &&
      lastInputs.worktreeId === filter.worktreeId &&
      lastInputs.worktreePath === filter.worktreePath &&
      lastInputs.privacy === sharing?.privacy &&
      lastInputs.openThreadId === sharing?.openThreadId
    ) {
      return lastResult;
    }
    lastInputs = {
      threads,
      drafts,
      worktreeId: filter.worktreeId,
      worktreePath: filter.worktreePath,
      privacy: sharing?.privacy,
      openThreadId: sharing?.openThreadId,
    };
    const matching: { readonly thread: SidebarThreadSummary; readonly recencyMs: number }[] = [];
    for (const list of [threads, drafts]) {
      for (const thread of list) {
        if (!isUnarchivedThreadEntry(thread)) continue;
        if (!threadBelongsToFilter(thread, filter)) continue;
        if (
          sharing &&
          thread.id !== sharing.openThreadId &&
          isThreadHiddenWhileSharing(thread, sharing.privacy)
        )
          continue;
        matching.push({ thread, recencyMs: threadRecencyMs(thread) });
      }
    }
    matching.sort((a, b) => b.recencyMs - a.recencyMs);

    const seenKeys = new Set<string>();
    const items: SessionTabItem[] = [];
    let identical = lastResult !== null && lastResult.length === matching.length;
    for (let i = 0; i < matching.length; i += 1) {
      const thread = matching[i]!.thread;
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      seenKeys.add(key);
      const bucket = deriveStatusBucket({
        manualBucket: thread.manualStatusBucket ?? null,
        statusPill: resolveThreadStatusPill({ thread }),
      });
      const cached = cache.get(key);
      let item: SessionTabItem;
      if (cached && cached.inputs.title === thread.title && cached.inputs.bucket === bucket) {
        item = cached.item;
      } else {
        item = { key, title: thread.title, bucket };
        cache.set(key, { item, inputs: { title: thread.title, bucket } });
      }
      items.push(item);
      if (identical && lastResult![i] !== item) identical = false;
    }

    for (const key of cache.keys()) {
      if (!seenKeys.has(key)) cache.delete(key);
    }

    if (identical && lastResult) return lastResult;
    lastResult = items;
    return items;
  };
}
