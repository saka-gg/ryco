import {
  createOfflineReview,
  type OfflineReview,
  type OfflineReviewIdentity,
} from "@ryco/client-runtime/state/pull-request-review";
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
} from "../../persistence/offlineReviews";
import { OfflinePatchReader } from "./OfflinePatchReader";
import { offlinePatchActions, type OfflinePatchInput } from "./offlineReviewModel";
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

async function updateSavedCopy(
  store: NonNullable<ReturnType<typeof offlineReviewStore>>,
  input: OfflinePatchInput,
  entry: SavedReviewEntry | null,
  canSave: OfflineReviewIdentity | null,
): Promise<string | null> {
  if (entry) {
    await store.remove(entry);
    return null;
  }
  if (!canSave) return null;
  const { diff, pullRequest } = input;
  const stillCurrent = () => pullRequest.readsStillCurrent() && diff.patchStillCurrent();
  const changed = "The review changed. Refresh before saving.";
  if (!stillCurrent()) return changed;
  const record = createOfflineReview(
    canSave,
    pullRequest.detail.data?.title ?? "",
    diff.patch ?? "",
  );
  if (!record) return "Only complete patches up to 512 KB can be saved.";
  return (await store.save(record, stillCurrent)) ? null : changed;
}

export function OfflinePatchActions(input: OfflinePatchInput) {
  const state = useSavedReviews();
  const { entry, readable, canSave, hint } = offlinePatchActions(input, state);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    const store = offlineReviewStore();
    if (pending.current || !store) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    const message = await updateSavedCopy(store, input, entry, canSave).catch(
      () => "Couldn’t update the saved patch. Try again.",
    );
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
