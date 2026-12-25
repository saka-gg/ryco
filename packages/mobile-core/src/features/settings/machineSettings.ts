import { i18n } from "@ryco/client-runtime/i18n";
import { mobileMachineMessages } from "@ryco/client-runtime/i18n/messages/mobileMachine";
import type { ServerConfig } from "@ryco/contracts";
import { EnvironmentId } from "@ryco/contracts/base-schemas";
import type { ServerSettingsPatch } from "@ryco/contracts/settings";
import type {
  ShareableServerSettingKey,
  ShareableSettingValue,
} from "@ryco/shared/settingsSharing";

import {
  canChangeNodeSettings,
  nodeConnected,
  nodeSettingsReadOnlyReason,
} from "./model/nodeSettingsTargets.ts";
import { saveNodeSharedSetting } from "./model/sharedSettingEdits.ts";
import {
  noteRow,
  plainRow,
  type PageReference,
  type PageSection,
  type PageValue,
  type SettingsCore,
} from "./page.ts";

export const machineText = () => i18n.translator(i18n.getSnapshot(), mobileMachineMessages);

/**
 * One machine for its settings pages: its last known config, whether this phone may change it
 * (the machine's own owner rule, `canChangeNodeSettings`), and writes over its connection.
 */
export function machineSettings({ settings }: Pick<SettingsCore, "settings">, page: PageReference) {
  const environmentId = EnvironmentId.make(page.environmentId ?? "");
  const read = () => {
    const { nodes, configs } = settings.machines.read();
    const node = nodes.find((candidate) => candidate.environmentId === environmentId) ?? null;
    const t = machineText();
    return {
      node,
      label: node?.label ?? t("machine.fallbackLabel"),
      config: configs.get(environmentId) ?? null,
      connected: node !== null && nodeConnected(node),
      editable: node !== null && canChangeNodeSettings(node),
      readOnlyReason:
        node === null ? t("machine.noLongerPaired") : nodeSettingsReadOnlyReason(node),
    };
  };
  const requireEditable = () => {
    const { editable, readOnlyReason } = read();
    if (!editable) throw new Error(readOnlyReason ?? machineText()("machine.saveFailed"));
  };
  return {
    environmentId,
    read,
    subscribe: settings.machines.subscribe,
    /** Writes the machine's own settings. Shared ones go through `writeShared`. */
    write: async (patch: ServerSettingsPatch): Promise<void> => {
      requireEditable();
      await settings.writeMachine(environmentId, patch);
    },
    /** Saves this machine's value of a shared setting (docs/shared-device-settings.md). */
    writeShared: async <K extends ShareableServerSettingKey>(
      key: K,
      value: ShareableSettingValue<K>,
    ): Promise<void> => {
      requireEditable();
      await saveNodeSharedSetting({
        runtime: settings.sharedSettings,
        targets: settings.machines.read().targets,
        environmentId,
        key,
        value,
      });
    },
  };
}

export type MachineSettings = ReturnType<typeof machineSettings>;
type MachineReading = ReturnType<MachineSettings["read"]>;

/**
 * A machine's page: its sections once its settings are known, also while it is away, with why
 * nothing can be changed; before that, what it waits for.
 */
export function machinePageValue(
  title: string,
  machine: MachineReading,
  sections: (config: ServerConfig) => ReadonlyArray<PageSection>,
  notConnectedDetail?: string,
): PageValue {
  const t = machineText();
  const { config, connected, readOnlyReason } = machine;
  if (config === null) {
    return connected
      ? { title, loading: t("machine.loading"), sections: [] }
      : {
          title,
          sections: [
            {
              id: "away",
              rows: [
                plainRow({
                  id: "not-connected",
                  symbol: "wifi.slash",
                  label: t("machine.notConnected"),
                  detail: notConnectedDetail ?? t("machine.notConnectedDetail"),
                }),
              ],
            },
          ],
        };
  }
  return {
    title,
    sections: [
      ...(readOnlyReason === null
        ? []
        : [{ id: "read-only", rows: [noteRow("read-only", readOnlyReason)] }]),
      ...sections(config),
    ],
  };
}
