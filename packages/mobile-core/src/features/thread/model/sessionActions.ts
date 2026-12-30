import { requestNativeCompaction } from "@ryco/client-runtime/state/composer";
import { createThreadSessionCommands } from "@ryco/client-runtime/state/session";
import {
  subagentStopRequest,
  type SubagentStopIdentity,
} from "@ryco/client-runtime/state/session/subagentStop";
import type {
  SidebarActionCommand,
  ThreadGoalCommandPlan,
} from "@ryco/client-runtime/state/threads";
import type {
  AgentTokenMode,
  CommandId,
  EnvironmentApi,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadGoalUpdate,
  ThreadId,
} from "@ryco/contracts";

// Pure thread session-action dispatch wrappers. Each dispatches an orchestration command through
// the EnvironmentApi seam; no forked runtime logic. Stop, approval and user-input answers are
// shared with web (`createThreadSessionCommands`), as is the checkpoint revert
// (`checkpointReverts.ts`).

/** The thread's commands, with ids from the app that sends them. */
export function createThreadSessionActions(ids: {
  readonly newCommandId: () => CommandId;
  /** A fresh uuid. */
  readonly newId: () => string;
}) {
  const { newCommandId, newId } = ids;

  /**
   * Stop one subagent and only it, as web's Stop on an agent row does: the turn keeps running, and
   * the agent's row settles once the provider reports the task stopped. Rejects on a node that
   * can't stop single agents.
   */
  async function stopThreadSubagent(
    api: EnvironmentApi,
    threadId: ThreadId,
    identity: SubagentStopIdentity,
  ): Promise<void> {
    const stopTask = api.orchestration.stopBackgroundTask;
    if (!stopTask) throw new Error("This node can't stop single agents.");
    await stopTask(subagentStopRequest(threadId, identity));
  }

  /**
   * Compact now, shared with web's context meter: the thread's provider compacts its context in a
   * turn of its own, on the thread's own model and modes as the node holds them. Rejects when the
   * connection changed since `assertMutationReady` was captured or the node refuses it.
   */
  async function compactThreadNow(
    api: EnvironmentApi,
    threadId: ThreadId,
    assertMutationReady: () => void,
  ): Promise<void> {
    await requestNativeCompaction({ api, threadId, assertMutationReady, newId });
  }

  async function renameThread(
    api: EnvironmentApi,
    threadId: ThreadId,
    title: string,
  ): Promise<void> {
    const trimmed = title.trim();
    if (!trimmed) throw new Error("Task title cannot be empty.");
    await api.orchestration.dispatchCommand({
      type: "thread.meta.update",
      commandId: newCommandId(),
      threadId,
      title: trimmed,
    });
  }

  /** Sets the title a thread keeps for its work group; null returns to the generated one. */
  async function renameWorkGroup(
    api: EnvironmentApi,
    threadId: ThreadId,
    title: string | null,
  ): Promise<void> {
    await api.orchestration.dispatchCommand({
      type: "thread.work-group.rename",
      commandId: newCommandId(),
      threadId,
      title,
    });
  }

  // Note the asymmetry with `thread.meta.update` above: the mode-set commands
  // REQUIRE `createdAt` and `thread.meta.update` has no such field at all. Adding
  // it to the meta command fails schema validation at the server.
  async function setThreadRuntimeMode(
    api: EnvironmentApi,
    threadId: ThreadId,
    runtimeMode: RuntimeMode,
  ): Promise<void> {
    await api.orchestration.dispatchCommand({
      type: "thread.runtime-mode.set",
      commandId: newCommandId(),
      threadId,
      runtimeMode,
      createdAt: new Date().toISOString(),
    });
  }

  async function setThreadInteractionMode(
    api: EnvironmentApi,
    threadId: ThreadId,
    interactionMode: ProviderInteractionMode,
  ): Promise<void> {
    await api.orchestration.dispatchCommand({
      type: "thread.interaction-mode.set",
      commandId: newCommandId(),
      threadId,
      interactionMode,
      createdAt: new Date().toISOString(),
    });
  }

  /** The token budget the desktop composer's Tokens control sets, from the phone's footer. */
  async function setThreadTokenMode(
    api: EnvironmentApi,
    threadId: ThreadId,
    tokenMode: AgentTokenMode,
  ): Promise<void> {
    await api.orchestration.dispatchCommand({
      type: "thread.token-mode.set",
      commandId: newCommandId(),
      threadId,
      tokenMode,
      createdAt: new Date().toISOString(),
    });
  }

  async function setThreadArchived(
    api: EnvironmentApi,
    threadId: ThreadId,
    archived: boolean,
    dispatch: (command: SidebarActionCommand) => Promise<unknown> = api.orchestration
      .dispatchCommand,
  ): Promise<void> {
    await dispatch({
      type: archived ? "thread.archive" : "thread.unarchive",
      commandId: newCommandId(),
      threadId,
    });
  }

  async function setThreadSettled(
    api: EnvironmentApi,
    threadId: ThreadId,
    settled: boolean,
    dispatch: (command: SidebarActionCommand) => Promise<unknown> = api.orchestration
      .dispatchCommand,
  ): Promise<void> {
    await dispatch(
      settled
        ? { type: "thread.settle", commandId: newCommandId(), threadId }
        : {
            type: "thread.unsettle",
            commandId: newCommandId(),
            threadId,
            reason: "user",
          },
    );
  }

  /** Makes a temporary chat an ordinary one, together with the chats its agent started. */
  async function keepTemporaryThread(api: EnvironmentApi, threadId: ThreadId): Promise<void> {
    await api.orchestration.dispatchCommand({
      type: "thread.temporary.set",
      commandId: newCommandId(),
      threadId,
      rule: null,
    });
  }

  /**
   * Sets or changes the thread's goal (web's `dispatchThreadGoalUpdate`). `startTurn` asks the node
   * to start the turn that pursues it, for a thread that is idle.
   */
  async function setThreadGoal(
    api: EnvironmentApi,
    threadId: ThreadId,
    update: ThreadGoalUpdate,
    options?: { readonly startTurn?: boolean },
  ): Promise<void> {
    await api.orchestration.dispatchCommand({
      type: "thread.goal.set",
      commandId: newCommandId(),
      threadId,
      ...update,
      ...(options?.startTurn ? { startTurn: true } : {}),
      createdAt: new Date().toISOString(),
    });
  }

  async function clearThreadGoal(api: EnvironmentApi, threadId: ThreadId): Promise<void> {
    await api.orchestration.dispatchCommand({
      type: "thread.goal.clear",
      commandId: newCommandId(),
      threadId,
      createdAt: new Date().toISOString(),
    });
  }

  /** Sends what a `/goal` message or one of the goal's buttons asks for. */
  const sendThreadGoalPlan = (
    api: EnvironmentApi,
    threadId: ThreadId,
    plan: Extract<ThreadGoalCommandPlan, { readonly kind: "set" | "clear" }>,
  ): Promise<void> =>
    plan.kind === "clear"
      ? clearThreadGoal(api, threadId)
      : setThreadGoal(api, threadId, plan.update, { startTurn: plan.startTurn });

  /** Ends the thread's provider session and keeps the conversation (web's "Stop session"). */
  async function stopThreadSession(api: EnvironmentApi, threadId: ThreadId): Promise<void> {
    await api.orchestration.dispatchCommand({
      type: "thread.session.stop",
      commandId: newCommandId(),
      threadId,
      userStop: true,
      createdAt: new Date().toISOString(),
    });
  }

  /** Moves the thread to the node's trash; the node purges it for good shortly after. */
  async function trashThread(api: EnvironmentApi, threadId: ThreadId): Promise<void> {
    await api.orchestration.dispatchCommand({
      type: "thread.trash",
      commandId: newCommandId(),
      threadId,
    });
  }

  return {
    ...createThreadSessionCommands({ newCommandId }),
    stopThreadSubagent,
    compactThreadNow,
    renameThread,
    renameWorkGroup,
    setThreadRuntimeMode,
    setThreadInteractionMode,
    setThreadTokenMode,
    setThreadArchived,
    setThreadSettled,
    keepTemporaryThread,
    setThreadGoal,
    clearThreadGoal,
    sendThreadGoalPlan,
    stopThreadSession,
    trashThread,
  };
}

export type ThreadSessionActions = ReturnType<typeof createThreadSessionActions>;
