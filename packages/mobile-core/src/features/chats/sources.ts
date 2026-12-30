import { hostedHubStore, type HostedHubNode } from "@ryco/client-runtime/authorization";
import { isSavedEnvironmentSwitchedOff } from "@ryco/client-runtime/connection";
import {
  appAtomRegistry,
  getEnvironmentServerConfigsSnapshot,
  getWsConnectionStatus,
  getWsConnectionUiState,
  subscribeEnvironmentServerConfigs,
  wsConnectionStatusAtom,
  wsConnectionStatusesForEnvironmentsAtom,
} from "@ryco/client-runtime/rpc";
import { getQueuedThreadKeys } from "@ryco/client-runtime/state/message-queue";
import {
  selectProjectsAcrossEnvironments,
  selectSidebarThreadsAcrossEnvironments,
  selectSidebarWorktreesAcrossEnvironments,
  useStore,
  visibleThreadsWhileSharing,
  type SharingPrivacy,
} from "@ryco/client-runtime/state/threads";
import type { EnvironmentId } from "@ryco/contracts";

import { derived, subscribeAll } from "../../bridge/source.ts";
import { mobileHostedConnectionsStore } from "../../connection/hostedConnectionCoordinator.ts";
import {
  getCachedHubNodeRoster,
  hubNodesLastSeen,
  subscribeCachedHubNodeRoster,
} from "../../hostedHub/nodeRoster.ts";
import type { WorkspaceRecovery } from "../../hostedHub/workspaceRecovery.ts";
import type { PhoneCore } from "../../runtime.ts";
import { connectionRowsSource } from "../connection/feature.ts";
import { savedEnvironmentUiState } from "../connection/model/connectionRows.ts";
import { homeEnvironmentsSource } from "./homeEnvironments.ts";
import { createHomeSummaryStabilizer } from "./model/homeDataModel.ts";
import { selectShellCurrentByEnvironmentId } from "./model/homeEnvironmentModel.ts";
import type { InboxEnvironment } from "./model/inboxModel.ts";
import { resolveMachineKind } from "./model/machineKindModel.ts";
import {
  machinePickerFactsOf,
  type MachinePickerFacts,
  type MachinePickerFactSources,
} from "./model/machinePickerModel.ts";
import {
  workspaceConnectionNotice,
  workspaceConnectionStateOf,
} from "./model/workspaceConnectionStatus.ts";
import {
  deriveWorkspaceShellSummary,
  directWorkspaceEnvironment,
  hostedWorkspaceEnvironments,
  mergeWorkspaceEnvironments,
  projectWorkspaceState,
} from "./model/workspaceModel.ts";

type Projects = ReturnType<typeof selectProjectsAcrossEnvironments>;
type Worktrees = ReturnType<typeof selectSidebarWorktreesAcrossEnvironments>;
type Threads = ReturnType<typeof selectSidebarThreadsAcrossEnvironments>;

export type Workspace = {
  readonly environments: ReadonlyArray<InboxEnvironment>;
  readonly projects: Projects;
  readonly worktrees: Worktrees;
  readonly threads: ReadonlyArray<Threads[number]>;
};

/** The listed machines and what the store holds of them, without what sharing mode hides. */
export function workspaceSource(
  core: Pick<PhoneCore, "hub" | "platform" | "registry" | "settings">,
) {
  const environments = homeEnvironmentsSource(core);
  const stabilizeThreads = createHomeSummaryStabilizer<Threads[number]>();
  const { sharingMode } = core.settings;
  const listed = derived((input: Workspace & { readonly privacy: SharingPrivacy }): Workspace => {
    const ids = new Set(input.environments.map((environment) => environment.environmentId));
    const isListed = (entry: { readonly environmentId: EnvironmentId }) =>
      ids.has(entry.environmentId);
    return {
      environments: input.environments,
      projects: input.projects.filter(isListed),
      worktrees: input.worktrees.filter(isListed),
      threads: visibleThreadsWhileSharing(input.threads.filter(isListed), input.privacy),
    };
  });
  return {
    read: (): Workspace => {
      const state = useStore.getState();
      return listed({
        environments: environments.read(),
        projects: selectProjectsAcrossEnvironments(state),
        worktrees: selectSidebarWorktreesAcrossEnvironments(state),
        threads: stabilizeThreads(selectSidebarThreadsAcrossEnvironments(state)),
        privacy: sharingMode.privacy(),
      });
    },
    subscribe: (listener: () => void) =>
      subscribeAll(
        [environments.subscribe, (changed) => useStore.subscribe(changed), sharingMode.subscribe],
        listener,
      ),
  };
}

/** The chats with a message of theirs waiting on this phone, by scoped key. */
export function queuedThreadsSource(core: Pick<PhoneCore, "composer">) {
  const { queueStore } = core.composer.services;
  const keysOf = derived(
    ({ queues }: { readonly queues: Parameters<typeof getQueuedThreadKeys>[0] }) =>
      getQueuedThreadKeys(queues),
  );
  return {
    read: () => keysOf({ queues: queueStore.getState().queuesByThreadKey }),
    subscribe: (listener: () => void) => queueStore.subscribe(listener),
  };
}

export type MachineFactsOf = (environmentId: EnvironmentId, label: string) => MachinePickerFacts;

