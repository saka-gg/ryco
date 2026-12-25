import { StackActions, useNavigation } from "@react-navigation/native";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { EmptyState } from "../../components/EmptyState";
import { LoadingStrip } from "../../components/LoadingStrip";
import type { PullRequestDetailTab } from "@ryco/mobile-core/features/pullRequests/model/pullRequestDetailModel";
import type { ReviewPositionBlock } from "@ryco/mobile-core/features/pullRequests/model/reviewPositionModel";

const reason: Record<ReviewPositionBlock, string> = {
  checking: "Checking the linked revision on this machine…",
  changed: "The head commit or base branch has changed since this link was copied.",
  unverified: "The linked revision couldn’t be verified. Reconnect and try again.",
  invalid: "The review link is incomplete or invalid.",
  commit: "The linked commit couldn’t be verified in this pull request.",
  file: "The linked file isn’t available in this revision.",
  line: "This line isn’t in the displayed diff for this revision.",
};

/** Deliberately discard the stale position. Never retarget a line, commit, or file silently. */
export function ReviewPositionNotice(props: {
  readonly block: ReviewPositionBlock;
  readonly environmentId: string;
  readonly projectId: string;
  readonly number: number;
  readonly tab: PullRequestDetailTab;
  readonly retry: () => void;
  readonly savedAt: number | null;
}) {
  const navigation = useNavigation();
  const checking = props.block === "checking";
  const openCurrent = () =>
    navigation.dispatch(
      StackActions.replace("ProjectPullRequest", {
        environmentId: props.environmentId,
        projectId: props.projectId,
        number: String(props.number),
        tab: props.tab,
      }),
    );
  return (
    <View className="flex-1 justify-center bg-screen px-4">
      {checking ? <LoadingStrip /> : null}
      <EmptyState
        variant="plain"
        title={checking ? "Checking review link" : "Review position unavailable"}
        detail={[
          reason[props.block],
          props.savedAt === null ? null : `Saved ${new Date(props.savedAt).toLocaleString()}.`,
        ]
          .filter(Boolean)
          .join(" ")}
        {...(checking ? {} : { actionLabel: "Use current pull request", onAction: openCurrent })}
      />
      {!checking ? (
        <Pressable
          accessibilityRole="button"
          className="min-h-11 items-center justify-center"
          onPress={props.retry}
        >
          <Text className="font-ryco-medium text-primary">Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
