import { createEnvironmentApi } from "@ryco/client-runtime/connection";
import { hostedHubStore, type HostedHubState } from "@ryco/client-runtime/authorization";
import {
  getEnvironmentServerConfigsSnapshot,
  readEnvironmentServerConfig,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import { useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import { useStore } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ServerConfig } from "@ryco/contracts";

import { createShared, derived, subscribeAll } from "../../bridge/source.ts";
import { mobileHostedConnectionsStore } from "../../connection/hostedConnectionCoordinator.ts";
import { readNodeMethodCapability } from "../../connection/nodeMethodCapability.ts";
import {
  hostedDemandCandidates,
  hostedDemandScope,
  type HostedDemandCandidates,
} from "../../hostedHub/demandCandidates.ts";
import type { PhoneHub } from "../../hostedHub/phoneHub.ts";
import type { PhoneConnectionRegistry } from "../../connection/environmentActions.ts";
import type { SnapshotDb } from "../../persistence/snapshotDb.ts";
import { registerEnvironmentDevicePurge } from "../../persistence/environmentDevicePurge.ts";
import type { PreferencesStore } from "../../preferences/preferences.ts";
import type { CorePlatform } from "../../runtime.ts";
import { selectShellCurrentByEnvironmentId } from "../chats/model/homeEnvironmentModel.ts";
import type { InboxEnvironment } from "../chats/model/inboxModel.ts";
import type { Composer } from "../composer/composer.ts";
import type { PhoneSettings } from "../settings/phoneSettings.ts";
import { createTaskActions } from "./actions.ts";
import { createTaskCache } from "./cache.ts";
import { createTaskCacheStorage } from "./cacheStorage.ts";
import { createTaskChatStart } from "./chatStart.ts";
import { createTaskDemand } from "./connectionDemand.ts";
import { createTaskFileUploads } from "./fileUploads.ts";
import { deriveTaskMachines } from "./model/tasksMachinesModel.ts";
import { createTaskRuntime } from "./runtime.ts";
import { createSavedTasks } from "./savedTasks.ts";
import { createTasksTabStateStore } from "./tabState.ts";
import { taskTexts } from "./texts.ts";

/** The machines a screen shows tasks of. */
export interface TaskSurfaceMachines {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  /**
   * The Hub's machines among them are asked for (`connectionDemand.ts`), these first; null while
   * the screen asks for none.
   */
  readonly priority: ReadonlyArray<EnvironmentId> | null;
}

/** The person's tasks of every machine, one per core: the sync, the writers and the saved copies. */
export function createPhoneTasks(deps: {
  readonly platform: CorePlatform;
  readonly registry: PhoneConnectionRegistry;
  readonly hub: PhoneHub;
  readonly preferences: PreferencesStore;
  readonly db: SnapshotDb;
  readonly composer: Composer;
  readonly settings: Pick<PhoneSettings, "sharingMode">;
}) {
  const { platform, hub, preferences, settings } = deps;
  const { apis, environments, newId, questions, uploads } = deps.composer.services;
  const { catalog, driver } = deps.registry;
  const { supervisor } = driver;

  const reportFailure = (title: string, message: string) =>
    void questions.ask({
      title,
      message,
      choices: [{ id: "ok", label: taskTexts.read()("ask.ok"), role: "cancel" }],
    });

  const storage = createTaskCacheStorage(createSavedTasks(deps.db));
  const cache = createTaskCache({ storage, preferences });
  const demand = createTaskDemand(platform.appLifecycle);
  const runtime = createTaskRuntime({
    cache,
    demand,
    connections: () => ({
      read: (environmentId) => supervisor.read(environmentId),
      subscribe: (listener) => supervisor.subscribe(listener),
      readApi: (_environmentId, client) =>
        client ? createEnvironmentApi(client).server : undefined,
    }),
    readEnvironmentApi: apis.read,
    subscribeEnvironmentApis: (listener) => supervisor.subscribe(listener),
    subscribeAppResume: (listener) =>
      platform.appLifecycle.subscribe((event) => {
        if (event === "resume") listener();
      }),
    texts: taskTexts.read,
    reportFailure,
  });
  const files = createTaskFileUploads({ runtime, newId, texts: taskTexts.read, reportFailure });
  const readSession = (environmentId: EnvironmentId) =>
    apis.readConnection(environmentId)?.shellSnapshotReadiness.read() ?? null;
  const actions = createTaskActions({
    runtime,
    newId,
    texts: taskTexts.read,
    readSession,
    readMethodCapability: (environmentId, method) =>
      readNodeMethodCapability(supervisor.read(environmentId), environmentId, method),
    readServerConfig: readEnvironmentServerConfig,
    readSharingPrivacy: settings.sharingMode.privacy,
    reportFailure,
    confirm: async ({ title, message, confirmLabel }) =>
      (await questions.ask({
        title,
        message,
        choices: [
          { id: "confirm", label: confirmLabel, role: "destructive" },
          { id: "cancel", label: taskTexts.read()("words.cancel"), role: "cancel" },
        ],
      })) === "confirm",
  });

  /* -------------------------- the Hub's machines -------------------------- */

  const candidatesOf = derived(hostedDemandCandidates);
  const demandOf = derived((input: HostedDemandCandidates & Record<string, unknown>) => input);
  const readHub = (state: HostedHubState): HostedDemandCandidates =>
    demandOf({
      ...hostedDemandScope(state),
      candidates: candidatesOf({
        nodes: state.nodes,
        connections: mobileHostedConnectionsStore.getState().selectedNodes,
        refusedEnvironmentIds: mobileHostedConnectionsStore.getState().refusedEnvironmentIds,
        shellCurrentByEnvironmentId: selectShellCurrentByEnvironmentId(useStore.getState()),
        trustByEnvironmentId: hub.trust.read(),
        directEnvironmentIds: new Set(Object.keys(catalog.registryStore.getState().byId)),
      }),
    });
  /** Says what the Hub's machines are to `demand` while a screen shows tasks. */
  const followHub = createShared((changed) => {
    const update = () => {
      demand.setTaskDemandHub(readHub(hostedHubStore.getState()));
      changed();
    };
    update();
    return subscribeAll(
      [
        (listener) => hostedHubStore.subscribe(listener),
        (listener) => mobileHostedConnectionsStore.subscribe(listener),
        (listener) => useStore.subscribe(listener),
        (listener) => catalog.registryStore.subscribe(listener),
        hub.trust.subscribe,
      ],
      update,
    );
  });

  /** Keeps the tasks of the machines a screen names read, from `show` until `close`. */
  function openSurface() {
    const retained = new Map<EnvironmentId, () => void>();
    let releaseDemand: (() => void) | null = null;
    let asked = "";
    const stopHub = followHub(() => undefined);
    const apply = ({ environmentIds, priority }: TaskSurfaceMachines): void => {
      const wanted = new Set(environmentIds);
      for (const [environmentId, release] of retained) {
        if (wanted.has(environmentId)) continue;
        retained.delete(environmentId);
        release();
      }
      for (const environmentId of wanted) {
        if (!retained.has(environmentId))
          retained.set(environmentId, runtime.retainMobileLocalTasks(environmentId));
      }
      const wants = priority === null ? "" : JSON.stringify([environmentIds, priority]);
      if (wants === asked) return;
      asked = wants;
      // The next before the last is let go: a machine in both keeps its connection.
      const last = releaseDemand;
      releaseDemand =
        priority === null || environmentIds.length === 0
          ? null
          : demand.registerTaskConnectionDemand(environmentIds, priority);
      last?.();
    };
    let next: TaskSurfaceMachines | null = null;
    let applying = false;
    return {
      show: (machines: TaskSurfaceMachines): void => {
        next = machines;
        // Keeping a machine's tasks changes the stores its caller listens to: that call waits.
        if (applying) return;
        applying = true;
        try {
          while (next !== null) {
            const now = next;
            next = null;
            apply(now);
          }
        } finally {
          applying = false;
        }
      },
      close: (): void => {
        for (const release of retained.values()) release();
        retained.clear();
        releaseDemand?.();
        releaseDemand = null;
        stopHub();
      },
    };
  }

  /* -------------------------- the machines with tasks -------------------------- */

  const machinesOf = derived(
    (input: {
      readonly environments: ReadonlyArray<InboxEnvironment>;
      readonly configs: ReadonlyMap<EnvironmentId, ServerConfig>;
      readonly forbidden: Readonly<Record<string, true>>;
      readonly reachable: ReadonlySet<EnvironmentId>;
    }) => {
      const having = (capability: "localTaskThreadGroups" | "localTaskAssignees") =>
        new Set(
          [...input.configs].flatMap(([environmentId, config]) =>
            config.environment.capabilities[capability] ? [environmentId] : [],
          ),
        );
      return deriveTaskMachines({
        environments: input.environments,
        supported: new Map(
          [...input.configs].map(([environmentId, config]) => [
            environmentId,
            config.environment.capabilities.localTasks === true,
          ]),
        ),
        groupSupport: having("localTaskThreadGroups"),
        assigneeSupport: having("localTaskAssignees"),
        forbidden: input.forbidden,
        reachable: input.reachable,
      });
    },
  );
  const machines = {
    /** The machines whose tasks this phone may show (`deriveTaskMachines`). */
    read: () =>
      machinesOf({
        environments: environments.read(),
        configs: getEnvironmentServerConfigsSnapshot(),
        forbidden: useLocalTasksStore.getState().forbidden,
        reachable: demand.reachableTaskMachines(),
      }),
    /** With the tasks and the threads stores, which a machine's place in the list follows. */
    subscribe: (listener: () => void) =>
      subscribeAll(
        [
          environments.subscribe,
          subscribeEnvironmentServerConfigs,
          demand.subscribeReachableTaskMachines,
          (changed) => useLocalTasksStore.subscribe(changed),
          (changed) => useStore.subscribe(changed),
        ],
        listener,
      ),
  };

  return {
    cache,
    storage,
    demand,
    runtime,
    files,
    actions,
    /** Names the machine's current connection: an edit begun on another one is not saved. */
    readSession,
    reportFailure,
    chatStart: createTaskChatStart({ cache, runtime, files, texts: taskTexts.read }),
    tabState: createTasksTabStateStore(platform.kv),
    environments,
    machines,
    openSurface,
    maxFileBytes: uploads.maxBytes,
    /** How a picked file reaches a task: an image from its bytes, everything else as a stream. */
    fileTransfer: (reference: string, isImage: boolean) => ({
      readDataUrl: isImage ? () => platform.attachmentFiles.readDataUrl(reference) : null,
      transfer: (input: {
        readonly environmentId: EnvironmentId;
        readonly uploadToken: string;
        readonly onProgress: (progress: number) => void;
      }) => uploads.transferBytes({ ...input, bytes: reference }),
    }),
    forgetEnvironment: (environmentId: EnvironmentId): void => {
      void storage.purgeTaskCache(environmentId).catch(() => undefined);
    },
    start: (): (() => void) => {
      cache.installTaskCache();
      let wasTurnedOff = preferences.isThreadContentTurnedOff();
      return subscribeAll(
        [
          // The database drops the rows itself; this takes the lists shown from them.
          () => registerEnvironmentDevicePurge(storage.purgeTaskCache),
          () =>
            preferences.subscribePreferences(() => {
              const turnedOff = preferences.isThreadContentTurnedOff();
              if (turnedOff && !wasTurnedOff)
                void storage.purgeTaskCache(null).catch(() => undefined);
              wasTurnedOff = turnedOff;
            }),
        ],
        () => undefined,
      );
    },
  };
}

export type PhoneTasks = ReturnType<typeof createPhoneTasks>;
