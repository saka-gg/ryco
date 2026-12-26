import { useIsFocused } from "@react-navigation/native";
import { derivePendingApprovals } from "@ryco/client-runtime/state/session";
import { selectThreadLiveDetailLoaded } from "@ryco/client-runtime/state/threads";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { View } from "react-native";

import { retainSpeculativeThreadDetailSubscription } from "../../connection/threadDetail";
import { mobileAppLifecycle } from "../../platform/appLifecycle";
import { useStore } from "../../state/threadsRuntime";
import { PendingApprovalCard } from "../threads/PendingApprovalCard";
import type { InboxThreadRow } from "./inboxModel";

/**
 * A card that comes or goes moves the others, so a tap this soon after may be meant for the one
 * that stood there before: it answers nothing.
 */
const SETTLE_MS = 500;
let lastMoveAt = Number.NEGATIVE_INFINITY;
const noteMove = () => {
  lastMoveAt = Date.now();
};

/**
 * The approval a thread in Needs you waits for, answered from the list. Its detail loads while
 * the card is on screen, and only from a machine that is connected already: without one the row
 * alone stands there, and opening it connects.
 */
export function InboxApproval({ row }: { readonly row: InboxThreadRow }) {
  const { environmentId, threadId } = row;
  const focused = useIsFocused();
  const foreground = useSyncExternalStore(
    mobileAppLifecycle.subscribe,
    mobileAppLifecycle.isForeground,
  );
  const answerable = row.mutationEnabled;
  const watching = answerable && focused && foreground;
  useEffect(() => {
    if (!watching) return;
    const release = retainSpeculativeThreadDetailSubscription(environmentId, threadId);
    return () => release();
  }, [environmentId, threadId, watching]);

  const live = useStore((state) =>
    selectThreadLiveDetailLoaded(state, scopeThreadRef(environmentId, threadId)),
  );
  const activityIds = useStore(
    (state) => state.environmentStateById[environmentId]?.activityIdsByThreadId[threadId],
  );
  const activityById = useStore(
    (state) => state.environmentStateById[environmentId]?.activityByThreadId[threadId],
  );
  const approval = useMemo(
    () =>
      derivePendingApprovals(
        (activityIds ?? []).flatMap((id) => {
          const activity = activityById?.[id];
          return activity ? [activity] : [];
        }),
      )[0],
    [activityById, activityIds],
  );
  // A saved copy may name a request that was answered elsewhere.
  const shown = answerable && live ? approval : undefined;
  const shownRequestId = shown?.requestId;
  useLayoutEffect(() => {
    if (shownRequestId === undefined) return;
    noteMove();
    return noteMove;
  }, [shownRequestId]);
  if (shown === undefined) return null;
  return (
    <View
      className="-mt-1 mb-1"
      onStartShouldSetResponderCapture={() => Date.now() - lastMoveAt < SETTLE_MS}
    >
      <PendingApprovalCard
        key={shown.requestId}
        environmentId={environmentId}
        threadId={threadId}
        approval={shown}
      />
    </View>
  );
}
