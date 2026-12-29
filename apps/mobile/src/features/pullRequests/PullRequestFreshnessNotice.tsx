import { Pressable, View } from "react-native";

import {
  freshnessNoticeText,
  pullRequestReadNotice,
  READ_NOTICE_ACTION,
} from "@ryco/mobile-core/features/pullRequests/model/pullRequestConfirmations";
import type { PullRequestFreshness } from "@ryco/mobile-core/features/pullRequests/model/pullRequestFreshness";
import { AppText as Text } from "../../components/AppText";

export function PullRequestFreshnessNotice(props: {
  readonly savedAt: number | null;
  readonly message: string;
  readonly action?: { readonly label: string; readonly run: () => void } | undefined;
}) {
  return (
    <View className="mx-4 mt-2 flex-row items-center gap-2 rounded-xl bg-subtle px-3 py-2.5">
      <Text
        accessibilityLiveRegion="polite"
        className="min-w-0 flex-1 text-xs text-foreground-muted"
      >
        {freshnessNoticeText(props.savedAt, props.message)}
      </Text>
      {props.action ? (
        <Pressable
          accessibilityRole="button"
          className="min-h-9 justify-center px-2 active:opacity-70"
          onPress={props.action.run}
        >
          <Text className="text-xs font-ryco-bold text-primary">{props.action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function PullRequestReadNotice(props: {
  readonly freshness: PullRequestFreshness;
  readonly offlineLabel?: string | null;
  readonly revisionChange?: string | null;
  readonly onAccept?: () => void;
  readonly onRefresh: () => void;
}) {
  const notice = pullRequestReadNotice({
    freshness: props.freshness,
    offlineLabel: props.offlineLabel ?? null,
    revisionChange: props.onAccept ? (props.revisionChange ?? null) : null,
  });
  if (notice === null) return null;
  const run = notice.action === "use-latest" ? props.onAccept : props.onRefresh;
  return (
    <PullRequestFreshnessNotice
      savedAt={notice.savedAt}
      message={notice.message}
      action={notice.action && run ? { label: READ_NOTICE_ACTION[notice.action], run } : undefined}
    />
  );
}
