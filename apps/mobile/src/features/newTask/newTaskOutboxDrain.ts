import { startNewTaskOutboxDrain as startDrain } from "@ryco/mobile-core/features/newTask/delivery/newTaskOutboxDrain";

import { mobileKV } from "../../platform/kv";
import { readThreadOutboxEnvironment } from "../../state/use-thread-outbox-drain";
import { createNewTaskLaunchDeps } from "./newTaskLaunchRuntime";

/** Loaded after launch by `useNewTaskOutboxDrain`. */
export function startNewTaskOutboxDrain(): () => void {
  return startDrain({
    kv: mobileKV,
    isEnvironmentReady: (environmentId) => readThreadOutboxEnvironment(environmentId).mutationReady,
    launchDeps: createNewTaskLaunchDeps,
  });
}
