import type {
  AgentControlUpdateThreadPlan,
  ClientOrchestrationCommand,
  CommandId,
} from "@ryco/contracts";

/** Same ordered, independently receipted steps on this node and over a link. */
export function threadUpdateCommands(
  plan: AgentControlUpdateThreadPlan,
  id: (step: string) => CommandId,
  isArchived: boolean,
) {
  const commands: Array<{ step: string; command: ClientOrchestrationCommand }> = [];
  const add = (step: string, command: ClientOrchestrationCommand) =>
    commands.push({ step, command });
  if (plan.title !== undefined || plan.modelSelection !== undefined) {
    add("thread-title-updated", {
      type: "thread.meta.update",
      commandId: id("thread-title"),
      threadId: plan.threadId,
      ...(plan.title === undefined ? {} : { title: plan.title }),
      ...(plan.modelSelection === undefined ? {} : { modelSelection: plan.modelSelection }),
    });
  }
  if (plan.runtimeMode !== undefined) {
    add("thread-runtime-mode-set", {
      type: "thread.runtime-mode.set",
      commandId: id("runtime-mode"),
      threadId: plan.threadId,
      runtimeMode: plan.runtimeMode,
      createdAt: new Date().toISOString(),
    });
  }
  if (plan.interactionMode !== undefined) {
    add("thread-interaction-mode-set", {
      type: "thread.interaction-mode.set",
      commandId: id("interaction-mode"),
      threadId: plan.threadId,
      interactionMode: plan.interactionMode,
      createdAt: new Date().toISOString(),
    });
  }
  if (plan.tokenMode !== undefined) {
    add("thread-token-mode-set", {
      type: "thread.token-mode.set",
      commandId: id("token-mode"),
      threadId: plan.threadId,
      tokenMode: plan.tokenMode,
      createdAt: new Date().toISOString(),
    });
  }
  if (plan.persistentGoal !== undefined) {
    add(
      plan.persistentGoal === null ? "thread-goal-cleared" : "thread-goal-updated",
      plan.persistentGoal === null
        ? {
            type: "thread.goal.clear",
            commandId: id("thread-goal-clear"),
            threadId: plan.threadId,
            createdAt: new Date().toISOString(),
          }
        : {
            type: "thread.goal.set",
            commandId: id("thread-goal-set"),
            threadId: plan.threadId,
            objective: plan.persistentGoal,
            createdAt: new Date().toISOString(),
          },
    );
  }
  if (plan.goalStatus !== undefined) {
    // The same goal update a person makes, so a native goal is synced to its provider.
    add("thread-goal-status", {
      type: "thread.goal.set",
      commandId: id("thread-goal-status"),
      threadId: plan.threadId,
      status: plan.goalStatus,
      createdAt: new Date().toISOString(),
    });
  }
  if (plan.archived !== undefined) {
    if (plan.archived !== isArchived) {
      add(plan.archived ? "thread-archived" : "thread-unarchived", {
        type: plan.archived ? "thread.archive" : "thread.unarchive",
        commandId: id(plan.archived ? "thread-archive" : "thread-unarchive"),
        threadId: plan.threadId,
      });
    }
  }
  return commands;
}
