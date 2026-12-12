import {
  OFFLINE_REVIEW_MAX_BYTES,
  completeOfflinePatch,
  offlineReviewIdentity,
  offlineReviewKey,
  sameOfflineReview,
  type OfflineReviewIdentity,
  type OfflineReviewScope,
} from "@ryco/client-runtime/state/pull-request-review/offlineReview";
import type { NodeSessionRole } from "@ryco/contracts";
import {
  mayReadSavedReview,
  savedReviewIsStale,
  type SavedReviewEntry,
  type SavedReviewsSnapshot,
} from "../../persistence/offlineReviews";
import type { PullRequestData, PullRequestDiffData } from "./usePullRequestData";

export interface OfflinePatchInput {
  readonly scope: OfflineReviewScope;
  readonly role: NodeSessionRole | undefined;
  readonly connectionState: "connected" | "read-only" | "offline" | "reconnecting" | undefined;
  readonly pullRequest: Pick<
    PullRequestData,
    "detail" | "activity" | "freshness" | "readsStillCurrent"
  >;
  readonly diff: Pick<
    PullRequestDiffData,
    "current" | "patch" | "status" | "files" | "patchStillCurrent"
  >;
  readonly revisionAccepted: boolean;
}

export interface OfflinePatchActions {
  readonly entry: SavedReviewEntry | null;
  readonly readable: boolean;
  readonly canSave: OfflineReviewIdentity | null;
  readonly hint: string | null;
}

const HIDDEN: OfflinePatchActions = { entry: null, readable: false, canSave: null, hint: null };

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
    return {
      entry,
      readable,
      canSave: null,
      hint: readable ? null : "Reconnect and refresh to verify the saved patch.",
    };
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
  if (!storage.enabled)
    return { ...HIDDEN, hint: "Turn on Keep recent conversations in Storage to save a patch." };
  if (!completeOfflinePatch(diff.patch, diff.files.length, detail.changedFiles))
    return { ...HIDDEN, hint: "Only a complete patch can be saved." };
  if (diff.patch.length > OFFLINE_REVIEW_MAX_BYTES)
    return { ...HIDDEN, hint: "This patch exceeds the 512 KB offline limit." };
  return { ...HIDDEN, canSave: identity };
}
