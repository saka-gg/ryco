import { resolveAutoSettleAfterDays } from "@ryco/shared/threadSettlement";
import type { EnvironmentId } from "@ryco/contracts";
import {
  SIDEBAR_AUTO_SETTLE_DAY_OPTIONS,
  type SidebarAutoSettleAfterDays,
} from "@ryco/contracts/settings";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ScrollView } from "react-native";
import type { Translator } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import { settingsInboxMessages } from "@ryco/client-runtime/i18n/messages/settingsInbox";

import { useTranslation } from "../../i18n";
import { updateEnvironmentServerSettings } from "../../connection/environmentApi";
import {
  getCachedHubNodeRoster,
  subscribeCachedHubNodeRoster,
} from "@ryco/mobile-core/hostedHub/nodeRoster";
import { useMobileHostedConnectionsStore } from "../../hostedHub/state";
import { useConnectionRegistry } from "../../providers/ConnectionRegistryProvider";
import { useWsConnectionStatusesForEnvironments } from "../../rpc/wsConnectionState";
import { useEnvironmentServerConfigs } from "../../state/environmentServerConfigs";
import { updatePreferences, usePreferences } from "../../state/preferencesStore";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";
import { useSavedEnvironments } from "../connection/useConnectionController";
import {
  autoSettleRuleModelNote,
  buildAutoSettleRuleModel,
  changeAutoSettleRuleModel,
} from "@ryco/mobile-core/features/settings/model/autoSettleRuleModel";
import { buildNodeSettingsTargets } from "@ryco/mobile-core/features/settings/model/nodeSettingsTargets";
import { mobileSettingsSharing } from "./sharing/mobileSettingsSharing";
import {
  saveNodeSharedSetting,
  applySharedSettingToAllNodes,
} from "@ryco/mobile-core/features/settings/model/sharedSettingEdits";

type InboxTranslator = Translator<typeof settingsInboxMessages.source>;

function errorMessage(error: unknown, t: InboxTranslator): string {
  return error instanceof Error ? error.message : t("autoSettle.unexpectedError");
}

function autoSettleLabel(value: SidebarAutoSettleAfterDays, t: InboxTranslator): string {
  return value === null ? t("autoSettle.off") : t("autoSettle.afterDays", { count: value });
}

