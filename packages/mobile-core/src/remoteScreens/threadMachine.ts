import {
  getEnvironmentServerConfigsSnapshot,
  getWsConnectionStatusForEnvironment,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import { i18n } from "@ryco/client-runtime/i18n";
import { scopeProjectRef, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { findThreadWorktree, resolveThreadWorkspaceRoot } from "@ryco/client-runtime/state/files";
import {
  selectProjectByRef,
  selectSidebarWorktreesAcrossEnvironments,
  selectThreadByRef,
  useStore,
} from "@ryco/client-runtime/state/threads";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";

import { subscribeAll } from "../bridge/source.ts";
import { retainThreadDetailScopes } from "../connection/threadDetailScopes.ts";
import { homeEnvironmentsSource } from "../features/chats/homeEnvironments.ts";
import { wsUiStateForEnvironment } from "../features/connection/model/connectionRows.ts";
import type { PhoneCore } from "../runtime.ts";

export interface ThreadMachineParams {
  readonly environmentId: string;
  readonly threadId: string;
}

/**
 * The machine a chat runs on, as its remote screens (devices, servers, browser) see it. What may
 * be done comes from the machine's row (`mutationReady`, `role`), as everywhere in this app.
 */
export function createThreadMachine(core: PhoneCore, params: ThreadMachineParams) {
  const environmentId = EnvironmentId.make(params.environmentId);
  const threadId = ThreadId.make(params.threadId);
  const environments = homeEnvironmentsSource(core);
  const { supervisor } = core.registry.driver;
  const { appLifecycle } = core.platform;

  return {
    environmentId,
    threadId,
    /** The machine's row, or undefined for one this phone does not know. */
    environment: () =>
      environments.read().find((candidate) => candidate.environmentId === environmentId),
    /** The live connection's calls; null while the machine is away. */
    client: () =>
      wsUiStateForEnvironment(getWsConnectionStatusForEnvironment(environmentId)) === "connected"
        ? (supervisor.read(environmentId)?.client ?? null)
        : null,
    config: () => getEnvironmentServerConfigsSnapshot().get(environmentId) ?? null,
    /** The directory the chat works in, which its browser tabs belong to. */
    workspaceRoot: () => {
      const state = useStore.getState();
      const thread = selectThreadByRef(state, scopeThreadRef(environmentId, threadId)) ?? null;
      return resolveThreadWorkspaceRoot({
        thread,
        worktree:
          thread === null
            ? null
            : findThreadWorktree(thread, selectSidebarWorktreesAcrossEnvironments(state)),
        project:
          thread === null
            ? null
            : (selectProjectByRef(state, scopeProjectRef(environmentId, thread.projectId)) ?? null),
      });
    },
    /** Nothing streams, polls or listens while the app is in the background. */
    inFront: () => appLifecycle.isForeground(),
    subscribe: (listener: () => void) =>
      subscribeAll(
        [
          environments.subscribe,
          (changed) => useStore.subscribe(changed),
          (changed) => supervisor.subscribe(changed),
          subscribeEnvironmentServerConfigs,
          i18n.subscribe,
          (changed) => appLifecycle.subscribe(changed),
        ],
        listener,
      ),
    /** Keeps a Hub machine connected while one of these screens is open. */
    retain: () => retainThreadDetailScopes(environmentId, threadId),
  };
}

export type ThreadMachine = ReturnType<typeof createThreadMachine>;
