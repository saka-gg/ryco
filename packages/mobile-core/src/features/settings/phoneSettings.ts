import { i18n } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import {
  getEnvironmentServerConfigsSnapshot,
  patchEnvironmentServerSettings,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import { createAutoSettleRuleHandOver } from "@ryco/client-runtime/state/settings";
import type { NodeSettingsTarget } from "@ryco/client-runtime/state/settings/nodeSettingsTargets";
import { useStore } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ServerConfig } from "@ryco/contracts";
import type { ServerSettingsPatch } from "@ryco/contracts/settings";
import { resolveAutoSettleAfterDays } from "@ryco/shared/threadSettlement";

import { createCell, createShared, derived, subscribeAll } from "../../bridge/source.ts";
import { createEnvironmentApis } from "../../connection/environmentApis.ts";
import { startMobileI18n } from "../../i18n/mobileI18n.ts";
import type { PhoneCore } from "../../runtime.ts";
import { homeEnvironmentsSource } from "../chats/homeEnvironments.ts";
import type { InboxEnvironment } from "../chats/model/inboxModel.ts";
import { createCrashLog } from "./crashLog.ts";
import { homeNodeSettingsTargets } from "./model/nodeSettingsTargets.ts";
import { runSettingsSharingInForeground } from "./model/settingsSharingForeground.ts";
import { createSharedSettings } from "./sharedSettings.ts";
import { createSharingMode } from "./sharingMode.ts";
import { createPhoneUpdates } from "./updates.ts";

export interface DeviceVoice {
  readonly id: string;
  readonly name: string;
  readonly language: string;
  readonly quality: "default" | "enhanced" | "premium";
}

/** The machines as the settings screens see them. */
export interface SettingsMachines {
  readonly nodes: ReadonlyArray<InboxEnvironment>;
  readonly configs: ReadonlyMap<EnvironmentId, ServerConfig>;
  /** Every machine as a place a setting is written to: a shared one is stamped against all. */
  readonly targets: ReadonlyArray<NodeSettingsTarget>;
}

/** Everything behind the settings screens that outlives them, one per core. */
export function createPhoneSettings(
  core: Pick<PhoneCore, "hub" | "platform" | "preferences" | "registry">,
) {
  const { appLifecycle, kv } = core.platform;
  const { preferences } = core;
  const { supervisor } = core.registry.driver;

  const languages = createCell<ReadonlyArray<string>>([]);
  const voices = createCell<ReadonlyArray<DeviceVoice>>([]);
  const sharingMode = createSharingMode(preferences);
  const crashLog = createCrashLog(core.platform.crashLog);

  /** Writes to one machine over its own connection, and shows what it answered. */
  const writeMachine = async (
    environmentId: EnvironmentId,
    patch: ServerSettingsPatch,
  ): Promise<void> => {
    const client = supervisor.read(environmentId)?.client;
    if (client === undefined) {
      const t = i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);
      throw new Error(t("change.notConnected"));
    }
    patchEnvironmentServerSettings(environmentId, await client.server.updateSettings(patch));
  };

  const apis = createEnvironmentApis(supervisor);
  const environments = homeEnvironmentsSource(core);
  const machinesOf = derived(
    (input: Pick<SettingsMachines, "configs" | "nodes">): SettingsMachines => ({
      ...input,
      targets: homeNodeSettingsTargets({ ...input, write: writeMachine }),
    }),
  );
  const readMachines = (): SettingsMachines =>
    machinesOf({ nodes: environments.read(), configs: getEnvironmentServerConfigsSnapshot() });
  const machines = {
    read: readMachines,
    /** Hears of changed machines only: the threads store changes with every streamed word. */
    subscribe: createShared((changed: () => void) => {
      let shown = readMachines();
      return subscribeAll(
        [
          environments.subscribe,
          subscribeEnvironmentServerConfigs,
          (listener) => useStore.subscribe(listener),
        ],
        () => {
          const next = readMachines();
          if (next === shown) return;
          shown = next;
          changed();
        },
      );
    }),
  };

  const updates = createPhoneUpdates({
    supervisor,
    machines,
    randomUUID: core.platform.randomUUID,
  });

  const shared = createSharedSettings({
    kv,
    generateId: core.platform.randomUUID,
    readTargets: () => machines.read().targets,
    subscribeTargets: machines.subscribe,
  });

  /**
   * Hands this phone's own auto-settle rule to each machine that keeps the rule but has none yet,
   * once while it stays ready, when this phone owns it (`createAutoSettleRuleHandOver`).
   */
  const startAutoSettleHandOver = () => {
    const handOver = createAutoSettleRuleHandOver(writeMachine);
    const run = () => {
      const rule = resolveAutoSettleAfterDays(
        preferences.getPreferencesSnapshot().sidebarAutoSettleAfterDays,
      );
      const { nodes, configs } = machines.read();
      handOver.run(
        nodes.map(({ environmentId, mutationReady, role }) => ({
          environmentId,
          mutationReady: mutationReady ?? false,
          role,
          config: configs.get(environmentId) ?? null,
        })),
        rule,
      );
    };
    run();
    return subscribeAll([machines.subscribe, preferences.subscribePreferences], run);
  };

  return {
    languages: languages.read,
    voices,
    sharingMode,
    crashLog,
    machines,
    writeMachine,
    updates,
    clientOf: (environmentId: EnvironmentId) => supervisor.read(environmentId)?.client ?? null,
    apiOf: apis.read,
    /** Connections that came or went. */
    subscribeConnections: (listener: () => void) => supervisor.subscribe(listener),
    sharedSettings: shared.runtime,
    reportDevice: (device: {
      readonly languages: ReadonlyArray<string>;
      readonly isScreenCaptured: boolean;
    }) => {
      languages.write(device.languages);
      sharingMode.setCaptured(device.isScreenCaptured);
    },
    start: (): (() => void) => {
      void shared.load();
      const stops = [
        startMobileI18n({
          runtime: i18n,
          deviceLanguages: languages.read,
          languagePreference: () => preferences.getPreferencesSnapshot().language,
          subscribePreferences: preferences.subscribePreferences,
          // The host reports them again whenever they may have changed.
          subscribeAppInFront: (listener) => languages.subscribe(() => listener(true)),
        }),
        runSettingsSharingInForeground(
          {
            isForeground: appLifecycle.isForeground,
            subscribe: (listener) =>
              appLifecycle.subscribe((event) => {
                if (event === "foreground") {
                  void shared.load();
                  listener(true);
                } else if (event === "background") listener(false);
              }),
          },
          shared.runtime.start,
        ),
        startAutoSettleHandOver(),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
  };
}

export type PhoneSettings = ReturnType<typeof createPhoneSettings>;
