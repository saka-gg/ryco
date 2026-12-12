import {
  decodeOfflineReview,
  offlineReviewKey,
  sameOfflineReview,
  type OfflineReview,
  type OfflineReviewIdentity,
  type OfflineReviewScope,
} from "./offlineReview.ts";

/** At most 1.5 MiB per machine, under the browser vault's per-record limit.
 * Most recently saved first, with one complete comparison per checkout and PR. */
export const REVIEW_SHELF_LIMIT = 3;
export type ReviewChange =
  | { readonly action: "save"; readonly review: OfflineReview }
  | { readonly action: "remove"; readonly review: OfflineReview };

/** A provider account change invalidates all copies from this checkout.
 * A changed base or head only replaces the matching PR. */
export function supersededOfflineReview(
  copy: OfflineReviewIdentity,
  current: OfflineReviewIdentity,
): boolean {
  if (copy.environmentId !== current.environmentId || copy.cwd !== current.cwd) return false;
  return (
    copy.provider !== current.provider ||
    copy.viewer !== current.viewer ||
    copy.viewerId !== current.viewerId ||
    (offlineReviewKey(copy) === offlineReviewKey(current) && !sameOfflineReview(copy, current))
  );
}

function checked(raw: unknown, environmentId: string, now: number) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const scope = raw as OfflineReviewScope;
  if (scope.environmentId !== environmentId) return null;
  return decodeOfflineReview(raw, scope, now);
}

export function readReviewShelf(
  raw: unknown,
  environmentId: string,
  now = Date.now(),
): readonly OfflineReview[] {
  if (!Array.isArray(raw) || raw.length > REVIEW_SHELF_LIMIT) return [];
  const found = new Map<string, OfflineReview>();
  for (const entry of raw) {
    const copy = checked(entry, environmentId, now);
    if (!copy) continue;
    const key = offlineReviewKey(copy);
    if (!found.has(key)) found.set(key, copy);
  }
  return [...found.values()];
}

/** Called inside a serialized storage transaction. A late cleanup must never
 * delete a newer copy saved by another view. Raw data may come across IPC. */
export function editReviewShelf(
  current: unknown,
  environmentId: string,
  change: unknown,
  now = Date.now(),
): readonly OfflineReview[] | null {
  if (!change || typeof change !== "object" || !("review" in change) || !("action" in change))
    return null;
  const next = checked(change.review, environmentId, now);
  if (!next) return null;
  const copies = readReviewShelf(current, environmentId, now);
  const key = offlineReviewKey(next);
  const existing = copies.find((copy) => offlineReviewKey(copy) === key);
  if (change.action === "remove") {
    if (existing && (existing.savedAt !== next.savedAt || !sameOfflineReview(existing, next)))
      return null;
    return copies.filter((copy) => copy !== existing);
  }
  if (change.action !== "save") return null;
  const others = [];
  for (const copy of copies) {
    if (copy !== existing && !supersededOfflineReview(copy, next)) others.push(copy);
    else if (copy.savedAt > next.savedAt) return null;
  }
  return [next, ...others].slice(0, REVIEW_SHELF_LIMIT);
}
