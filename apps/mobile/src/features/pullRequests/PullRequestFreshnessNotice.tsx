import { Pressable, View } from "react-native";

import type { PullRequestFreshness } from "@ryco/mobile-core/features/pullRequests/model/pullRequestFreshness";
import { AppText as Text } from "../../components/AppText";

export function PullRequestFreshnessNotice(props: {
  readonly savedAt: number | null;
  readonly message: string;
  readonly action?: { readonly label: string; readonly run: () => void } | undefined;
}) {
  const time =
    props.savedAt === null
      ? null
      : new Date(props.savedAt).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        });
  return (
    <View className="mx-4 mt-2 flex-row items-center gap-2 rounded-xl bg-subtle px-3 py-2.5">
      <Text
        accessibilityLiveRegion="polite"
        className="min-w-0 flex-1 text-xs text-foreground-muted"
      >
        {time ? `Saved ${time}. ` : ""}
        {props.message}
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
  const { freshness, offlineLabel, revisionChange, onAccept } = props;
  if (offlineLabel) {
    return (
      <PullRequestFreshnessNotice
        savedAt={freshness.savedAt}
        message={`${offlineLabel} is offline. Reconnect for the latest review.`}
      />
    );
  }
  if (freshness.message !== null) {
    return (
      <PullRequestFreshnessNotice
        savedAt={freshness.savedAt}
        message={freshness.message}
        action={
          freshness.state === "checking" ? undefined : { label: "Retry", run: props.onRefresh }
        }
      />
    );
  }
  if (revisionChange && onAccept) {
    return (
      <PullRequestFreshnessNotice
        savedAt={null}
        message={revisionChange}
        action={{ label: "Use latest", run: onAccept }}
      />
    );
  }
  return null;
}
