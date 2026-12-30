import type { InboxEnvironment } from "../../chats/model/inboxModel.ts";
import { englishUsage, type UsageText } from "../texts.ts";

/** What decides whether a device is asked for its statistics and provider limits. */
export type StatisticsAccessEnvironment = Pick<InboxEnvironment, "connectionState" | "role">;

/**
 * Why this device is not asked for statistics or provider limits right now, or `null` when it is:
 * it must be connected, and this phone must have owner access there. A viewer's or operator's
 * session shows someone else's subscriptions. The Limits tab and the subscription usage widget
 * both follow this one rule.
 */
export function statisticsUnavailableKey(environment: StatisticsAccessEnvironment) {
  if (environment.connectionState !== "connected" && environment.connectionState !== "read-only")
    return "error.connect" as const;
  if (environment.role === "viewer" || environment.role === "operator")
    return "error.owner" as const;
  return null;
}

export function statisticsUnavailableReason(
  environment: StatisticsAccessEnvironment,
  { t }: UsageText = englishUsage,
): string | null {
  const key = statisticsUnavailableKey(environment);
  return key ? t(key) : null;
}
