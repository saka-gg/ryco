import {
  OFFLINE_REVIEW_MAX_BYTES,
  completeOfflinePatch,
  createOfflineReview,
  offlineReviewIdentity,
  offlineReviewKey,
  sameOfflineReview,
  type OfflineReviewIdentity,
  type OfflineReviewScope,
} from "@ryco/client-runtime/state/pull-request-review/offlineReview";
import type {
  ChangeRequestActivity,
  NodeSessionRole,
  SourceControlChangeRequestDetail,
} from "@ryco/contracts";

import {
  mayReadSavedReview,
  savedReviewIsStale,
  type OfflineReviewStore,
  type SavedReviewEntry,
  type SavedReviewsSnapshot,
} from "../../../persistence/offlineReviews.ts";
import { pullRequestText } from "../presentation.ts";

export interface OfflinePatchInput {
  readonly scope: OfflineReviewScope;
  readonly role: NodeSessionRole | undefined;
  readonly connectionState: "connected" | "read-only" | "offline" | "reconnecting" | undefined;
  readonly pullRequest: {
    readonly detail: { readonly data: SourceControlChangeRequestDetail | null };
    readonly activity: { readonly data: ChangeRequestActivity | null };
    readonly freshness: { readonly state: string };
  };
  readonly diff: {
    readonly current: boolean;
    readonly patch: string | null;
    readonly status: string;
    readonly files: ReadonlyArray<unknown> | null;
  };
  readonly revisionAccepted: boolean;
}

/** Why a patch cannot be read or saved now. */
export type OfflinePatchHint = "unverified" | "turnedOff" | "incomplete" | "tooLarge";

export interface OfflinePatchActions {
  readonly entry: SavedReviewEntry | null;
  readonly readable: boolean;
  readonly canSave: OfflineReviewIdentity | null;
  readonly hint: OfflinePatchHint | null;
}

const HIDDEN: OfflinePatchActions = { entry: null, readable: false, canSave: null, hint: null };

export const offlinePatchHintText = (hint: OfflinePatchHint): string =>
  pullRequestText()(`offline.${hint}`);

export function offlinePatchActions(
  input: OfflinePatchInput,
  storage: SavedReviewsSnapshot,
): OfflinePatchActions {
  const { scope, diff, pullRequest, connectionState } = input;
  if (!connectionState || !mayReadSavedReview(input.role)) return HIDDEN;
  const detail = pullRequest.detail.data;
  const activity = pullRequest.activity.data;
  const identity = offlineReviewIdentity(scope, detail, activity);
  const verified = pullRequest.freshness.state === "current" && identity !== null;
  const entry = storage.enabled
    ? storage.entries.find((row) => offlineReviewKey(row) === offlineReviewKey(scope))
    : undefined;
  if (entry) {
    // When offline the explicit snapshot is the only content we present.
    // Once connected, wait for the exact revision and account again.
    const readable =
      connectionState === "offline"
        ? !savedReviewIsStale(entry, {
            ...scope,
            activity: activity ?? undefined,
            detail: detail ?? undefined,
          })
        : connectionState !== "reconnecting" && verified && sameOfflineReview(entry, identity);
    return { entry, readable, canSave: null, hint: readable ? null : "unverified" };
  }
  if (
    !verified ||
    !input.revisionAccepted ||
    !diff.current ||
    !diff.patch ||
    diff.status !== "ready" ||
    connectionState !== "connected" ||
    !detail ||
    !diff.files?.length
  )
    return HIDDEN;
  if (!storage.enabled) return { ...HIDDEN, hint: "turnedOff" };
  if (!completeOfflinePatch(diff.patch, diff.files.length, detail.changedFiles))
    return { ...HIDDEN, hint: "incomplete" };
  if (diff.patch.length > OFFLINE_REVIEW_MAX_BYTES) return { ...HIDDEN, hint: "tooLarge" };
  return { ...HIDDEN, canSave: identity };
}

/** Removes the saved copy, or saves this one. Answers why it did not, for the reader. */
export async function changeOfflinePatch(
  store: Pick<OfflineReviewStore, "save" | "remove">,
  { entry, canSave }: Pick<OfflinePatchActions, "entry" | "canSave">,
  shown: {
    readonly title: string;
    readonly patch: string;
    readonly stillCurrent: () => boolean;
  },
): Promise<string | null> {
  const t = pullRequestText();
  try {
    if (entry) {
      await store.remove(entry);
      return null;
    }
    if (!canSave) return null;
    if (!shown.stillCurrent()) return t("offline.changed");
    const record = createOfflineReview(canSave, shown.title, shown.patch);
    if (!record) return t("offline.tooLarge");
    return (await store.save(record, shown.stillCurrent)) ? null : t("offline.changed");
  } catch {
    return t("offline.failed");
  }
}
