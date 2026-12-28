import { IconFolder, IconGitBranch, IconGitFork, IconMessage } from "../../components/icons";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { useThemeColor } from "../../lib/useThemeColor";
import { DeviceIcon } from "../../components/DeviceIcon";
import { TEMPORARY_THREAD_TITLE } from "@ryco/shared/temporaryThreadTitle";
import { memo } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { SymbolView } from "../../components/AppSymbol";
import { ChangeRequestBadge } from "../../components/ChangeRequestBadge";
import { FollowUpQueueMark } from "../../components/FollowUpQueueMark";
import { ProviderIcon } from "../../components/ProviderIcon";
import { relativeTime } from "../../lib/time";
import { HighlightedText } from "../../components/HighlightedText";
import type { InboxThreadRow as InboxThreadRowModel, InboxThreadState } from "./inboxModel";

export function statusDotClassName(state: InboxThreadState): string {
  switch (state) {
    case "needs-input":
    case "limited":
      return "bg-warning";
    case "delivery-unknown":
    case "error":
      return "bg-danger-foreground";
    case "working":
    case "connecting":
      return "bg-accent";
    case "reconnecting":
      return "border-2 border-warning";
    case "offline":
    case "idle":
      return "border border-foreground-tertiary";
    case "settled":
      return "bg-foreground-tertiary";
  }
}

export function statusTextClassName(state: InboxThreadState): string {
  switch (state) {
    case "needs-input":
    case "reconnecting":
    case "limited":
      return "text-warning";
    case "delivery-unknown":
    case "error":
      return "text-danger-foreground";
    case "working":
    case "connecting":
      return "text-accent-strong";
    case "offline":
    case "idle":
    case "settled":
      return "text-foreground-tertiary";
  }
}