/** Each machine's kind, reach and last-seen time. */
export function machineFactsSource(core: Pick<PhoneCore, "registry">) {
  const rows = connectionRowsSource(core);
  const factsOf = derived(
    (input: {
      readonly rows: ReturnType<typeof rows.read>;
      readonly configs: MachinePickerFactSources["configs"];
      readonly roster: ReturnType<typeof getCachedHubNodeRoster>;
      readonly nodes: ReadonlyArray<HostedHubNode>;
    }): MachineFactsOf => {
      const sources: MachinePickerFactSources = {
        direct: new Map(
          input.rows
            .filter((row) => !row.switchedOff)
            .map((row) => [row.record.environmentId, row.runtime]),
        ),
        configs: input.configs,
        catalog: new Map(
          input.nodes.map((node) => [
            node.environmentId,
            {
              iconKind: resolveMachineKind({
                label: node.label,
                config: null,
                descriptor: null,
                catalogKind: null,
                platformOs: node.platformOs,
              }),
              lastSeenAt: node.presence.lastHeartbeatAt,
            },
          ]),
        ),
        hubLastSeen: hubNodesLastSeen(input.roster),
      };
      return (environmentId, label) => machinePickerFactsOf(sources, environmentId, label);
    },
  );
  return {
    read: () =>
      factsOf({
        rows: rows.read(),
        configs: getEnvironmentServerConfigsSnapshot(),
        roster: getCachedHubNodeRoster(),
        nodes: hostedHubStore.getState().nodes,
      }),
    subscribe: (listener: () => void) =>
      subscribeAll(
        [
          rows.subscribe,
          subscribeEnvironmentServerConfigs,
          subscribeCachedHubNodeRoster,
          (changed) => hostedHubStore.subscribe(changed),
        ],
        listener,
      ),
  };
}

/**
 * The listed machines on their way back: the rows of one that was live before
 * are still shown. A paired one says so itself, the Hub's plane for its own. A
 * machine connecting for the first time is not among them.
 */
export function reconnectingMachines(
  environments: ReadonlyArray<InboxEnvironment>,
  hub: Pick<WorkspaceRecovery, "reconnecting">,
): ReadonlySet<EnvironmentId> {
  return new Set(
    environments
      .filter(
        (machine) =>
          (machine.connectionState === "reconnecting" ||
            hub.reconnecting.has(machine.environmentId)) &&
          (machine.stale === true || machine.shellCurrent === true),
      )
      .map((machine) => machine.environmentId),
  );
}

/** How the workspace is connected: which machines come back, and what to say of it. */
export function connectionSource(core: Pick<PhoneCore, "hub" | "registry">) {
  const { catalog } = core.registry;
  const rows = connectionRowsSource(core);
  return {
    /** The store's shell flags are read here; every caller listens to the threads store itself. */
    read: (machines: ReadonlyArray<InboxEnvironment>) => {
      const recovery = core.hub.recovery.read();
      const reconnecting = reconnectingMachines(machines, recovery);
      const records = Object.values(catalog.registryStore.getState().byId);
      const runtimeById = catalog.runtimeStore.getState().byId;
      const statuses = appAtomRegistry.get(
        wsConnectionStatusesForEnvironmentsAtom(records.map((record) => record.environmentId)),
      );
      const shellCurrent = selectShellCurrentByEnvironmentId(useStore.getState());
      const environments = mergeWorkspaceEnvironments(
        records.map((record) =>
          directWorkspaceEnvironment(
            record,
            runtimeById[record.environmentId],
            savedEnvironmentUiState(statuses, record.environmentId),
          ),
        ),
        hostedWorkspaceEnvironments(mobileHostedConnectionsStore.getState().selectedNodes),
      );
      const workspace = projectWorkspaceState({
        isReady: catalog.hasHydrated(),
        networkStatus:
          getWsConnectionUiState(getWsConnectionStatus()) === "offline" ? "offline" : "online",
        environments,
        shellSummary: deriveWorkspaceShellSummary(
          environments,
          (environmentId) => shellCurrent[environmentId] === true,
        ),
      });
      const notice = workspaceConnectionNotice({
        workspace,
        reconnecting: reconnecting.size > 0,
        failing: recovery.failing,
        stopped: recovery.stopped,
      });
      return {
        reconnecting,
        // Machines on their way back, and why none comes, are said by `reconnecting` and `stopped`.
        notice:
          notice === null
            ? null
            : { state: workspaceConnectionStateOf(workspace), canRetry: notice.canRetry },
        phoneOffline: workspace.networkStatus === "offline",
        /** Only once nothing is on its way: a machine that answers needs no advice. */
        stopped: workspace.hasReadyEnvironment || reconnecting.size > 0 ? null : recovery.stopped,
      };
    },
    subscribe: (listener: () => void) =>
      subscribeAll(
        [
          rows.subscribe,
          (changed) => appAtomRegistry.subscribe(wsConnectionStatusAtom, changed),
          (changed) => mobileHostedConnectionsStore.subscribe(changed),
          core.hub.recovery.subscribe,
        ],
        listener,
      ),
  };
}

/**
 * The person asks for every machine that is not connected, on both planes. The
 * Hub's machines come back through their one owner, a paired one by its own socket.
 */
export async function retryConnections(
  core: Pick<PhoneCore, "environmentActions" | "hub" | "registry">,
): Promise<void> {
  const { catalog } = core.registry;
  const runtimeById = catalog.runtimeStore.getState().byId;
  const down = Object.values(catalog.registryStore.getState().byId).filter((record) => {
    const state = runtimeById[record.environmentId]?.connectionState;
    return (
      !isSavedEnvironmentSwitchedOff(record) && state !== "connected" && state !== "connecting"
    );
  });
  // Each machine's own row says why it did not come back.
  await Promise.allSettled([
    core.hub.recovery.retry(),
    ...down.map((record) =>
      core.environmentActions.reconnectSavedEnvironment(record.environmentId),
    ),
  ]);
}
