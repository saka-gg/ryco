import { MenuView } from "@react-native-menu/menu";
import {
  isWorkGroupDone,
  workGroupCounts,
  workGroupPlacesLabel,
  workGroupStatusLabel,
} from "@ryco/client-runtime/state/threads";
import { memo } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { SymbolView } from "../../components/AppSymbol";
import { DeviceIcon } from "../../components/DeviceIcon";
import { relativeTime } from "@ryco/mobile-core/model/relativeTime";
import { useThemeColor } from "../../lib/useThemeColor";
import type { InboxGroupMember } from "@ryco/mobile-core/features/chats/model/inboxListModel";
import type {
  InboxThreadRow,
  InboxWorkGroup,
} from "@ryco/mobile-core/features/chats/model/inboxModel";
import { statusDotClassName, statusTextClassName } from "./InboxThreadRow";
import { buildWorkGroupMenuActions, type WorkGroupMenuAction } from "./inboxWorkGroupActions";

/** A work group's line in Chats: its title, how much is finished, and where it runs. */
export function InboxWorkGroupHeader(props: {
  readonly group: InboxWorkGroup;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onAction: (action: WorkGroupMenuAction) => void;
}) {
  const { group } = props;
  const iconColor = useThemeColor("--color-icon-subtle") as string;
  const status = workGroupStatusLabel(group);
  const progress = `${group.finished} / ${group.total}`;
  const places = workGroupPlacesLabel(group, { nameMachine: true });
  const age = relativeTime(group.runningSince ?? group.updatedAt);
  const quiet = group.state === "idle";
  return (
    <View className="mx-4 mb-2">
      <MenuView
        shouldOpenOnLongPress
        // The details web shows on hover.
        title={workGroupCounts(group.rows, group, (row) => row.statusLabel).join(" · ")}
        actions={buildWorkGroupMenuActions(group)}
        onPressAction={({ nativeEvent }) =>
          props.onAction(nativeEvent.event as WorkGroupMenuAction)
        }
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${group.title}, ${status}, ${group.finished} of ${group.total} finished, ${places}`}
          accessibilityHint={props.expanded ? "Hides its threads" : "Shows its threads"}
          accessibilityState={{ expanded: props.expanded }}
          onPress={props.onToggle}
          className="gap-1 rounded-2xl bg-card px-3.5 py-3 active:bg-card-alt"
        >
          <View className="flex-row items-start gap-2">
            <View
              className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${statusDotClassName(
                isWorkGroupDone(group) ? "settled" : group.state,
              )}`}
            />
            <Text
              className="min-w-0 flex-1 font-ryco-bold text-[15px] leading-[20px] text-foreground"
              numberOfLines={2}
            >
              {group.title}
            </Text>
            <Text
              className="pt-0.5 text-xs text-foreground-muted"
              style={{ fontVariant: ["tabular-nums"] }}
            >
              {progress}
            </Text>
            <View className="pt-1">
              <SymbolView
                name={props.expanded ? "chevron.down" : "chevron.right"}
                size={11}
                tintColor={iconColor}
                type="monochrome"
              />
            </View>
          </View>
          <View className="flex-row items-center gap-1.5 pl-4">
            {quiet ? null : (
              <Text className={`text-xs font-ryco-medium ${statusTextClassName(group.state)}`}>
                {status}
              </Text>
            )}
            <Text className="min-w-0 flex-1 text-xs text-foreground-tertiary" numberOfLines={1}>
              {`${quiet ? "" : "· "}${places} · ${age}`}
            </Text>
          </View>
        </Pressable>
      </MenuView>
    </View>
  );
}

/**
 * One thread inside its open work group. Denser than the row that stands on its own: the group's
 * line already says what its threads share. Memoized like that row.
 */
export const InboxGroupMemberRow = memo(function InboxGroupMemberRow(props: {
  readonly row: InboxThreadRow;
  readonly linked: boolean;
  readonly namesProject: boolean;
  readonly namesMachine: boolean;
  readonly onPress: () => void;
  readonly onPressIn?: (() => void) | undefined;
}) {
  const { row } = props;
  const iconColor = useThemeColor("--color-icon-subtle") as string;
  const showStatus = row.state !== "idle" && row.state !== "settled";
  const project = props.namesProject ? row.projectLabel : null;
  const machine = props.namesMachine ? row.nodeLabel : null;
  const accessibilityLabel = [
    row.title,
    row.woke === true ? "Woke from snooze" : row.statusLabel,
    props.linked ? "Exchanges messages with other threads" : null,
    project,
    machine,
    row.followUpQueue?.title,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={props.onPress}
      onPressIn={props.onPressIn}
      className="min-h-11 justify-center gap-0.5 rounded-xl bg-card px-3 py-2 active:bg-card-alt"
    >
      <View className="flex-row items-center gap-2">
        <View className={`h-2 w-2 shrink-0 rounded-full ${statusDotClassName(row.state)}`} />
        <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={1}>
          {row.title}
        </Text>
        {props.linked ? (
          <SymbolView
            name="arrow.left.arrow.right"
            size={11}
            tintColor={iconColor}
            type="monochrome"
          />
        ) : null}
        <Text
          className="text-2xs text-foreground-tertiary"
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {relativeTime(row.updatedAt)}
        </Text>
      </View>
      {showStatus || project || machine ? (
        <View className="flex-row items-center gap-1.5 pl-4">
          {showStatus ? (
            <Text
              className={`shrink-0 text-2xs font-ryco-medium ${statusTextClassName(row.state)}`}
            >
              {row.statusLabel}
            </Text>
          ) : null}
          {project ? (
            <Text className="min-w-0 shrink text-2xs text-foreground-tertiary" numberOfLines={1}>
              {project}
            </Text>
          ) : null}
          {machine ? (
            <View className="min-w-0 shrink flex-row items-center gap-1">
              <DeviceIcon environmentId={row.environmentId} size={11} />
              <Text className="shrink text-2xs text-foreground-tertiary" numberOfLines={1}>
                {machine}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </Pressable>
  );
});
