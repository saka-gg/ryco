import { CodexResetCredits } from "./CodexResetCredits";
import type { EnvironmentId } from "@ryco/contracts";
import { useEffect, useMemo, useState } from "react";
import { AppState, View } from "react-native";
import {
  describeProviderLimits,
  LIMIT_CREDITS_LABEL,
  nextLimitResetDelay,
  POOLED_LIMITS_NOTE,
  POOLED_LIMITS_TITLE,
  type LimitsPanelPresentation,
  type LimitWindowPresentation,
} from "@ryco/mobile-core/features/usage/model/limitsPresentation";
import {
  deriveProviderLimitsView,
  type ProviderLimitsNode,
} from "@ryco/mobile-core/features/usage/model/providerLimitsModel";
import { AppText as Text } from "../../../components/AppText";
import { ProviderIcon } from "../../../components/ProviderIcon";
import { Note, Panel, Row } from "./StatisticsParts";

const LEVEL_COLORS = { low: "#ef4444", medium: "#f59e0b", high: "#22c55e" } as const;

function LimitWindow({ window }: { window: LimitWindowPresentation }) {
  return (
    <View className="gap-2">
      <Row label={window.label} value={window.value} />
      {window.remaining !== null ? (
        <View className="h-1.5 overflow-hidden rounded-full bg-card-alt">
          <View
            style={{
              width: `${window.remaining}%`,
              height: 6,
              borderRadius: 3,
              backgroundColor: LEVEL_COLORS[window.level],
            }}
          />
        </View>
      ) : null}
      {window.notes.map((note) => (
        <Note key={note}>{note}</Note>
      ))}
    </View>
  );
}

/** One account or instance: icon, plan or status, devices, last check or read, then its limits. */
function LimitsPanel({
  panel,
  canRedeem,
  onRefresh,
}: {
  panel: LimitsPanelPresentation;
  canRedeem: (environmentId: EnvironmentId) => boolean;
  onRefresh: (() => void) | undefined;
}) {
  return (
    <Panel title={panel.title}>
      <View className="flex-row items-center gap-3">
        <ProviderIcon provider={panel.driver} size={22} />
        <View className="flex-1">
          <Text className="text-sm text-foreground-secondary">{panel.detail}</Text>
          <Note>{panel.checked}</Note>
        </View>
      </View>
      {panel.resetCredits.map((place) => (
        <View key={`${place.environmentId}\n${place.instanceId}`} className="gap-2">
          {place.heading === null ? null : <Note>{place.heading}</Note>}
          <CodexResetCredits
            environmentId={place.environmentId}
            instanceId={place.instanceId}
            onRefresh={onRefresh}
            allowed={canRedeem(place.environmentId) && place.isAuthenticated}
          />
        </View>
      ))}
      {panel.windows.map((window) => (
        <LimitWindow key={window.id} window={window} />
      ))}
      {panel.notes.map((note) => (
        <Note key={note}>{note}</Note>
      ))}
      {panel.credits === null ? null : <Row label={LIMIT_CREDITS_LABEL} value={panel.credits} />}
      {panel.reached === null ? null : <Note>{panel.reached}</Note>}
    </Panel>
  );
}

/**
 * Provider limits across devices, through the same shared selectors as the web Limits page: each
 * direct account once and every account a CLIProxyAPI hub pools, grouped by provider.
 */
export function ProviderLimits({
  nodes,
  canRedeem,
  onRefresh,
}: {
  nodes: readonly ProviderLimitsNode[];
  canRedeem: (environmentId: EnvironmentId) => boolean;
  onRefresh?: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  // Read the clock again as soon as a snapshot changes, so a live push never looks future-dated
  // to pace and a hub's cooldown is judged against the time it answered.
  useEffect(() => {
    if (nodes.length === 0) return;
    const timer = setTimeout(() => setNow(Date.now()), 0);
    return () => clearTimeout(timer);
  }, [nodes]);
  const view = useMemo(() => deriveProviderLimitsView(nodes, now), [nodes, now]);
  // One wakeup at the next reset, plus foreground recovery. No provider polling.
  useEffect(() => {
    const update = () => setNow(Date.now());
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") update();
    });
    const delay = nextLimitResetDelay(view.windows, now, Date.now());
    const timer = delay === null ? undefined : setTimeout(update, delay);
    return () => {
      subscription.remove();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [view, now]);

  const limits = describeProviderLimits(view, nodes.length, now);
  return (
    <View className="gap-4">
      <Note>{limits.intro}</Note>
      {limits.notices.map((notice) => (
        <Panel key={notice.key} title={notice.title}>
          <Note>{notice.message}</Note>
        </Panel>
      ))}
      {limits.empty === null ? null : <Note>{limits.empty}</Note>}
      {limits.groups.map((group) => (
        <View key={group.id} className="gap-3">
          <Text className="text-lg font-ryco-bold text-foreground">{group.label}</Text>
          {group.pooled.length > 0 ? (
            <Panel title={POOLED_LIMITS_TITLE}>
              {group.pooled.map((window) => (
                <View key={window.id} className="gap-1">
                  <Row label={window.label} value={window.value} />
                  {window.reset === null ? null : <Note>{window.reset}</Note>}
                </View>
              ))}
              <Note>{POOLED_LIMITS_NOTE}</Note>
            </Panel>
          ) : null}
          {group.panels.map((panel) => (
            <LimitsPanel key={panel.id} panel={panel} canRedeem={canRedeem} onRefresh={onRefresh} />
          ))}
          {group.notes.map((note) => (
            <Note key={note}>{note}</Note>
          ))}
        </View>
      ))}
      {limits.notes.map((note) => (
        <Note key={note}>{note}</Note>
      ))}
    </View>
  );
}
