import { readEnvironmentServerConfig } from "@ryco/client-runtime/rpc";
import { findThreadWorktree, resolveThreadWorkspaceRoot } from "@ryco/client-runtime/state/files";
import type { EnvironmentApi, EnvironmentId } from "@ryco/contracts";
import { EnvironmentId as EnvironmentIds } from "@ryco/contracts/base-schemas";
import { WS_METHODS } from "@ryco/contracts/rpc";

import { readNodeMethodCapability } from "../../connection/nodeMethodCapability.ts";
import { nodeRoleAllows } from "../../connection/nodeRoleAccess.ts";
import type { PhoneCore } from "../../runtime.ts";
import { workspaceSource } from "../chats/sources.ts";

export interface FilesScopeParams {
  readonly environmentId: string;
  readonly threadId: string | null;
  readonly projectId: string | null;
}

/** A folder on a machine and the way to it. */
export interface FilesPlace {
  /** One per machine and folder: two chats in one worktree share what was read. */
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  /** Null while the machine cannot be asked. */
  readonly api: EnvironmentApi | null;
  /** Why it cannot, in the words of the hosted policy; null when it is only away. */
  readonly refusal: string | null;
  readonly readsBytes: boolean;
  readonly watchesFiles: boolean;
}

/**
 * Finds the folder a screen names. A chat that sharing mode hides, or one of a machine that is no
 * longer listed, has none: nothing read earlier is shown for it.
 */
export function createPlaces(core: PhoneCore) {
  const workspace = workspaceSource(core);
  const { apis } = core.composer.services;

  function read({ environmentId: id, threadId, projectId }: FilesScopeParams): FilesPlace | null {
    const environmentId = EnvironmentIds.make(id);
    const { environments, projects, threads, worktrees } = workspace.read();
    const thread =
      threadId === null
        ? null
        : (threads.find((entry) => entry.environmentId === id && entry.id === threadId) ?? null);
    if (threadId !== null && thread === null) return null;
    const wanted = thread?.projectId ?? projectId;
    const project =
      projects.find((entry) => entry.environmentId === id && entry.id === wanted) ?? null;
    const cwd = resolveThreadWorkspaceRoot({
      thread,
      worktree: thread === null ? null : findThreadWorktree(thread, worktrees),
      project,
    });
    if (cwd === null) return null;
    const capability = readNodeMethodCapability(
      apis.readConnection(environmentId),
      environmentId,
      WS_METHODS.projectsReadFile,
    );
    // A paired machine keeps its connection while its socket is gone, so the connection alone does
    // not say that it can be asked.
    const isReachable = ["connected", "read-only"].includes(
      environments.find((entry) => entry.environmentId === id)?.connectionState ?? "offline",
    );
    const capabilities = readEnvironmentServerConfig(environmentId)?.environment.capabilities;
    return {
      key: `${id}\n${cwd}`,
      environmentId,
      cwd,
      api: capability.allowed && isReachable ? (apis.read(environmentId) ?? null) : null,
      refusal: capability.allowed || capability.kind !== "role" ? null : capability.reason,
      readsBytes: capabilities?.projectReadFileChunk === true,
      watchesFiles: capabilities?.projectFileWatch === true,
    };
  }

  return {
    read,
    /** Offline is distinct from a known refusal. A draft can stay visible while reconnecting. */
    deniesRead(scope: FilesScopeParams) {
      const place = read(scope);
      const machine = workspace
        .read()
        .environments.find((row) => row.environmentId === scope.environmentId);
      return (
        !place ||
        place.refusal !== null ||
        (machine?.role !== undefined && !nodeRoleAllows(machine.role, WS_METHODS.projectsReadFile))
      );
    },
    /** File tools must not use a cached path or an old connection. Each method also has
     * its own permission, independent of the ability to display a saved file. */
    live(scope: FilesScopeParams, method: string, write = false) {
      if ((scope.projectId === null) === (scope.threadId === null)) return null;
      const place = read(scope);
      if (!place?.api) return null;
      const { environmentId, api } = place;
      const machine = workspace
        .read()
        .environments.find((row) => row.environmentId === environmentId);
      const shell = core.registry.driver.supervisor
        .read(environmentId)
        ?.shellSnapshotReadiness.read();
      if (
        !shell ||
        !machine?.shellCurrent ||
        machine.stale ||
        (write && (machine.connectionState !== "connected" || !machine.mutationReady)) ||
        (machine.role !== undefined && !nodeRoleAllows(machine.role, method)) ||
        !readNodeMethodCapability(apis.readConnection(environmentId), environmentId, method).allowed
      )
        return null;
      return { ...place, api, shell };
    },
    /** False until every listed machine's chats arrived, so nothing is called gone too early. */
    isSettled: (id: string): boolean => {
      const machine = workspace
        .read()
        .environments.find((environment) => environment.environmentId === id);
      return machine === undefined || machine.shellCurrent === true || machine.stale === true;
    },
    /** The machine is listed, but it is not connected and nothing of it was saved. */
    isAway: (id: string): boolean => {
      const machine = workspace
        .read()
        .environments.find((environment) => environment.environmentId === id);
      return machine?.connectionState === "offline" || machine?.connectionState === "reconnecting";
    },
    subscribe: workspace.subscribe,
  };
}

export type Places = ReturnType<typeof createPlaces>;
