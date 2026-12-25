import {
  createNewTaskLaunchDeps as createLaunchDeps,
  type NewTaskLaunchHost,
} from "@ryco/mobile-core/features/newTask/delivery/newTaskLaunchRuntime";
import type { NewTaskLaunchDeps } from "@ryco/mobile-core/features/newTask/delivery/newTaskLaunch";
import type { EnvironmentId } from "@ryco/contracts";

import { ensureEnvironmentApi } from "../../connection/environmentApi";
import { newCommandId, newProjectId } from "../../lib/ids";
import { delegateTaskChatStart, preflightTaskChatStart } from "../tasks/taskChatStart";

const host: NewTaskLaunchHost = {
  ensureEnvironmentApi: (environmentId) => ensureEnvironmentApi(environmentId),
  newCommandId,
  newProjectId,
  tasks: { delegate: delegateTaskChatStart, preflight: preflightTaskChatStart },
};

/** The live environment's side of a New Task launch, with this app's connection and tasks. */
export function createNewTaskLaunchDeps(environmentId: EnvironmentId): NewTaskLaunchDeps {
  return createLaunchDeps(host, environmentId);
}
