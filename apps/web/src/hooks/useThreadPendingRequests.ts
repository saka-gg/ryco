import {
  derivePendingApprovals,
  derivePendingUserInputs,
  type PendingApproval,
  type PendingUserInput,
} from "@ryco/client-runtime/state/session";
import { ORCHESTRATION_WS_METHODS, type EnvironmentId, type ThreadId } from "@ryco/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";

import { retainThreadDetailSubscription } from "../environments/runtime/service";
import { useHostedRpcCapability } from "../hostedHub/capabilities";
import { useStore } from "../store";
import { useChatSessionActions } from "./useChatSessionActions";

const NO_PENDING: {
  readonly approvals: ReadonlyArray<PendingApproval>;
  readonly inputs: ReadonlyArray<PendingUserInput>;
} = { approvals: [], inputs: [] };

/**
 * What a thread other than the open one waits for, and the means to answer it from here. Its
 * detail is retained while the caller is mounted (no `view`, so no history recovery).
 */
export function useThreadPendingRequests(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** The thread's shell says it waits for an approval or an answer. */
  readonly waiting: boolean;
}) {
  const { environmentId, threadId, waiting } = input;
  useEffect(() => {
    const release = retainThreadDetailSubscription(environmentId, threadId);
    return () => release({ immediately: true });
  }, [environmentId, threadId]);

  const activityIds = useStore(
    (state) => state.environmentStateById[environmentId]?.activityIdsByThreadId[threadId],
  );
  const activityById = useStore(
    (state) => state.environmentStateById[environmentId]?.activityByThreadId[threadId],
  );
  const pending = useMemo(() => {
    if (!waiting || !activityIds || !activityById) return NO_PENDING;
    const activities = activityIds.flatMap((id) => {
      const activity = activityById[id];
      return activity ? [activity] : [];
    });
    return {
      approvals: derivePendingApprovals(activities),
      inputs: derivePendingUserInputs(activities),
    };
  }, [activityById, activityIds, waiting]);

  const [error, setError] = useState<string | null>(null);
  const setThreadError = useCallback((_target: ThreadId | null, message: string | null) => {
    setError(message);
  }, []);
  const actions = useChatSessionActions({
    environmentId,
    activeThreadId: threadId,
    setThreadError,
  });
  const capability = useHostedRpcCapability(
    ORCHESTRATION_WS_METHODS.dispatchCommand,
    environmentId,
  );
  return { ...pending, actions, error, canRespond: capability.allowed };
}
