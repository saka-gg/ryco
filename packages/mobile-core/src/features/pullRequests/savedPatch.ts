import type { OfflineReview } from "@ryco/client-runtime/state/pull-request-review/offlineReview";

import {
  offlineReviewsSnapshot,
  offlineReviewStore,
  subscribeOfflineReviews,
  type SavedReviewEntry,
} from "../../persistence/offlineReviews.ts";
import { changeOfflinePatch, type OfflinePatchActions } from "./model/offlinePatchModel.ts";

/** The copy of one pull request's changes on this phone, read once it is all there is to show. */
export function followSavedPatch(onChange: () => void) {
  let opened: { readonly entry: SavedReviewEntry; review: OfflineReview | null } | null = null;
  let changing = false;
  const stop = subscribeOfflineReviews(onChange);

  return {
    storage: offlineReviewsSnapshot,
    /** Reads `entry`; null lets go of what was read. */
    show: (entry: SavedReviewEntry | null) => {
      if (entry === (opened?.entry ?? null)) return;
      opened = null;
      if (entry === null) return;
      const mine = { entry, review: null as OfflineReview | null };
      opened = mine;
      const done = (review: OfflineReview | null) => {
        if (opened !== mine) return;
        mine.review = review;
        onChange();
      };
      // A copy that cannot be read is removed by the store, which says so.
      void offlineReviewStore()
        ?.read(entry)
        .then(done, () => done(null));
    },
    read: () => opened?.review ?? null,
    isChanging: () => changing,
    change: async (
      actions: Pick<OfflinePatchActions, "entry" | "canSave">,
      shown: Parameters<typeof changeOfflinePatch>[2],
    ): Promise<string | null> => {
      const store = offlineReviewStore();
      if (changing || store === null) return null;
      changing = true;
      onChange();
      try {
        return await changeOfflinePatch(store, actions, shown);
      } finally {
        changing = false;
        onChange();
      }
    },
    /** A live answer about another revision, account or host takes the old copy away. */
    observe: (seen: Parameters<NonNullable<ReturnType<typeof offlineReviewStore>>["observe"]>[0]) =>
      void offlineReviewStore()
        ?.observe(seen)
        .catch(() => console.warn("An outdated saved patch could not be removed.")),
    stop,
  };
}
