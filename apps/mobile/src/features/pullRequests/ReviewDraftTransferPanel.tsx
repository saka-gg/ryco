import { pullRequestsChangesMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsChanges";
import {
  createDraftTransfer,
  draftTransferActions,
} from "@ryco/client-runtime/state/pull-request-review";
import { useLayoutEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { useStore } from "zustand";
import { AppText as Text } from "../../components/AppText";
import { usePullRequestReviewDrafts } from "./pullRequestReviewDrafts";
import type { PullRequestActionsControl } from "./usePullRequestActions";

/** Render the same handoff choices as the web composer, only while the sheet is live. */
export function ReviewDraftTransferPanel(props: {
  readonly draftKey: string;
  readonly transfer: NonNullable<PullRequestActionsControl["transfer"]>;
}) {
  const { draftKey, transfer } = props;
  const messages = pullRequestsChangesMessages.source;
  const [session] = useState(() =>
    createDraftTransfer(usePullRequestReviewDrafts, draftKey, transfer.target),
  );
  useLayoutEffect(() => session.reset, [session]);
  const state = useStore(session.state);
  const hasDraft = usePullRequestReviewDrafts((store) => !!store.draftsByKey[draftKey]);
  return (
    <View className="gap-2">
      {state.notice && (
        <View className="gap-1">
          <Text className="text-sm text-foreground-muted">{messages["transfer.help"]}</Text>
          <Text accessibilityLiveRegion="polite" className="text-sm text-foreground">
            {messages[`transfer.${state.notice}`]}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {transfer.target.viewer} · #{transfer.target.number} ·{" "}
            {transfer.target.headSha.slice(0, 7)}
            {state.copy && ` · ${new Date(state.copy.savedAt).toLocaleString()}`}
          </Text>
        </View>
      )}
      <View className="flex-row flex-wrap gap-2">
        {draftTransferActions(state, hasDraft).map((action) => (
          <Pressable
            accessibilityRole="button"
            className="min-h-11 justify-center rounded-full border border-border bg-card px-3 py-1 active:bg-subtle"
            key={action}
            onPress={() => void session.act(action, transfer.request)}
          >
            <Text className="text-sm font-ryco-medium text-foreground">
              {state.notice ? messages[`transfer.${action}`] : messages["transfer.open"]}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
