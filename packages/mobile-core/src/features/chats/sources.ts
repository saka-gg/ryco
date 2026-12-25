import { hostedHubStore, type HostedHubNode } from "@ryco/client-runtime/authorization";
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
  isWorkspaceConnectionBusy,
  shouldShowWorkspaceConnectionStatus,
  workspaceConnectionStatusLabel,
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
export function workspaceSource(core: Pick<PhoneCore, "hub" | "registry" | "settings">) {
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

/** The line over the list while the workspace is not live; null otherwise. */
export function connectionNoticeSource(core: Pick<PhoneCore, "registry">) {
  const { catalog } = core.registry;
  const rows = connectionRowsSource(core);
  return {
    /** The store's shell flags are read here; every caller listens to the threads store itself. */
    read: () => {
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
      return shouldShowWorkspaceConnectionStatus(workspace)
        ? {
            label: workspaceConnectionStatusLabel(workspace),
            busy: isWorkspaceConnectionBusy(workspace),
          }
        : null;
    },
    subscribe: (listener: () => void) =>
      subscribeAll(
        [
          rows.subscribe,
          (changed) => appAtomRegistry.subscribe(wsConnectionStatusAtom, changed),
          (changed) => mobileHostedConnectionsStore.subscribe(changed),
        ],
        listener,
      ),
  };
}
