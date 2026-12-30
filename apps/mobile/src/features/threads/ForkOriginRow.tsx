import { useNavigation } from "@react-navigation/native";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { FORK_ORIGIN_COPY, type ForkOriginTimelineEntry } from "@ryco/client-runtime/state/session";
import {
  isKeptNameHiddenWhileSharing,
  selectSidebarThreadSummaryByRef,
  selectThreadAvailabilityByRef,
} from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, MessageId, ThreadId } from "@ryco/contracts";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { SymbolView } from "../../components/AppSymbol";
import { useEnvironmentApi } from "../../connection/useEnvironmentApi";
import { useThemeColor } from "../../lib/useThemeColor";
import { useSharingPrivacy } from "../../state/sharingMode";
import { useStore } from "../../state/threadsRuntime";
import {
  buildForkOriginRowModel,
  type ForkOriginRowModel,
  type ForkOriginTaskLine,
} from "@ryco/mobile-core/features/thread/model/forkOriginRowModel";

/**
 * The divider between a fork's inherited history and its own: where it came from, how its
 * provider continues and which files it works on. While the source is on this node the whole
 * divider is a link that opens it at the reply the fork ends at; once the source is known to be
 * gone it says so. A thread moved from another machine names that machine's Tasks it belongs to,
 * each with "Open task" while the phone is connected there.
 */
export function ForkOriginRow(props: {
  readonly environmentId: EnvironmentId;
  readonly marker: ForkOriginTimelineEntry;
  readonly onOpenSource: (threadId: ThreadId, messageId: MessageId | null) => void;
}) {
  // Unknown until the environment's shell snapshot arrives: a source this device has not heard
  // of yet is never called gone.
  const source = useStore((state) =>
    selectThreadAvailabilityByRef(
      state,
      scopeThreadRef(props.environmentId, props.marker.sourceThreadId),
    ),
  );
  // Sharing mode: a private source is neither named nor linked (docs/sharing-mode.md).
  const privacy = useSharingPrivacy();
  const sourceHidden = useStore((state) =>
    isKeptNameHiddenWhileSharing(
      selectSidebarThreadSummaryByRef(
        state,
        scopeThreadRef(props.environmentId, props.marker.sourceThreadId),
      ),
      privacy,
    ),
  );
  // A moved thread's Tasks open on the machine it came from, while the phone is connected there.
  const originApi = useEnvironmentApi(props.marker.origin?.sourceEnvironmentId ?? null);
  const model = buildForkOriginRowModel({
    marker: props.marker,
    source,
    originConnected: originApi !== undefined,
    privateSource: sourceHidden ? FORK_ORIGIN_COPY.privateSource : null,
  });
  const iconColor = String(useThemeColor("--color-icon-subtle"));
  const content = <ForkOriginContent model={model} iconColor={iconColor} />;
  const { sourceThreadId, sourceMessageId } = model;

  const divider = sourceThreadId ? (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={model.accessibilityLabel}
      onPress={() => props.onOpenSource(sourceThreadId, sourceMessageId)}
      className="my-3 px-4 active:opacity-70"
    >
      {content}
    </Pressable>
  ) : (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={model.accessibilityLabel}
      className="my-3 px-4"
    >
      {content}
    </View>
  );
  if (model.tasks.length === 0) return divider;
  // Outside the divider's own accessible element, so each "Open task" stays reachable.
  return (
    <View>
      {divider}
      <View className="-mt-2 mb-3 gap-1 px-4">
        {model.tasks.map((task) => (
          <ForkOriginTask key={task.taskId} task={task} />
        ))}
      </View>
    </View>
  );
}

function ForkOriginTask(props: { readonly task: ForkOriginTaskLine }) {
  const navigation = useNavigation();
  const { task } = props;
  const open = task.open;
  return (
    <View className="flex-row flex-wrap items-center justify-center gap-x-2">
      <Text className="text-center text-[10px] text-foreground-muted">{task.text}</Text>
      {open ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${FORK_ORIGIN_COPY.openTask}: ${task.text}`}
          hitSlop={8}
          onPress={() =>
            navigation.navigate("TaskDetail", {
              environmentId: open.environmentId,
              taskId: open.taskId,
            })
          }
          className="active:opacity-70"
        >
          <Text className="text-[10px] font-ryco-medium text-primary">
            {FORK_ORIGIN_COPY.openTask}
          </Text>
        </Pressable>
      ) : task.offline ? (
        <Text className="text-center text-[10px] text-foreground-tertiary">{task.offline}</Text>
      ) : null}
    </View>
  );
}

function ForkOriginContent(props: {
  readonly model: ForkOriginRowModel;
  readonly iconColor: string;
}) {
  const { model } = props;
  return (
    <View className="gap-1">
      <View className="flex-row items-center gap-2">
        <View className="h-px min-w-2 flex-1 bg-border" />
        <View className="max-w-[82%] flex-row items-center gap-1">
          <SymbolView
            name="arrow.triangle.branch"
            size={13}
            tintColor={props.iconColor}
            type="monochrome"
          />
          <Text
            className={`shrink text-[11px] font-ryco-medium ${
              model.sourceThreadId ? "text-primary" : "text-foreground-muted"
            }`}
            numberOfLines={2}
          >
            {model.headline}
          </Text>
        </View>
        <View className="h-px min-w-2 flex-1 bg-border" />
      </View>
      {model.sourceUnavailable ? (
        <Text className="text-center text-[10px] text-foreground-muted">
          {model.sourceUnavailable}
        </Text>
      ) : null}
      <Text className="text-center text-[10px] text-foreground-muted">{model.providerLine}</Text>
      <Text className="text-center text-[10px] text-foreground-muted">{model.checkoutLine}</Text>
      {model.notices.map((notice, index) => (
        <Text
          // The notices are immutable provenance and may repeat; position is stable.
          // eslint-disable-next-line react/no-array-index-key
          key={index}
          className="text-center text-[10px] text-foreground-tertiary"
        >
          {notice}
        </Text>
      ))}
    </View>
  );
}
