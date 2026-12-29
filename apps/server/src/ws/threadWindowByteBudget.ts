/**
 * Trims a thread window that is too large to send. Few windows are, so the code loads on demand
 * (`import()`), with the first one over the limit.
 *
 * @module threadWindowByteBudget
 */
import type { OrchestrationThreadWindowSnapshot } from "@ryco/contracts";
import { BACKGROUND_WORK_CHECKPOINT } from "@ryco/shared/backgroundWork";
import { newestActivitiesFirst, openRequestActivityIds } from "@ryco/shared/threadActivity";

import {
  ACTIVITY_HISTORY_START,
  activityCursorOrder,
  activityHistoryPositions,
  advanceActivityHistoryPositions,
  decodeThreadHistoryCursor,
  encodeThreadHistoryCursor,
  type ActivityCursorOrder,
} from "../orchestration/threadHistoryCursor.ts";
import { encodedJsonBytes, THREAD_WINDOW_MAX_ENCODED_BYTES } from "./context/constants.ts";

/**
 * Keeps a window within `maxBytes` of encoded JSON by dropping its oldest
 * messages, activities and checkpoints, oldest first across all three, and
 * marks each trimmed collection as having older history so pagination reaches
 * what was dropped. The newest message, activity and checkpoint always stay,
 * so one oversized item still opens (a checkpoint cursor must name a row the
 * window kept, and Review reads its range from the newest checkpoint), and so
 * do the activities of every open request, which paging might not reach. A
 * client that asks for `checkpointFiles: "summary"` gets checkpoints without
 * their file lists, which no list size can push past the budget. The derived background-work
 * checkpoint rides along untouched: it already accounts for evidence outside
 * the window.
 */
