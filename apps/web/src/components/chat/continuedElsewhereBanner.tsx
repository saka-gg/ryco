// FILE: continuedElsewhereBanner.tsx
// Purpose: The banner an original thread shows once it moved to another
//          computer ("Continue on another computer"): where it continues, with
//          a link there when this client is connected to that machine.
// Layer: Web UI, a composer banner item. Shown while the original stays
//        archived; unarchiving it to keep working here hides it.

import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  type OrchestrationThreadActivity,
  THREAD_CONTINUED_ELSEWHERE_ACTIVITY_KIND,
  ThreadContinuedElsewherePayload,
} from "@ryco/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRightLeftIcon } from "lucide-react";
import { useMemo } from "react";
import * as Schema from "effect/Schema";

import { readEnvironmentConnection } from "../../environments/runtime";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

const isContinuation = Schema.is(ThreadContinuedElsewherePayload);

/** The newest "moved to" marker of a thread; null when it never moved. */
export function latestContinuation(
  activities: ReadonlyArray<Pick<OrchestrationThreadActivity, "kind" | "payload">>,
): ThreadContinuedElsewherePayload | null {
  for (let index = activities.length - 1; index >= 0; index -= 1) {
    const activity = activities[index]!;
    if (activity.kind !== THREAD_CONTINUED_ELSEWHERE_ACTIVITY_KIND) continue;
    if (isContinuation(activity.payload)) return activity.payload;
  }
  return null;
}

export function useContinuedElsewhereBannerItem(
  thread: {
    readonly archivedAt: string | null;
    readonly activities: ReadonlyArray<OrchestrationThreadActivity>;
  } | null,
): ComposerBannerStackItem | null {
  const navigate = useNavigate();
  const continuation = useMemo(
    () => (thread && thread.archivedAt !== null ? latestContinuation(thread.activities) : null),
    [thread],
  );
  return useMemo(() => {
    if (continuation === null) return null;
    const reachable = readEnvironmentConnection(continuation.targetEnvironmentId) !== null;
    return {
      id: "continued-elsewhere",
      variant: "info",
      icon: <ArrowRightLeftIcon />,
      title: `Moved to ${continuation.machineLabel}`,
      description:
        "This thread continues there. The original stays here, archived with its checkout; unarchive it to keep working on this machine.",
      ...(reachable
        ? {
            actions: (
              <Button
                size="xs"
                data-testid="continued-elsewhere-open"
                onClick={() =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(
                      scopeThreadRef(continuation.targetEnvironmentId, continuation.targetThreadId),
                    ),
                  })
                }
              >
                Open
              </Button>
            ),
          }
        : {}),
    };
  }, [continuation, navigate]);
}
