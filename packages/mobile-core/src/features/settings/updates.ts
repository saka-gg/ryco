import {
  getEnvironmentServerConfigsSnapshot,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import type { createEnvironmentConnectionSupervisor } from "@ryco/client-runtime/connection";
import { createNodeUpdateStore } from "@ryco/client-runtime/state/nodeUpdate";
import {
  collectInterruptibleTurnsByEnvironment,
  selectSidebarThreadsAcrossEnvironments,
  useStore,
} from "@ryco/client-runtime/state/threads";
import {
  assembleUpdateEverythingInputs,
  buildUpdateEverythingPlan,
  createNodeUpdateWiring,
  createUpdateEverythingRunner,
  type UpdateEverythingStartOptions,
} from "@ryco/client-runtime/updates";
import type { EnvironmentId } from "@ryco/contracts";

import { createCell, subscribeAll } from "../../bridge/source.ts";
import { selectShellCurrentByEnvironmentId } from "../chats/model/homeEnvironmentModel.ts";
import { mobileUpdateSource } from "./model/mobileUpdateSources.ts";
import type { SettingsMachines } from "./phoneSettings.ts";

/** How long a check waits for one machine before it stops showing progress. */
const CHECK_TIMEOUT_MS = 60_000;

function settleWithin(promise: Promise<unknown>): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => resolve(), CHECK_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/**
 * "Update everything" on the phone: the plan for every connected machine and the one run that
 * carries it out. Planning, running and wording live in `@ryco/client-runtime/updates`, shared
 * with web and desktop. The run outlives the screen that starts it; the phone has no Ryco of its
 * own to update. Who may update a machine is `canChangeNodeSettings`, asked again before each
 * step, and the machine checks every call once more.
 */
export function createPhoneUpdates(options: {
  readonly supervisor: Pick<
    ReturnType<typeof createEnvironmentConnectionSupervisor>,
    "list" | "read" | "subscribe"
  >;
  readonly machines: {
    readonly read: () => SettingsMachines;
    readonly subscribe: (listener: () => void) => () => void;
  };
  readonly randomUUID: () => string;
}) {
  const { supervisor, machines } = options;
  const store = createNodeUpdateStore();

  const environments = () => {
    const { nodes, configs } = machines.read();
    const shellCurrent = selectShellCurrentByEnvironmentId(useStore.getState());
    const states = store.snapshot();
    return nodes.map((node) =>
      mobileUpdateSource(node, {
        config: configs.get(node.environmentId) ?? null,
        shellCurrent: shellCurrent[node.environmentId] === true,
        nodeUpdate: states.get(node.environmentId) ?? null,
      }),
    );
  };
  const mayMutate = (environmentId: EnvironmentId) =>
    environments().some((entry) => entry.environmentId === environmentId && entry.canMutate);
  const inputs = () =>
    assembleUpdateEverythingInputs({
      environments: environments(),
      activity: collectInterruptibleTurnsByEnvironment(
        selectSidebarThreadsAcrossEnvironments(useStore.getState()),
      ),
      primaryEnvironmentId: null,
      isElectron: false,
    });

  const wiring = createNodeUpdateWiring(store, {
    listConnections: () => supervisor.list(),
    // Any role may follow a machine's update stream; the machine checks every call.
    canFollow: (environmentId) =>
      getEnvironmentServerConfigsSnapshot().get(environmentId)?.environment?.capabilities
        ?.nodeSelfUpdate === true,
    subscriptions: [
      (listener) => supervisor.subscribe(listener),
      subscribeEnvironmentServerConfigs,
    ],
  });

  /** Why the last run stopped before it had a result. */
  const stopped = createCell<string | null>(null);
  const runner = createUpdateEverythingRunner({
    readInputs: () => ({ environments: inputs(), localApp: null }),
    io: {
      updateProvider: async (environmentId, { provider, instanceId }) => {
        const client = supervisor.read(environmentId)?.client;
        if (!client) throw new Error("This machine is not connected.");
        return client.server.updateProvider({ provider, instanceId });
      },
      updateNode: (environmentId, input) => store.update(environmentId, input),
      waitForNodeOutcome: (environmentId, input) => store.waitForOutcome(environmentId, input),
      nodeUpdates: store,
      isStillAllowed: (environmentId) =>
        supervisor.read(environmentId) !== null && mayMutate(environmentId),
      installThisApp: async () => false,
      newRequestId: options.randomUUID,
    },
    // The page says how it ended; nothing pops up over another screen. A result it can read
    // from the run; that there is none, only from here.
    showResult: ({ title, description }) => {
      if (runner.getSnapshot().result === null) {
        stopped.write([title, description].filter(Boolean).join("\n"));
      }
    },
    checkAll: async () => {
      const checks: Array<Promise<unknown>> = [];
      for (const environmentId of wiring.attachedEnvironmentIds()) {
        if (mayMutate(environmentId)) checks.push(store.check(environmentId));
      }
      for (const { environmentId, live, canMutate } of environments()) {
        const client = live && canMutate ? supervisor.read(environmentId)?.client : undefined;
        if (client) checks.push(Promise.resolve().then(() => client.server.refreshProviders({})));
      }
      await Promise.allSettled(checks.map(settleWithin));
    },
  });

  /** What would run now, worked out anew only after something it reads has changed. */
  let plan: ReturnType<typeof buildUpdateEverythingPlan> | null = null;

  return {
    runner,
    stopped: stopped.read,
    start: (startOptions?: UpdateEverythingStartOptions) => {
      stopped.write(null);
      runner.start(startOptions);
    },
    dismiss: () => {
      stopped.write(null);
      runner.dismissRun();
    },
    plan: () => plan ?? buildUpdateEverythingPlan({ environments: inputs(), localApp: null }),
    /** Follows the machines' update states while somebody looks, or a run needs them. */
    subscribe: (changed: () => void): (() => void) => {
      const stopWiring = wiring.start();
      const readPlan = () => {
        plan = buildUpdateEverythingPlan({ environments: inputs(), localApp: null });
      };
      const refresh = () => {
        readPlan();
        changed();
      };
      readPlan();
      let turns = turnsKey();
      const stop = subscribeAll(
        [
          machines.subscribe,
          store.subscribe,
          stopped.subscribe,
          // The threads store changes with every streamed word; only running chats matter here.
          (listener) =>
            useStore.subscribe(() => {
              const next = turnsKey();
              if (next === turns) return;
              turns = next;
              listener();
            }),
        ],
        refresh,
      );
      const stopRunner = runner.subscribe(refresh);
      return () => {
        stop();
        stopRunner();
        plan = null;
        if (!runner.getSnapshot().running) {
          stopWiring();
          return;
        }
        const stopWaiting = runner.subscribe(() => {
          if (runner.getSnapshot().running) return;
          stopWaiting();
          stopWiring();
        });
      };
    },
  };
}

const turnsKey = () => {
  const state = useStore.getState();
  const running = collectInterruptibleTurnsByEnvironment(
    selectSidebarThreadsAcrossEnvironments(state),
  );
  return JSON.stringify([
    [...running].map(([id, { runningChatCount, busyProviderInstanceIds }]) => [
      id,
      runningChatCount,
      busyProviderInstanceIds,
    ]),
    selectShellCurrentByEnvironmentId(state),
  ]);
};
