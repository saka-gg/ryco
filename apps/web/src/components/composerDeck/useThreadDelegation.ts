// FILE: useThreadDelegation.ts
// Purpose: The chats a thread handed work to, where it was handed over from itself, and its Agent
//          Control requests, for the deck.
// Layer: Composer
// Exports: useThreadDelegation, ThreadDelegation

import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  EMPTY_AGENT_CONTROL_QUEUE_STATE,
  findCompletionReturnForChild,
  selectAgentControlThreadActivity,
  selectCompletionReturnsByChildThreadId,
  useAgentControlStore,
  type AgentControlThreadActivity,
} from "@ryco/client-runtime/state/agentControl";
import {
  isArchivedThreadStub,
  type SidebarThreadSummary,
} from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import { useRouter } from "@tanstack/react-router";
import { useCallback, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { selectDelegatedChildThreadsForThreadRef, useStore, type AppState } from "../../store";
import { buildThreadRouteHref, buildThreadRouteParams } from "../../threadRoutes";
import { useAgentControlSyncEnvironmentIds } from "../agent-control/agentControlSyncGate";
import { useAutomationProposalSync } from "../automations/data/useAutomationProposalSync";
import {
  buildDelegationDockChildren,
  buildDelegationDockLog,
} from "../delegation/delegationDock.logic";

const NO_ACTIVITY: AgentControlThreadActivity = {
  pending: [],
  activity: [],
  managerThreadId: null,
  delegatedFromThreadId: null,
};

export type ThreadDelegation = ReturnType<typeof useThreadDelegation>;

export function useThreadDelegation(environmentId: EnvironmentId, threadId: ThreadId | null) {
  const threadRef = useMemo(
    () => (threadId === null ? null : scopeThreadRef(environmentId, threadId)),
    [environmentId, threadId],
  );
  const childRows = useStore(
    useShallow(
      useMemo(
        () => (state: AppState) => selectDelegatedChildThreadsForThreadRef(state, threadRef),
        [threadRef],
      ),
    ),
  );
  const lineage = useStore((state) =>
    threadId === null
      ? null
      : (state.environmentStateById[environmentId]?.threadShellById[threadId]?.lineage ?? null),
  );
  const syncEnvironmentIds = useMemo(() => [environmentId], [environmentId]);
  useAutomationProposalSync(useAgentControlSyncEnvironmentIds(syncEnvironmentIds));
  const queueState =
    useAgentControlStore((state) => state.queueByEnvironmentId[environmentId]) ??
    EMPTY_AGENT_CONTROL_QUEUE_STATE;
  const selection = useMemo(
    () =>
      threadId === null
        ? NO_ACTIVITY
        : selectAgentControlThreadActivity(queueState, threadId, lineage),
    [queueState, threadId, lineage],
  );
  const ownReturn = useMemo(
    () => (threadId === null ? null : findCompletionReturnForChild(queueState, threadId)),
    [queueState, threadId],
  );
  const parentId = selection.delegatedFromThreadId;
  const managerId = selection.managerThreadId;
  const hasOrigin = parentId !== null || managerId !== null;
  // Most threads have nothing here: they do not follow the titles of all the others.
  const present =
    hasOrigin ||
    childRows.length > 0 ||
    selection.activity.length > 0 ||
    selection.pending.length > 0;
  const threadShells = useStore((state) =>
    present ? state.environmentStateById[environmentId]?.threadShellById : undefined,
  );
  const getThreadTitle = useCallback((id: ThreadId) => threadShells?.[id]?.title, [threadShells]);

  const children = useMemo(
    () =>
      threadId === null
        ? []
        : buildDelegationDockChildren(
            childRows.filter(
              (thread): thread is SidebarThreadSummary => !isArchivedThreadStub(thread),
            ),
            selectCompletionReturnsByChildThreadId(
              [...selection.pending, ...selection.activity],
              threadId,
            ),
          ),
    [childRows, selection, threadId],
  );
  const log = useMemo(
    () => buildDelegationDockLog(selection.activity, getThreadTitle),
    [selection.activity, getThreadTitle],
  );

  const router = useRouter({ warn: false });
  const openThread = (id: ThreadId) => {
    void router?.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, id)),
    });
  };
  return {
    children,
    pending: selection.pending,
    log,
    origin: hasOrigin ? { parentId, managerId, ownReturn } : null,
    getThreadTitle,
    titleOf: (id: ThreadId) => getThreadTitle(id) || `thread ${id.slice(0, 8)}…`,
    openThread,
    threadHref: (id: ThreadId) => buildThreadRouteHref(scopeThreadRef(environmentId, id)),
  };
}