/** Memoized: the inbox keeps a row object identical while its content is unchanged. */
export const InboxThreadRow = memo(function InboxThreadRow(props: {
  readonly row: InboxThreadRowModel;
  readonly onPress: () => void;
  /** A finger went down: the thread may be about to open (Home prefetches it). */
  readonly onPressIn?: (() => void) | undefined;
  readonly onLongPress?: (() => void) | undefined;
  /** Name the delegating chat on a child listed on its own; its parent's group already does. */
  readonly showParent?: boolean;
}) {
  const row = props.row;
  const parentTitle = props.showParent !== false ? (row.parentTitle ?? null) : null;
  const iconColor = useThemeColor("--color-icon-subtle");
  // A chat works in one plain folder: no branch or worktree glyph to imply Git.
  const WorkspaceIcon = row.isChat ? IconFolder : row.isWorktree ? IconGitFork : IconGitBranch;
  const showStatus = row.state !== "idle" && row.state !== "settled";
  // Set only on idle rows: the snooze ran out and this device has not opened the thread since.
  const woke = row.woke === true;
  const accessibilityLabel = [
    row.title,
    parentTitle ? `Delegated from ${parentTitle}` : null,
    row.contextLabel,
    row.isChat ? null : row.isWorktree ? "Worktree" : "Original directory",
    woke ? "Woke from snooze" : row.statusLabel,
    row.roleLabel,
    row.temporary ? TEMPORARY_THREAD_TITLE : null,
    // The queue's sentence, not its short mark: "2 queued follow-ups: Paused after an error".
    row.followUpQueue?.title,
    row.changeRequest?.accessibilityLabel,
    row.providerLabel ? `Provider: ${row.providerLabel}` : null,
    row.messageMatch ? `Message match: ${row.messageMatch.snippet}` : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={props.onPress}
      onPressIn={props.onPressIn}
      onLongPress={props.onLongPress}
      className="gap-2 rounded-2xl bg-card px-3.5 py-3 active:bg-card-alt"
    >
      <View className="flex-row items-start gap-2">
        <View
          className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
            woke ? "bg-warning" : statusDotClassName(row.state)
          }`}
        />
        <Text
          className="min-w-0 flex-1 font-ryco-medium text-[15px] leading-[20px] text-foreground"
          numberOfLines={2}
        >
          {row.title}
        </Text>
        <Text
          className="pt-0.5 text-2xs text-foreground-tertiary"
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {relativeTime(row.updatedAt)}
        </Text>
      </View>
      {parentTitle ? (
        <View className="-mt-1 flex-row items-center gap-1 pl-4">
          <SymbolView
            name="arrow.turn.left.up"
            size={10}
            tintColor={iconColor as string}
            type="monochrome"
          />
          <Text className="min-w-0 flex-1 text-2xs text-foreground-tertiary" numberOfLines={1}>
            from {parentTitle}
          </Text>
        </View>
      ) : null}
      {row.messageMatch ? (
        <MessageMatchExcerpt snippet={row.messageMatch.snippet} query={row.messageMatch.query} />
      ) : null}
      <View className="flex-row items-center gap-1.5">
        {row.isChat ? (
          <View className="h-4 w-4 items-center justify-center">
            <IconMessage size={13} strokeWidth={1.75} color={iconColor as string} />
          </View>
        ) : (
          <ProjectFavicon
            environmentId={row.environmentId}
            projectId={row.project?.id}
            projectTitle={row.projectLabel}
            customAvatarContentHash={row.project?.customAvatarContentHash}
            size={16}
          />
        )}
        <Text
          className="min-w-0 flex-1 font-ryco-medium text-xs text-foreground-muted"
          numberOfLines={1}
        >
          {row.projectLabel}
        </Text>
        {row.changeRequest ? <ChangeRequestBadge badge={row.changeRequest} /> : null}
        <View accessibilityElementsHidden className="ml-1 shrink-0">
          <ProviderIcon provider={row.providerDriver} size={15} />
        </View>
      </View>
      <View className="flex-row items-center gap-1.5">
        <WorkspaceIcon size={13} strokeWidth={1.75} color={iconColor as string} />
        <Text
          className="min-w-0 flex-1 text-2xs text-foreground-tertiary"
          numberOfLines={1}
          ellipsizeMode="middle"
        >
          {row.worktreeLabel}
        </Text>
        <View className="max-w-[120px] flex-row items-center gap-1">
          <DeviceIcon environmentId={row.environmentId} size={12} />
          <Text className="shrink text-2xs text-foreground-tertiary" numberOfLines={1}>
            {row.nodeLabel}
          </Text>
        </View>
      </View>
      {showStatus ||
      woke ||
      row.roleLabel ||
      row.followUpQueue ||
      row.snoozedUntil ||
      row.temporary ? (
        <View className="flex-row flex-wrap items-center gap-2">
          {woke ? <Text className="text-xs font-ryco-medium text-warning">Woke</Text> : null}
          {showStatus ? (
            <Text className={`text-xs font-ryco-medium ${statusTextClassName(row.state)}`}>
              {row.statusLabel}
            </Text>
          ) : null}
          {row.roleLabel ? (
            <Text className="text-xs text-foreground-tertiary">{row.roleLabel}</Text>
          ) : null}
          {row.temporary ? (
            <View className="flex-row items-center gap-1">
              <SymbolView
                name="timer"
                size={11}
                tintColor={iconColor as string}
                type="monochrome"
              />
              <Text className="text-xs text-foreground-tertiary">Temporary</Text>
            </View>
          ) : null}
          {row.followUpQueue ? <FollowUpQueueMark badge={row.followUpQueue} /> : null}
          {row.snoozedUntil ? (
            <Text className="text-xs text-foreground-tertiary">
              Until{" "}
              {new Date(row.snoozedUntil).toLocaleString(undefined, {
                weekday: "short",
                hour: "numeric",
                minute: "2-digit",
              })}
            </Text>
          ) : null}
        </View>
      ) : null}
    </Pressable>
  );
});

/** The matched message under a searched row, its query words in bold. */
function MessageMatchExcerpt(props: { readonly snippet: string; readonly query: string }) {
  const iconColor = useThemeColor("--color-icon-subtle");
  return (
    <View className="flex-row items-start gap-1.5" accessibilityLabel={`Message: ${props.snippet}`}>
      <View className="h-4 w-4 items-center justify-center pt-0.5">
        <IconMessage size={12} strokeWidth={1.75} color={iconColor as string} />
      </View>
      <HighlightedText
        text={props.snippet}
        query={props.query}
        numberOfLines={2}
        className="min-w-0 flex-1 text-xs text-foreground-muted"
        highlightClassName="font-ryco-bold text-xs text-foreground"
      />
    </View>
  );
}
