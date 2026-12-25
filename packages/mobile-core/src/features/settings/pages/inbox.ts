import { i18n, type Translator } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import { settingsInboxMessages } from "@ryco/client-runtime/i18n/messages/settingsInbox";
import type { EnvironmentId } from "@ryco/contracts";
import {
  SIDEBAR_AUTO_SETTLE_DAY_OPTIONS,
  type SidebarAutoSettleAfterDays,
} from "@ryco/contracts/settings";
import { resolveAutoSettleAfterDays } from "@ryco/shared/threadSettlement";

import { createCell, subscribeAll } from "../../../bridge/source.ts";
import {
  autoSettleRuleModelNote,
  buildAutoSettleRuleModel,
  changeAutoSettleRuleModel,
  type AutoSettleRuleModel,
} from "../model/autoSettleRuleModel.ts";
import { nodeConnected, nodeSettingsRoleAllows } from "../model/nodeSettingsTargets.ts";
import {
  applySharedSettingToAllNodes,
  saveNodeSharedSetting,
} from "../model/sharedSettingEdits.ts";
import { buttonRow, choiceRow, type SettingsCore, type SettingsPage } from "../page.ts";

const KEY = "threadAutoSettleAfterDays";

type InboxTranslator = Translator<typeof settingsInboxMessages.source>;

const ruleLabel = (value: SidebarAutoSettleAfterDays, t: InboxTranslator) =>
  value === null ? t("autoSettle.off") : t("autoSettle.afterDays", { count: value });

/** When finished chats settle by themselves: each machine's own rule, else this phone's. */
export function inboxPage({ preferences, settings }: SettingsCore): SettingsPage {
  const state = createCell<{
    readonly editing: EnvironmentId | null;
    readonly status: string | null;
    readonly isBusy: boolean;
  }>({ editing: null, status: null, isBusy: false });
  const update = (patch: Partial<ReturnType<typeof state.read>>) =>
    state.write({ ...state.read(), ...patch });

  const messages = () => {
    const snapshot = i18n.getSnapshot();
    return {
      t: i18n.translator(snapshot, mobileSettingsMessages),
      tInbox: i18n.translator(snapshot, settingsInboxMessages),
    };
  };
  const errorText = (error: unknown) =>
    error instanceof Error ? error.message : messages().tInbox("autoSettle.unexpectedError");

  const readRule = (): AutoSettleRuleModel => {
    const { nodes, configs } = settings.machines.read();
    const nodeOf = new Map(nodes.map((node) => [node.environmentId, node]));
    return buildAutoSettleRuleModel({
      configs,
      labelOf: (environmentId, config) =>
        nodeOf.get(environmentId)?.label ?? config.environment.label,
      isOwner: (environmentId) => {
        const node = nodeOf.get(environmentId);
        return node !== undefined && nodeSettingsRoleAllows(node.role);
      },
      isConnected: (environmentId) => {
        const node = nodeOf.get(environmentId);
        return node !== undefined && nodeConnected(node);
      },
      selectedEnvironmentId: state.read().editing,
      deviceValue: resolveAutoSettleAfterDays(
        preferences.getPreferencesSnapshot().sidebarAutoSettleAfterDays,
      ),
    });
  };

  const setRule = async (value: SidebarAutoSettleAfterDays) => {
    const rule = readRule();
    // Only a machine keeps one waiting; this phone's own rule changes at once.
    update({ status: null, isBusy: rule.editing !== null });
    try {
      await changeAutoSettleRuleModel(rule, value, {
        writeNode: (environmentId, next) =>
          saveNodeSharedSetting({
            runtime: settings.sharedSettings,
            targets: settings.machines.read().targets,
            environmentId,
            key: KEY,
            value: next,
          }),
        writeDevice: (sidebarAutoSettleAfterDays) =>
          preferences.updatePreferences({ sidebarAutoSettleAfterDays }),
      });
    } catch (error) {
      const { t } = messages();
      update({
        status: t("inbox.machineError", {
          machine: rule.editing?.label ?? t("inbox.machine"),
          error: errorText(error),
        }),
      });
    } finally {
      update({ isBusy: false });
    }
  };

  /** One shared write: every machine this phone may change takes it now, the rest on reconnect. */
  const applyToAll = async () => {
    const { value } = readRule();
    update({ status: null, isBusy: true });
    const status = await applySharedSettingToAllNodes({
      runtime: settings.sharedSettings,
      targets: settings.machines.read().targets,
      key: KEY,
      value,
    }).catch(errorText);
    update({ status, isBusy: false });
  };

  return {
    read: () => {
      const { t, tInbox } = messages();
      const { status, isBusy } = state.read();
      const rule = readRule();
      const { nodes, editing } = rule;
      const note = autoSettleRuleModelNote(rule, tInbox);
      const description = tInbox("autoSettle.description");
      const isEnabled = !isBusy && (editing === null || editing.editable);
      const machines = settings.machines.read();
      const known = new Set([
        ...machines.nodes.map((node) => node.environmentId),
        ...machines.configs.keys(),
      ]);
      return {
        title: t("list.chats"),
        sections: [
          ...(nodes.length > 1
            ? [
                {
                  id: "machines",
                  title: t("inbox.byMachine"),
                  rows: nodes.map((node) =>
                    choiceRow({
                      id: `machine.${node.environmentId}`,
                      label: node.label,
                      detail: ruleLabel(node.value, tInbox),
                      isSelected: node === editing,
                      value: node === editing ? t("inbox.editing") : null,
                      act: () => update({ editing: node.environmentId, status: null }),
                    }),
                  ),
                },
              ]
            : []),
          {
            id: "auto-settle",
            title: tInbox("autoSettle.title"),
            rows: [
              ...[null, ...SIDEBAR_AUTO_SETTLE_DAY_OPTIONS].map((days) =>
                choiceRow({
                  id: `days.${days ?? "never"}`,
                  label: ruleLabel(days, tInbox),
                  detail:
                    days !== null
                      ? null
                      : note === null
                        ? description
                        : tInbox("autoSettle.withNote", { description, note }),
                  isSelected: rule.value === days,
                  value: rule.value === days ? t("row.selected") : null,
                  isEnabled,
                  act: () => setRule(days),
                }),
              ),
              ...(known.size > 1 || status !== null
                ? [
                    buttonRow({
                      id: "apply-all",
                      label: t("inbox.applyAll"),
                      detail: status ?? t("inbox.applyAllDetail"),
                      value: isBusy ? t("inbox.applying") : null,
                      isEnabled: !isBusy,
                      act: applyToAll,
                    }),
                  ]
                : []),
            ],
          },
        ],
      };
    },
    subscribe: (changed) => subscribeAll([state.subscribe, settings.machines.subscribe], changed),
  };
}
