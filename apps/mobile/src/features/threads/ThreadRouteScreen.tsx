import { useFocusEffect, type StaticScreenProps } from "@react-navigation/native";
import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import { isThreadHiddenWhileSharing } from "@ryco/client-runtime/state/threads";
import { useCallback } from "react";
import { View } from "react-native";

import { EnvironmentId, MessageId, ThreadId } from "@ryco/contracts/base-schemas";

import { EmptyState } from "../../components/EmptyState";
import { markThreadVisible } from "../../notifications/visibleThread";
import {
  revealThreadWhileSharing,
  useSharingModeStore,
  useSharingPrivacy,
} from "../../state/sharingMode";
import { selectSidebarThreadSummaryByRef, useStore } from "../../state/threadsRuntime";
import { recordRecentThreadShortcut } from "../shortcuts/appShortcutsRuntime";
import { ThreadDetailScreen } from "./ThreadDetailScreen";

/**
 * `messageId` is an optional query param: the thread opens scrolled to that message (a fork's
 * link back to the reply it was forked from).
 */
type ThreadRouteScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly threadId: string;
  readonly messageId?: string;
}>;

function firstParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export function ThreadRouteScreen(props: ThreadRouteScreenProps) {
  const environmentIdRaw = firstParam(props.route.params.environmentId);
  const threadIdRaw = firstParam(props.route.params.threadId);
  const messageIdRaw = firstParam(props.route.params.messageId)?.trim() ?? null;

  // The thread on screen raises no alert of its own while the app is in front.
  useFocusEffect(
    useCallback(() => {
      if (!environmentIdRaw || !threadIdRaw) return undefined;
      return markThreadVisible({
        environmentId: EnvironmentId.make(environmentIdRaw),
        threadId: ThreadId.make(threadIdRaw),
      });
    }, [environmentIdRaw, threadIdRaw]),
  );
  // The thread leads the recent threads on the app icon's quick actions, under its current
  // title: a new task's title arrives after it opens.
  const title = useStore((state) =>
    environmentIdRaw && threadIdRaw
      ? (selectSidebarThreadSummaryByRef(state, {
          environmentId: EnvironmentId.make(environmentIdRaw),
          threadId: ThreadId.make(threadIdRaw),
        })?.title ?? "")
      : "",
  );
  useFocusEffect(
    useCallback(() => {
      if (!environmentIdRaw || !threadIdRaw) return;
      recordRecentThreadShortcut({ environmentId: environmentIdRaw, threadId: threadIdRaw, title });
    }, [environmentIdRaw, threadIdRaw, title]),
  );

  // Sharing mode covers a private thread on screen until the person shows it anyway
  // (docs/sharing-mode.md); its conversation and title are not rendered meanwhile.
  const privacy = useSharingPrivacy();
  const threadKey =
    environmentIdRaw && threadIdRaw
      ? scopedThreadKey({
          environmentId: EnvironmentId.make(environmentIdRaw),
          threadId: ThreadId.make(threadIdRaw),
        })
      : null;
  const revealed = useSharingModeStore((state) =>
    threadKey === null ? false : state.revealedThreadKeys.has(threadKey),
  );
  const hidden = useStore((state) => {
    if (!environmentIdRaw || !threadIdRaw) return false;
    const summary = selectSidebarThreadSummaryByRef(state, {
      environmentId: EnvironmentId.make(environmentIdRaw),
      threadId: ThreadId.make(threadIdRaw),
    });
    return summary !== undefined && isThreadHiddenWhileSharing(summary, privacy);
  });

  if (!environmentIdRaw || !threadIdRaw) return null;

  if (hidden && !revealed && threadKey !== null) {
    return (
      <View className="flex-1 justify-center bg-screen">
        <EmptyState
          variant="plain"
          title="Hidden while sharing"
          detail="This chat has a tag you hide while your screen is shared or recorded."
          actionLabel="Show anyway"
          onAction={() => revealThreadWhileSharing(threadKey)}
        />
      </View>
    );
  }

  return (
    <ThreadDetailScreen
      environmentId={EnvironmentId.make(environmentIdRaw)}
      threadId={ThreadId.make(threadIdRaw)}
      targetMessageId={messageIdRaw ? MessageId.make(messageIdRaw) : null}
    />
  );
}
