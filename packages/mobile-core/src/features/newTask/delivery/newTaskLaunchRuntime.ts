import { scopeProjectRef, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  isArchivedThreadStub,
  selectProjectByRef,
  selectSidebarThreadSummaryByRef,
  selectThreadExistsByRef,
  useStore,
  waitForStoreCondition,
  type AppState,
} from "@ryco/client-runtime/state/threads";
import type {
  CommandId,
  EnvironmentApi,
  EnvironmentId,
  ProjectId,
  ThreadId,
} from "@ryco/contracts";

import type { NewTaskControllerDeps } from "./newTaskController.ts";
import type { NewTaskLaunchDeps } from "./newTaskLaunch.ts";

/** How long a launch waits for the node to confirm what it created through the shell stream. */
const AUTHORITATIVE_WAIT_MS = 12_000;

/** Resolves the moment the shell stream shows it (a store subscription, never a poll). */
async function waitForAuthoritative(read: (state: AppState) => boolean, label: string) {
  if (!(await waitForStoreCondition({ ready: read, timeoutMs: AUTHORITATIVE_WAIT_MS }))) {
    throw new Error(`${label} was not confirmed`);
  }
}

/** Whether the node shows the thread with its first turn under way (not merely created). */
export function isNewTaskThreadStarted(environmentId: EnvironmentId, threadId: ThreadId): boolean {
  const summary = selectSidebarThreadSummaryByRef(
    useStore.getState(),
    scopeThreadRef(environmentId, threadId),
  );
  return (
    summary !== undefined &&
    !isArchivedThreadStub(summary) &&
    (summary.latestTurn !== null || summary.latestUserMessageAt !== null)
  );
}

type ControllerDeps = Required<NewTaskControllerDeps>;

/** What the app gives a launch besides the shared stores. */
export interface NewTaskLaunchHost {
  /** Throws while the machine is not connected. */
  readonly ensureEnvironmentApi: (environmentId: EnvironmentId) => EnvironmentApi;
  readonly newCommandId: () => CommandId;
  readonly newProjectId: () => ProjectId;
  /** The app's tasks; without them a chat that is a task's does not start here. */
  readonly tasks?: {
    readonly delegate: (
      environmentId: EnvironmentId,
      ...call: Parameters<ControllerDeps["delegate"]>
    ) => Promise<unknown>;
    readonly preflight: (environmentId: EnvironmentId, taskId: string) => Promise<void>;
  };
}

/**
 * The live environment's side of a New Task launch: its dispatch, the node's
 * worktree setup feed, and the waits for the project and thread the node
 * confirms through the shell stream.
 */
export function createNewTaskLaunchDeps(
  host: NewTaskLaunchHost,
  environmentId: EnvironmentId,
): NewTaskLaunchDeps {
  const api = host.ensureEnvironmentApi(environmentId);
  const { newCommandId, newProjectId, tasks } = host;
  return {
    feedApi: api,
    newCommandId,
    controller: {
      dispatch: (command) => api.orchestration.dispatchCommand(command),
      ...(tasks && {
        delegate: (taskId, command) => tasks.delegate(environmentId, taskId, command),
        preflightTask: (taskId) => tasks.preflight(environmentId, taskId),
      }),
      threadStarted: (threadId) => isNewTaskThreadStarted(environmentId, threadId),
      freshChatIds: () => ({ projectId: newProjectId(), turnCommandId: newCommandId() }),
      waitForProject: (projectId) =>
        waitForAuthoritative(
          (state) =>
            selectProjectByRef(state, scopeProjectRef(environmentId, projectId)) !== undefined,
          "Project",
        ),
      waitForThread: ({ threadId, worktreeId: expectedWorktreeId }) =>
        waitForAuthoritative((state) => {
          const ref = scopeThreadRef(environmentId, threadId);
          if (!selectThreadExistsByRef(state, ref)) return false;
          if (expectedWorktreeId === undefined) return true;
          const summary = selectSidebarThreadSummaryByRef(state, ref);
          return (summary?.worktreeId ?? null) === expectedWorktreeId;
        }, "Task"),
    },
  };
}