export function SettingsInboxRouteScreen() {
  const tInbox = useTranslation(settingsInboxMessages);
  const t = useTranslation(mobileSettingsMessages);
  const { driver } = useConnectionRegistry();
  const [connections, setConnections] = useState(() => driver.supervisor.list());
  const configs = useEnvironmentServerConfigs();
  const preferences = usePreferences();
  const [ruleEnvironmentId, setRuleEnvironmentId] = useState<EnvironmentId | null>(null);
  const [ruleStatus, setRuleStatus] = useState<string | null>(null);
  const [ruleBusy, setRuleBusy] = useState(false);
  const { rows: savedRows } = useSavedEnvironments();
  const hostedNodes = useMobileHostedConnectionsStore((state) => state.selectedNodes);
  const rosterNodes = useSyncExternalStore(subscribeCachedHubNodeRoster, getCachedHubNodeRoster);

  useEffect(
    () =>
      driver.supervisor.subscribe(() => {
        setConnections(driver.supervisor.list());
      }),
    [driver],
  );

  // Each connected environment's own socket, subscribed: a status read in render
  // is cached by React Compiler and never sees the socket reopen or drop. Only
  // environments with a live connection are listed, so any other reads as not
  // connected.
  const statuses = useWsConnectionStatusesForEnvironments(
    connections.map((connection) => connection.environmentId),
  );

  const deviceAutoSettleAfterDays = resolveAutoSettleAfterDays(
    preferences.sidebarAutoSettleAfterDays,
  );

  // Each node keeps its own auto-settle rule; settings write it to the node.
  const nodeLabels = useMemo(() => {
    const labels = new Map<EnvironmentId, string>();
    for (const node of rosterNodes) labels.set(node.environmentId, node.label);
    for (const row of savedRows) labels.set(row.record.environmentId, row.record.label);
    for (const node of hostedNodes) labels.set(node.environmentId, node.label);
    return labels;
  }, [hostedNodes, rosterNodes, savedRows]);
  const isNodeOwner = (environmentId: EnvironmentId) =>
    hostedNodes.find((node) => node.environmentId === environmentId)?.effectiveRole === "owner" ||
    savedRows.find((row) => row.record.environmentId === environmentId)?.runtime.role === "owner";
  const isNodeConnected = (environmentId: EnvironmentId) =>
    statuses.get(environmentId)?.phase === "connected";
  const ruleModel = buildAutoSettleRuleModel({
    configs,
    labelOf: (environmentId, config) => nodeLabels.get(environmentId) ?? config.environment.label,
    isOwner: isNodeOwner,
    isConnected: isNodeConnected,
    selectedEnvironmentId: ruleEnvironmentId,
    deviceValue: deviceAutoSettleAfterDays,
  });
  const editingRuleNode = ruleModel.editing;
  // Every node, as a write target: the rule is a shared setting, stamped against all of them.
  const ruleTargets = buildNodeSettingsTargets({
    environmentIds: [...nodeLabels.keys(), ...configs.keys()],
    configs,
    labelOf: (environmentId) =>
      nodeLabels.get(environmentId) ??
      configs.get(environmentId)?.environment.label ??
      environmentId,
    isOwner: isNodeOwner,
    isConnected: isNodeConnected,
    write: updateEnvironmentServerSettings,
  });

  const setAutoSettleRule = (value: SidebarAutoSettleAfterDays) => {
    setRuleStatus(null);
    // Only a write to the node waits; this device's own rule changes at once.
    const writesNode = editingRuleNode !== null;
    if (writesNode) setRuleBusy(true);
    void changeAutoSettleRuleModel(ruleModel, value, {
      writeNode: (environmentId, next) =>
        saveNodeSharedSetting({
          runtime: mobileSettingsSharing,
          targets: ruleTargets,
          environmentId,
          key: "threadAutoSettleAfterDays",
          value: next,
        }),
      writeDevice: (sidebarAutoSettleAfterDays) =>
        updatePreferences({ sidebarAutoSettleAfterDays }),
    })
      .catch((error: unknown) =>
        setRuleStatus(
          t("inbox.machineError", {
            machine: editingRuleNode?.label ?? t("inbox.machine"),
            error: errorMessage(error, tInbox),
          }),
        ),
      )
      .finally(() => {
        if (writesNode) setRuleBusy(false);
      });
  };

  // One shared write: every node this device may change takes it now, the rest on reconnect.
  const applyRuleToAllNodes = () => {
    setRuleBusy(true);
    setRuleStatus(null);
    void applySharedSettingToAllNodes({
      runtime: mobileSettingsSharing,
      targets: ruleTargets,
      key: "threadAutoSettleAfterDays",
      value: ruleModel.value,
    })
      .then(setRuleStatus, (error: unknown) => setRuleStatus(errorMessage(error, tInbox)))
      .finally(() => setRuleBusy(false));
  };

  const ruleNote = autoSettleRuleModelNote(ruleModel, tInbox);
  const autoSettleDetail =
    ruleNote === null
      ? tInbox("autoSettle.description")
      : tInbox("autoSettle.withNote", {
          description: tInbox("autoSettle.description"),
          note: ruleNote,
        });
  const knownNodeCount = new Set<EnvironmentId>([...nodeLabels.keys(), ...configs.keys()]).size;
  const autoSettleOptionsDisabled =
    ruleBusy || (editingRuleNode !== null && !editingRuleNode.editable);

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1 bg-screen"
      contentContainerStyle={{ paddingTop: 4, paddingBottom: 40 }}
    >
      {ruleModel.nodes.length > 1 ? (
        <SettingsSection title={t("inbox.byMachine")}>
          {ruleModel.nodes.map((node, index) => (
            <SettingsRow
              key={node.environmentId}
              first={index === 0}
              label={node.label}
              detail={autoSettleLabel(node.value, tInbox)}
              value={
                node.environmentId === editingRuleNode?.environmentId
                  ? t("inbox.editing")
                  : undefined
              }
              onPress={() => {
                setRuleStatus(null);
                setRuleEnvironmentId(node.environmentId);
              }}
            />
          ))}
        </SettingsSection>
      ) : null}

      <SettingsSection title={tInbox("autoSettle.title")}>
        <SettingsRow
          first
          label={tInbox("autoSettle.off")}
          detail={autoSettleDetail}
          value={ruleModel.value === null ? t("row.selected") : undefined}
          disabled={autoSettleOptionsDisabled}
          onPress={() => setAutoSettleRule(null)}
        />
        {SIDEBAR_AUTO_SETTLE_DAY_OPTIONS.map((days) => (
          <SettingsRow
            key={days}
            label={autoSettleLabel(days, tInbox)}
            value={ruleModel.value === days ? t("row.selected") : undefined}
            disabled={autoSettleOptionsDisabled}
            onPress={() => setAutoSettleRule(days)}
          />
        ))}
        {knownNodeCount > 1 || ruleStatus !== null ? (
          <SettingsRow
            label={t("inbox.applyAll")}
            detail={ruleStatus ?? t("inbox.applyAllDetail")}
            value={ruleBusy ? t("inbox.applying") : undefined}
            disabled={ruleBusy}
            onPress={applyRuleToAllNodes}
          />
        ) : null}
      </SettingsSection>
    </ScrollView>
  );
}
