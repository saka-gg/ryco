import type { IssueSummary } from "@ryco/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

function updatedMillis(summary: IssueSummary): number {
  return Option.match(summary.updatedAt, {
    onNone: () => 0,
    onSome: DateTime.toEpochMillis,
  });
}

/** Every tracker's rows as one list: most recently updated first, ties by key. */
export function mergeIssueLists(lists: ReadonlyArray<ReadonlyArray<IssueSummary>>): IssueSummary[] {
  return lists
    .flat()
    .toSorted(
      (left, right) =>
        updatedMillis(right) - updatedMillis(left) ||
        left.tracker.localeCompare(right.tracker) ||
        left.key.localeCompare(right.key),
    );
}
