import { subscribeEnvironmentSessionReadiness } from "@ryco/client-runtime/connection";
import {
  appAtomRegistry,
  getWsConnectionStatusForEnvironment,
  serverConfigAtom,
  wsConnectionStatusForEnvironmentAtom,
} from "@ryco/client-runtime/rpc";
import type { NodeCatalogSnapshot } from "@ryco/client-runtime/state/nodes";
import {
  retainLocalTaskSnapshot,
  taskSummaryReaders,
  selectLocalTasksEnvironment,
  useLocalTasksStore,
} from "@ryco/client-runtime/state/tasks";
import { selectEnvironmentShellLive } from "@ryco/client-runtime/state/threads";
import { WS_METHODS, type LocalTaskUpdateInput } from "@ryco/contracts";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";

import { readNodeCatalogSnapshot, subscribeNodeCatalog } from "~/environments/nodeCatalog";
import { subscribeNodeIdentities } from "~/environments/nodeIdentity";
import { readNodeServerConfig } from "~/environments/nodeServerConfig";
import { readEnvironmentConnection, subscribeEnvironmentConnections } from "~/environments/runtime";
import { readHostedRpcCapability, subscribeHostedRpcCapabilities } from "~/hostedHub/capabilities";
import { useSharingPrivacy } from "~/sharingMode";
import { selectEnvironmentState, useStore } from "~/store";
import {
  buildTaskBoard,
  type BoardMachine,
  type BoardSource,
  type TaskProjectScope,
} from "./taskBoard.logic";
import { localTaskWriterFor, useLocalTasksSync } from "./useLocalTasks";

const NO_SUMMARIES = {};

/** The catalog folds local aliases and excludes revoked and switched-off machines.
 * Following status and reading already registered connections creates no demand. */
function readMachines(
  snapshot: NodeCatalogSnapshot,
  forbidden: Readonly<Record<string, true>>,
  only?: BoardMachine["environmentId"],
): BoardMachine[] {
  const machines: BoardMachine[] = [];
  for (const { environmentId, label, presence, canMutate } of snapshot.nodes) {
    if (only !== undefined && environmentId !== only) continue;
    if (!snapshot.ownerEnvironmentIds.has(environmentId) || environmentId in forbidden) continue;
    const capability = readHostedRpcCapability(WS_METHODS.serverListLocalTasks, environmentId);
    if (capability.kind === "role") continue;
    const config = readNodeServerConfig(environmentId);
    if (config && !config.environment.capabilities.localTasks) continue;
    const connection = readEnvironmentConnection(environmentId);
    const connected =
      capability.allowed &&
      config !== null &&
      presence === "online" &&
      connection !== null &&
      getWsConnectionStatusForEnvironment(environmentId).phase === "connected";
    // A connection can reconnect in place. The accepted shell is a stable,
    // opaque object for one attempt and changes even on a verified resume.
    const session =
      connected && connection.sessionReadiness.read()
        ? connection.shellSnapshotReadiness.read()
        : null;
    const writable =
      session !== null &&
      !!canMutate &&
      readHostedRpcCapability(WS_METHODS.serverUpdateLocalTask, environmentId).allowed;
    machines.push({
      environmentId,
      label,
      connected,
      offline: presence === "offline",
      writable,
      session,
      assignees: config?.environment.capabilities.localTaskAssignees === true,
    });
  }
  return machines;
}

/** Check the exact connection again immediately before dispatch and on the
 * reply. A batch never reconnects a cold machine or migrates to another session. */
export function canWriteTask(
  machine: Pick<BoardMachine, "environmentId" | "session">,
  input: Pick<LocalTaskUpdateInput, "assignee" | "links" | "threadGroup">,
) {
  const { environmentId, session } = machine;
  if (!session) return false;
  const current = readMachines(
    readNodeCatalogSnapshot(),
    useLocalTasksStore.getState().forbidden,
    environmentId,
  )[0];
  return (
    !!current?.writable &&
    current.session === session &&
    (input.assignee === undefined || !!current.assignees) &&
    ((input.threadGroup === undefined && input.links === undefined) ||
      readNodeServerConfig(environmentId)?.environment.capabilities.localTaskThreadGroups === true)
  );
}