export function fitThreadWindowToByteBudget(
  snapshot: OrchestrationThreadWindowSnapshot,
  maxBytes: number = THREAD_WINDOW_MAX_ENCODED_BYTES,
): OrchestrationThreadWindowSnapshot {
  let bytes = encodedJsonBytes(snapshot);
  if (bytes <= maxBytes) return snapshot;

  const { id: threadId, messages, activities, checkpoints } = snapshot.thread;

  // Oldest first by time, as the window was read: display order puts all requests last.
  const openRequests = openRequestActivityIds(activities);
  const droppable = activities.filter(
    (activity) => !openRequests.has(activity.id) && activity.kind !== BACKGROUND_WORK_CHECKPOINT,
  );
  // Ordinary work may have been locale-sorted for display. Trim its storage-order
  // prefix instead, so the SQL (created_at, activity_id) cursor can reach it again.
  const workInStorageOrder = droppable
    .filter((activity) => activity.sequence === undefined)
    .toSorted(
      (left, right) =>
        Buffer.compare(Buffer.from(left.createdAt), Buffer.from(right.createdAt)) ||
        Buffer.compare(Buffer.from(left.id), Buffer.from(right.id)),
    );
  const activitiesByAge = newestActivitiesFirst(
    workInStorageOrder,
    droppable.filter((activity) => activity.sequence !== undefined),
    droppable.length,
  ).toReversed();

  const activitiesCursorAfterDropping = (dropped: number) => {
    const current = snapshot.history.activities.oldestCursor;
    const decoded =
      current === null
        ? null
        : decodeThreadHistoryCursor(current, { threadId, collection: "activities" });
    const start = decoded?.ok
      ? activityHistoryPositions(decoded.order as ActivityCursorOrder)
      : ACTIVITY_HISTORY_START;
    const droppedRows = activitiesByAge.slice(0, dropped);
    // A list that lost rows continues from its oldest one kept, or from its newest.
    const order = activityCursorOrder(
      advanceActivityHistoryPositions(
        {
          work: droppedRows.some((row) => row.sequence === undefined) ? null : start.work,
          sequenced: droppedRows.some((row) => row.sequence !== undefined) ? null : start.sequenced,
        },
        activitiesByAge
          .slice(dropped)
          .toReversed()
          .map((row) => ({
            sequence: row.sequence ?? null,
            createdAt: row.createdAt,
            id: row.id,
          })),
      ),
    );
    return order === null
      ? current
      : encodeThreadHistoryCursor({ threadId, collection: "activities", order });
  };

  const withOldestDropped = (
    droppedMessages: number,
    droppedActivities: number,
    droppedCheckpoints: number,
  ) => {
    const keptMessages = messages.slice(droppedMessages);
    const droppedIds = new Set(activitiesByAge.slice(0, droppedActivities).map(({ id }) => id));
    const keptActivities = activities.filter((activity) => !droppedIds.has(activity.id));
    const keptCheckpoints = checkpoints.slice(droppedCheckpoints);
    const oldestMessage = droppedMessages === 0 ? undefined : keptMessages[0];
    const oldestCheckpoint = droppedCheckpoints === 0 ? undefined : keptCheckpoints[0];
    return {
      ...snapshot,
      thread: {
        ...snapshot.thread,
        messages: keptMessages,
        activities: keptActivities,
        checkpoints: keptCheckpoints,
      },
      history: {
        ...snapshot.history,
        messages:
          oldestMessage === undefined
            ? snapshot.history.messages
            : {
                ...snapshot.history.messages,
                oldestCursor: encodeThreadHistoryCursor({
                  threadId,
                  collection: "messages",
                  order: { createdAt: oldestMessage.createdAt, id: oldestMessage.id },
                }),
                hasMoreBefore: true,
              },
        activities:
          droppedActivities === 0
            ? snapshot.history.activities
            : {
                ...snapshot.history.activities,
                oldestCursor: activitiesCursorAfterDropping(droppedActivities),
                hasMoreBefore: true,
              },
        checkpoints:
          oldestCheckpoint === undefined
            ? snapshot.history.checkpoints
            : {
                ...snapshot.history.checkpoints,
                oldestCursor: encodeThreadHistoryCursor({
                  threadId,
                  collection: "checkpoints",
                  order: {
                    checkpointTurnCount: oldestCheckpoint.checkpointTurnCount,
                    id: oldestCheckpoint.turnId,
                  },
                }),
                hasMoreBefore: true,
              },
      },
    } satisfies OrchestrationThreadWindowSnapshot;
  };

  let fitted = snapshot;
  let droppedMessages = 0;
  let droppedActivities = 0;
  let droppedCheckpoints = 0;
  while (bytes > maxBytes) {
    const droppedBefore = droppedMessages + droppedActivities + droppedCheckpoints;
    // Dropping an item saves about its own encoded size. The result is
    // re-measured below, so anything this ignores (separators, the repointed
    // cursors) only costs another short pass.
    let excess = bytes - maxBytes;
    while (excess > 0) {
      const message = droppedMessages < messages.length - 1 ? messages[droppedMessages] : undefined;
      const activity =
        droppedActivities < activitiesByAge.length - 1
          ? activitiesByAge[droppedActivities]
          : undefined;
      const checkpoint =
        droppedCheckpoints < checkpoints.length - 1 ? checkpoints[droppedCheckpoints] : undefined;
      // Oldest first; on a tie the later collection goes first.
      const oldest = [
        message === undefined ? undefined : { kind: 0, at: message.createdAt, item: message },
        activity === undefined ? undefined : { kind: 1, at: activity.createdAt, item: activity },
        checkpoint === undefined
          ? undefined
          : { kind: 2, at: checkpoint.completedAt, item: checkpoint },
      ].reduce((left, right) =>
        left === undefined || (right !== undefined && right.at <= left.at) ? right : left,
      );
      if (oldest === undefined) break;
      excess -= encodedJsonBytes(oldest.item) + 1;
      if (oldest.kind === 0) droppedMessages += 1;
      else if (oldest.kind === 1) droppedActivities += 1;
      else droppedCheckpoints += 1;
    }
    if (droppedMessages + droppedActivities + droppedCheckpoints === droppedBefore) break;
    fitted = withOldestDropped(droppedMessages, droppedActivities, droppedCheckpoints);
    bytes = encodedJsonBytes(fitted);
  }
  return fitted;
}
