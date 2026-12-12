import { scopedProjectKey } from "@ryco/client-runtime/scoped";
import { DEFAULT_RUNTIME_MODE, type EnvironmentId, type ScopedProjectRef } from "@ryco/contracts";
import { useCallback } from "react";
import {
  useComposerDraftStore,
  type DraftId,
  type DraftWorktreeSource,
} from "../composerDraftStore";
import { newDraftId, newThreadId } from "../lib/utils";
import { deriveLogicalProjectKeyFromSettings } from "../logicalProject";
import { useDraftCreation } from "./useHandleNewThread";

/** A task's draft (`components/tasks/taskDraft.ts`): its first message and its new worktree. */
export interface TaskChatDraftSeed {
  readonly taskId: string;
  readonly prompt: string;
  /** A pull request, issue or Jira item the worktree is created for. */
  readonly worktreeSource: DraftWorktreeSource | null;
  /** The branch the new worktree branches from; `null` for the default branch. */
  readonly baseBranch: string | null;
  readonly worktreeBranchName: string | null;
  /** Whether the worktree starts from the origin's copy of `baseBranch` (fetched first). */
  readonly fetchOrigin: boolean;
}

/** The task's draft that opened; `created` is false for its unsent draft reopened. */
export interface OpenedTaskChatDraft {
  readonly draftId: DraftId;
  readonly created: boolean;
}

// Loaded with Tasks and Issues. A task is bound to its node and never falls back.
export function useNewTaskChat() {
  const {
    createAndOpenDraft,
    getCurrentRouteTarget,
    pendingHostedLease,
    projectGroupingSettings,
    projects,
    router,
  } = useDraftCreation();
  /**
   * Opens the draft that starts a chat for a task: the task's unsent draft in
   * the project when there is one, else a fresh draft beside the project's own
   * (which stays untouched) with the task's message and worktree, seeded with
   * the project's defaults like any new thread. The draft keeps the task, so
   * its first message starts the task's chat. `null` when no draft opened.
   */
  return useCallback(
    (
      projectRef: ScopedProjectRef,
      seed: TaskChatDraftSeed,
    ): Promise<OpenedTaskChatDraft | null> => {
      const taskDraftOf = (environmentId: EnvironmentId) =>
        useComposerDraftStore
          .getState()
          .getLocalTaskDraftSession(environmentId, seed.taskId, projectRef.projectId);
      const openTaskChat = (): Promise<OpenedTaskChatDraft | null> => {
        const leaseWait = pendingHostedLease(projectRef.environmentId);
        if (leaseWait) return leaseWait.then((ready) => (ready ? openTaskChat() : null));
        const existing = taskDraftOf(projectRef.environmentId);
        if (existing) {
          const opened = { draftId: existing.draftId, created: false };
          const currentRouteTarget = getCurrentRouteTarget();
          if (
            currentRouteTarget?.kind === "draft" &&
            currentRouteTarget.draftId === existing.draftId
          )
            return Promise.resolve(opened);
          return router
            .navigate({ to: "/draft/$draftId", params: { draftId: existing.draftId } })
            .then(() => opened);
        }
        const project = projects.find(
          (candidate) =>
            candidate.id === projectRef.projectId &&
            candidate.environmentId === projectRef.environmentId,
        );
        const logicalProjectKey = project
          ? deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings)
          : scopedProjectKey(projectRef);
        const draftId = newDraftId();
        const threadId = newThreadId();
        const createdAt = new Date().toISOString();
        let created = false;
        return createAndOpenDraft({
          environmentId: projectRef.environmentId,
          draftId,
          preferencesProjectId: projectRef.projectId,
          explicitModelSelection: undefined,
          superseded: () => taskDraftOf(projectRef.environmentId) !== null,
          resume: () => openTaskChat().then(() => undefined),
          register: (config) => {
            const drafts = useComposerDraftStore.getState();
            drafts.createDetachedDraftSession(logicalProjectKey, projectRef, draftId, {
              threadId,
              createdAt,
              branch: seed.baseBranch,
              worktreePath: null,
              envMode: "worktree",
              runtimeMode: DEFAULT_RUNTIME_MODE,
              tokenMode: config.settings.defaultAgentTokenMode,
              localTaskId: seed.taskId,
            });
            drafts.setDraftThreadContext(draftId, {
              worktreeSource: seed.worktreeSource,
              worktreeBranchName: seed.worktreeBranchName,
              fetchOrigin: seed.fetchOrigin,
            });
          },
          seedContent: () => {
            useComposerDraftStore.getState().setPrompt(draftId, seed.prompt);
            created = true;
          },
          failureTitle: "Could not open the task’s draft",
        }).then(() => {
          if (created) return { draftId, created };
          // Another start of the task opened its draft meanwhile (or this one failed).
          const draft = taskDraftOf(projectRef.environmentId);
          return draft ? { draftId: draft.draftId, created: false } : null;
        });
      };
      return openTaskChat();
    },
    [
      createAndOpenDraft,
      getCurrentRouteTarget,
      pendingHostedLease,
      projectGroupingSettings,
      projects,
      router,
    ],
  );
}
