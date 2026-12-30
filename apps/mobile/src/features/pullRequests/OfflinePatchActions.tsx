import type { OfflineReview } from "@ryco/client-runtime/state/pull-request-review";
import type { NodeSessionRole } from "@ryco/contracts";
import { useRef, useState, useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import {
  mayReadSavedReview,
  offlineReviewStore,
  offlineReviewsSnapshot,
  subscribeOfflineReviews,
  type SavedReviewEntry,
} from "@ryco/mobile-core/persistence/offlineReviews";
import { OfflinePatchReader } from "./OfflinePatchReader";
import {
  changeOfflinePatch,
  offlinePatchActions,
  offlinePatchHintText,
  type OfflinePatchInput,
} from "@ryco/mobile-core/features/pullRequests/model/offlinePatchModel";
import type { PullRequestData, PullRequestDiffData } from "./usePullRequestData";
import type { PullRequestRepositoryChoice } from "@ryco/mobile-core/features/pullRequests/model/pullRequestRepositoriesModel";

function useSavedReviews() {
  return useSyncExternalStore(subscribeOfflineReviews, offlineReviewsSnapshot);
}

function Action({
  label,
  onPress,
  busy,
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly busy: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      className="min-h-11 justify-center pr-3 active:opacity-60 disabled:opacity-50"
      disabled={busy}
      onPress={onPress}
    >
      <Text className="text-sm font-ryco-bold text-primary">{label}</Text>
    </Pressable>
  );
}

function OpenSavedPatch({ entry }: { readonly entry: SavedReviewEntry }) {
  const [opened, setOpened] = useState<OfflineReview | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const open = async () => {
    if (loading) return;
    setLoading(true);
    const review = await offlineReviewStore()
      ?.read(entry)
      .catch(() => null);
    setFailed(!review);
    setOpened(review ?? null);
    setLoading(false);
  };
  return (
    <>
      <Action
        label={loading ? "Opening…" : failed ? "Retry saved patch" : "Read saved patch"}
        busy={loading}
        onPress={() => void open()}
      />
      {opened ? <OfflinePatchReader review={opened} onClose={() => setOpened(null)} /> : null}
    </>
  );
}

export interface OfflinePatchProps extends OfflinePatchInput {
  readonly pullRequest: Pick<
    PullRequestData,
    "detail" | "activity" | "freshness" | "readsStillCurrent"
  >;
  readonly diff: Pick<
    PullRequestDiffData,
    "current" | "patch" | "status" | "files" | "patchStillCurrent"
  >;
}

export function OfflinePatchActions(input: OfflinePatchProps) {
  const state = useSavedReviews();
  const actions = offlinePatchActions(input, state);
  const { entry, readable, canSave } = actions;
  const hint = actions.hint && offlinePatchHintText(actions.hint);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    const store = offlineReviewStore();
    if (pending.current || !store) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    const { diff, pullRequest } = input;
    const message = await changeOfflinePatch(store, actions, {
      title: pullRequest.detail.data?.title ?? "",
      patch: diff.patch ?? "",
      stillCurrent: () => pullRequest.readsStillCurrent() && diff.patchStillCurrent(),
    });
    setError(message);
    pending.current = false;
    setBusy(false);
  };
  if (!entry && !canSave && !hint && !error) return null;
  return (
    <View className="mx-4 rounded-2xl bg-card px-4 pb-1 pt-3">
      <Text className="text-xs text-foreground-muted">
        {entry
          ? `Saved on this device · ${new Date(entry.savedAt).toLocaleString()}`
          : (hint ??
            "Store this patch, including source code, on this device for up to 7 days. Cache cleanup may remove it sooner.")}
      </Text>
      {entry && hint ? <Text className="text-xs text-foreground-muted">{hint}</Text> : null}
      {error ? (
        <Text className="text-xs text-warning" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        {entry && readable ? (
          <OpenSavedPatch key={entry.key + entry.savedAt} entry={entry} />
        ) : null}
        {entry || canSave ? (
          <Action
            label={entry ? "Remove copy" : "Save patch offline"}
            busy={busy}
            onPress={() => void run()}
          />
        ) : null}
      </View>
    </View>
  );
}

/** A sparse index for saved PRs outside the current list, even after its cached page is gone. */
export function OfflinePatchLinks({
  choice,
  role,
  onOpen,
}: {
  readonly choice: PullRequestRepositoryChoice;
  readonly role: NodeSessionRole | undefined;
  readonly onOpen: (number: number) => void;
}) {
  const state = useSavedReviews();
  if (!mayReadSavedReview(role)) return null;
  const rows = state.entries.filter(
    (entry) =>
      entry.environmentId === choice.environmentId &&
      entry.projectId === choice.projectId &&
      entry.cwd === choice.cwd,
  );
  if (!rows.length) return null;
  return (
    <View className="mx-4 flex-row flex-wrap items-center gap-x-3 rounded-xl bg-card px-3">
      <Text className="text-xs font-ryco-bold text-foreground-muted">Saved patches</Text>
      {rows.map((entry) => (
        <Pressable
          key={entry.key}
          accessibilityRole="button"
          accessibilityLabel={`Open saved patch for pull request ${entry.number}`}
          className="min-h-11 min-w-11 items-center justify-center active:opacity-60"
          onPress={() => onOpen(entry.number)}
        >
          <Text className="font-mono text-sm text-primary">#{entry.number}</Text>
        </Pressable>
      ))}
    </View>
  );
}
