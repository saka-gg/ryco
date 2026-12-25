import { selectThreadByRef, useStore } from "@ryco/client-runtime/state/threads";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { useWorktreeLaunchStore } from "@ryco/client-runtime/state/worktree-setup";
import type { KVService } from "@ryco/client-runtime/platform";
import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import { ProjectId } from "@ryco/contracts/base-schemas";

import { subscribeAll } from "../../bridge/source.ts";
import type { Composer } from "../composer/composer.ts";
import type { createTaskChatStart } from "../tasks/chatStart.ts";
import {
  deriveNewTaskLaunchView,
  discardNewTaskLaunch,
  queueNewTaskLaunch,
  requeueNewTaskLaunch,
  retryNewTaskLaunch,
  setNewTaskLaunchEditing,
  startNewTaskLaunch,
} from "./delivery/newTaskLaunch.ts";
import { createNewTaskLaunchDeps } from "./delivery/newTaskLaunchRuntime.ts";
import {
  buildWaitingTaskRows,
  newTaskLaunchKey,
  newTaskLaunchStore,
  readNewTaskLaunch,
} from "./delivery/newTaskLaunchStore.ts";
import { startNewTaskOutboxDrain } from "./delivery/newTaskOutboxDrain.ts";

type Launch = Parameters<typeof queueNewTaskLaunch>[0];

/**
 * The tasks this phone sent and the ones it keeps for a machine that is away. A service of the
 * core: a kept task goes out whatever screen is open.
 */
export function createNewTaskLaunches({
  kv,
  composer,
  tasks,
}: {
  readonly kv: KVService;
  readonly composer: Composer;
  /** Starts a chat as a task's, on the task's machine. */
  readonly tasks: Pick<
    ReturnType<typeof createTaskChatStart>,
    "delegateTaskChatStart" | "preflightTaskChatStart"
  >;
}) {
  const { apis, newCommandId, newId, drain, environments } = composer.services;
  const depsFor = (environmentId: EnvironmentId) =>
    createNewTaskLaunchDeps(
      {
        ensureEnvironmentApi: apis.ensure,
        newCommandId,
        newProjectId: () => ProjectId.make(newId()),
        tasks: { delegate: tasks.delegateTaskChatStart, preflight: tasks.preflightTaskChatStart },
      },
      environmentId,
    );
  const machineLabel = (environmentId: EnvironmentId): string | null =>
    environments.read().find((machine) => machine.environmentId === environmentId)?.label ?? null;

  /** How many screens write each task again: one that opens while another closes keeps it held. */
  const holds = new Map<string, number>();

  /** Machines removed from this phone, with the time: no task written before it is kept. */
  const forgotten = new Map<EnvironmentId, string>();
  const dropForgotten = () => {
    if (forgotten.size === 0) return;
    for (const { key, attempt, queuedAt } of Object.values(
      newTaskLaunchStore.getState().launchesByKey,
    )) {
      if (queuedAt <= (forgotten.get(attempt.environmentId) ?? "")) discardNewTaskLaunch(key);
    }
  };

  return {
    start: (launch: Launch): void => {
      startNewTaskLaunch({ ...launch, deps: depsFor(launch.attempt.environmentId) });
    },
    queue: queueNewTaskLaunch,
    /** Again from the step that failed, or once the machine is back. */
    retry: (key: string): boolean => {
      const launch = readNewTaskLaunch(key);
      if (launch?.status !== "failed" || launch.editing === true) return false;
      let deps: ReturnType<typeof depsFor>;
      try {
        deps = depsFor(launch.attempt.environmentId);
      } catch {
        requeueNewTaskLaunch(key);
        return true;
      }
      retryNewTaskLaunch(key, deps);
      return true;
    },
    remove: discardNewTaskLaunch,
    /** Keeps a task from going out while it is written again. Returns the release. */
    hold: (key: string): (() => void) => {
      holds.set(key, (holds.get(key) ?? 0) + 1);
      setNewTaskLaunchEditing(key, true);
      return () => {
        const left = (holds.get(key) ?? 1) - 1;
        if (left > 0) {
          holds.set(key, left);
          return;
        }
        holds.delete(key);
        setNewTaskLaunchEditing(key, false);
      };
    },
    /** What a chat's screen shows until the chat has messages of its own; null for any other. */
    view: (environmentId: EnvironmentId, threadId: ThreadId) => {
      const key = newTaskLaunchKey(environmentId, threadId);
      const thread = selectThreadByRef(
        useStore.getState(),
        scopeThreadRef(environmentId, threadId),
      );
      return deriveNewTaskLaunchView({
        launch: readNewTaskLaunch(key),
        worktreeLaunch: useWorktreeLaunchStore.getState().launchesByKey[key],
        threadHasMessages: (thread?.messages.length ?? 0) > 0,
        machineLabel: machineLabel(environmentId),
      });
    },
    waiting: () =>
      buildWaitingTaskRows({
        launches: newTaskLaunchStore.getState().launchesByKey,
        machineLabel,
      }),
    subscribe: (listener: () => void): (() => void) =>
      subscribeAll(
        [
          (changed) => newTaskLaunchStore.subscribe(changed),
          (changed) => useWorktreeLaunchStore.subscribe(changed),
          environments.subscribe,
        ],
        listener,
      ),
    /** The machine was removed from this phone, and with it what was written for it. */
    forgetEnvironment: (environmentId: EnvironmentId): void => {
      forgotten.set(environmentId, new Date().toISOString());
      dropForgotten();
    },
    /** Sends what waits, from launch until the core stops. */
    run: (): (() => void) => {
      const stops = [
        // Also those read from storage, or whose attempt ended, after their machine was removed.
        newTaskLaunchStore.subscribe(dropForgotten),
        startNewTaskOutboxDrain({
          kv,
          isEnvironmentReady: (environmentId) =>
            drain.readThreadOutboxEnvironment(environmentId).mutationReady,
          launchDeps: depsFor,
        }),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
  };
}

export type NewTaskLaunches = ReturnType<typeof createNewTaskLaunches>;
