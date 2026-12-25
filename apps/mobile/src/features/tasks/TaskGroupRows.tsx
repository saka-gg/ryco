import type { GroupChat } from "@ryco/client-runtime/state/tasks";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/AppSymbol";
import { AppText as Text } from "../../components/AppText";
import { cn } from "../../lib/cn";
import { useThemeColor } from "../../lib/useThemeColor";
import type { TaskGroupRow } from "@ryco/mobile-core/features/tasks/model/taskGroupsModel";
import { TASK_CHAT_WORDS } from "@ryco/mobile-core/features/tasks/model/tasksListModel";

export function TaskGroupHeader({
  group,
  expanded,
  onToggle,
  onPin,
  onDetails,
}: {
  readonly group: TaskGroupRow;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onPin: () => void;
  readonly onDetails: () => void;
}) {
  const muted = useThemeColor("--color-icon-muted") as string;
  const pinned = group.task.threadGroup === "pinned";
  const count = group.members.length;
  const info = [
    pinned ? "Pinned" : null,
    group.machine,
    count === 1 ? "1 thread" : `${count} threads`,
    group.missing ? `${group.missing} unavailable` : null,
    group.task.state === "done" ? "Done" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <View className={cn("mx-4 mt-3 bg-card", expanded && count ? "rounded-t-2xl" : "rounded-2xl")}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={onToggle}
        className="min-h-14 flex-row items-center gap-3 px-4 py-3 active:opacity-70"
      >
        <View className="min-w-0 flex-1 gap-1">
          <Text className="font-ryco-bold text-[16px] text-foreground" numberOfLines={2}>
            {group.task.title}
          </Text>
          <Text className="text-[13px] text-foreground-muted">{info}</Text>
          {group.attention > 0 ? (
            <Text className="text-xs font-ryco-medium text-warning">
              {group.attention === 1
                ? "1 thread needs attention"
                : `${group.attention} threads need attention`}
            </Text>
          ) : null}
          {group.savedAt !== null ? (
            <Text className="text-xs text-foreground-tertiary">
              Saved {new Date(group.savedAt).toLocaleString()}
            </Text>
          ) : null}
        </View>
        <SymbolView
          name={expanded ? "chevron.down" : "chevron.right"}
          size={12}
          tintColor={muted}
        />
      </Pressable>
      {expanded && group.writable ? (
        <View className="flex-row border-t border-border-subtle px-4">
          <Pressable
            accessibilityRole="button"
            onPress={onDetails}
            className="min-h-11 flex-1 justify-center active:opacity-60"
          >
            <Text className="text-[14px] font-ryco-medium text-primary">Open task</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={onPin}
            className="min-h-11 justify-center active:opacity-60"
          >
            <Text className="text-[14px] font-ryco-medium text-primary">
              {pinned ? "Unpin group" : "Pin group"}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {expanded && !count ? (
        <Text className="px-4 pb-3 text-xs text-foreground-muted">No linked threads yet.</Text>
      ) : null}
    </View>
  );
}

export function TaskGroupMember({
  chat,
  last,
  onOpen,
}: {
  readonly chat: GroupChat | null;
  readonly last: boolean;
  readonly onOpen: (chat: GroupChat) => void;
}) {
  const muted = useThemeColor("--color-icon-muted") as string;
  const style = cn(
    "mx-4 min-h-14 flex-row items-center gap-2 border-t border-border-subtle bg-card px-4 py-3",
    last && "rounded-b-2xl",
  );
  if (!chat || chat.status === "unavailable") {
    return (
      <View className={style}>
        <Text className="text-sm text-foreground-tertiary">Unavailable thread</Text>
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      className={cn(style, "active:opacity-70")}
      onPress={() => onOpen(chat)}
    >
      <View className="min-w-0 flex-1 gap-1">
        <Text className="text-[15px] text-foreground" numberOfLines={2}>
          {chat.title}
        </Text>
        <Text className="text-[13px] text-foreground-muted" numberOfLines={1}>
          {[chat.machine, chat.project].filter(Boolean).join(" · ")}
        </Text>
      </View>
      <Text
        className={cn(
          "text-xs font-ryco-medium",
          chat.status === "needs-you"
            ? "text-warning"
            : chat.status === "failed"
              ? "text-danger-foreground"
              : "text-foreground-muted",
        )}
      >
        {TASK_CHAT_WORDS[chat.status]}
      </Text>
      <SymbolView name="chevron.right" size={11} tintColor={muted} />
    </Pressable>
  );
}