export function saveBoardCard(
  machine: Pick<BoardMachine, "environmentId" | "session">,
  input: LocalTaskUpdateInput,
) {
  return localTaskWriterFor(machine.environmentId).updateAtRevision(input, () =>
    canWriteTask(machine, input),
  );
}

function machineSnapshotReader(
  catalog: NodeCatalogSnapshot,
  forbidden: Readonly<Record<string, true>>,
  only?: BoardMachine["environmentId"],
) {
  let previous: BoardMachine[] = [];
  return () => {
    const machines = readMachines(catalog, forbidden, only);
    if (
      previous.length === machines.length &&
      previous.every((item, index) => {
        const next = machines[index]!;
        return (
          item.environmentId === next.environmentId &&
          item.label === next.label &&
          item.connected === next.connected &&
          item.writable === next.writable &&
          item.session === next.session &&
          item.assignees === next.assignees &&
          item.offline === next.offline
        );
      })
    )
      return previous;
    previous = machines;
    return machines;
  };
}

export function useTaskMachines(only?: BoardMachine["environmentId"]) {
  const catalog = useSyncExternalStore(
    subscribeNodeCatalog,
    readNodeCatalogSnapshot,
    readNodeCatalogSnapshot,
  );
  const forbidden = useLocalTasksStore((state) => state.forbidden);
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = [
        subscribeHostedRpcCapabilities(listener),
        // Includes shell/session readiness of registered connections and
        // replacements, plus catalog notifications for capability changes.
        only === undefined
          ? subscribeNodeIdentities(listener)
          : subscribeEnvironmentSessionReadiness(
              {
                list: () => {
                  const connection = readEnvironmentConnection(only);
                  return connection ? [connection] : [];
                },
                subscribe: subscribeEnvironmentConnections,
              },
              listener,
            ),
        appAtomRegistry.subscribe(serverConfigAtom, listener),
        ...catalog.nodes
          .filter((node) => only === undefined || node.environmentId === only)
          .map((node) =>
            appAtomRegistry.subscribe(
              wsConnectionStatusForEnvironmentAtom(node.environmentId),
              listener,
            ),
          ),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    [catalog, only],
  );
  const read = useMemo(
    () => machineSnapshotReader(catalog, forbidden, only),
    [catalog, forbidden, only],
  );
  const machines = useSyncExternalStore(subscribe, read, read);
  return { machines, catalog, forbidden };
}

/** A machine keeps its last answers through a disconnect. Release the live
 * reader on disconnect; the snapshot retain alone neither watches nor polls. */
export function TaskBoardReader({ machine }: { readonly machine: BoardMachine }) {
  const { environmentId, connected } = machine;
  useEffect(() => retainLocalTaskSnapshot(environmentId), [environmentId]);
  useLocalTasksSync(environmentId, connected);
  return null;
}

export function useTaskBoard(scope?: TaskProjectScope) {
  const privacy = useSharingPrivacy();
  const { machines } = useTaskMachines(scope?.environmentId);
  const environments = useLocalTasksStore(
    useShallow((state) =>
      machines.map((machine) => selectLocalTasksEnvironment(state, machine.environmentId)),
    ),
  );
  const readers = useMemo(
    () => taskSummaryReaders(machines, environments),
    [machines, environments],
  );
  const summaries = useStore(
    useShallow((state) =>
      machines.map((machine, index) =>
        readers[index]!(
          machine.connected && selectEnvironmentShellLive(state, machine.environmentId)
            ? selectEnvironmentState(state, machine.environmentId).sidebarThreadSummaryById
            : NO_SUMMARIES,
        ),
      ),
    ),
  );
  const projects = useStore(
    useShallow((state) =>
      machines.map((machine) => selectEnvironmentState(state, machine.environmentId).projectById),
    ),
  );
  const worktrees = useStore(
    useShallow((state) =>
      machines.map((machine) => selectEnvironmentState(state, machine.environmentId).worktreeById),
    ),
  );
  return useMemo(() => {
    const sources: BoardSource[] = machines.map((machine, index) => ({
      machine,
      tasks: environments[index]!,
      projectById: projects[index]!,
      sidebarThreadSummaryById: summaries[index]!,
      worktreeById: worktrees[index],
    }));
    return { sources, cards: buildTaskBoard(sources, privacy, scope) };
  }, [environments, machines, projects, summaries, worktrees, privacy, scope]);
}
