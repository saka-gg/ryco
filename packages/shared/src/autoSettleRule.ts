/**
 * The automatic settlement rule's default, apart from the settlement logic (`threadSettlement.ts`):
 * an app reads it before it shows a thread.
 */
import { DEFAULT_SIDEBAR_AUTO_SETTLE_AFTER_DAYS } from "@ryco/contracts/settings";
import type { SidebarAutoSettleAfterDays } from "@ryco/contracts";

/** Missing preferences use the shared default; null is an explicit opt-out. */
export function resolveAutoSettleAfterDays(
  value: SidebarAutoSettleAfterDays | undefined,
): SidebarAutoSettleAfterDays {
  return value === undefined ? DEFAULT_SIDEBAR_AUTO_SETTLE_AFTER_DAYS : value;
}
