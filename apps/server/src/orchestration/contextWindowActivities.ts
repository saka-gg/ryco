import type { OrchestrationThreadActivity } from "@ryco/contracts";
import { isUsableContextUsage } from "@ryco/shared/threadActivity";

/**
 * Context-window updates are current-context gauges rather than timeline history.
 * Keep the newest usable value while preserving every non-context activity in
 * its original order. A malformed newer update must not shadow an older valid
 * value.
 */
export function pruneStaleContextWindowActivities(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): ReadonlyArray<OrchestrationThreadActivity> {
  let latestValidIndex = -1;
  for (let index = activities.length - 1; index >= 0; index -= 1) {
    const activity = activities[index];
    if (activity !== undefined && isUsableContextUsage(activity)) {
      latestValidIndex = index;
      break;
    }
  }

  return activities.filter(
    (activity, index) => activity.kind !== "context-window.updated" || index === latestValidIndex,
  );
}
