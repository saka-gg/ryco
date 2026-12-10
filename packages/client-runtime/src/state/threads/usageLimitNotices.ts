import type { UsageLimitPhase } from "@ryco/shared/usageLimit";

/**
 * The usage-limit notices a chat can show. Only a limit that still holds stops anything: the
 * thread is stopped and its queued follow-ups wait for the reset. The others are warnings.
 */
export type UsageLimitNotice =
  /** A usage limit stopped the thread and has not reset; queued follow-ups wait for the reset. */
  | "limit-reached"
  /** The limit that stopped the thread has reset; nothing waits on it any more. */
  | "limit-reset"
  /** A new draft opened on another account or model because its default's account is out of usage. */
  | "new-thread-fallback";

/**
 * - `full`: the banner with its explanation and actions.
 * - `compact`: the title and the reset line only, without actions.
 * - `hidden`: nothing.
 */
export type UsageLimitNoticePresentation = "full" | "compact" | "hidden";

/** The notice a usage-limit banner of the given phase shows. */
export function usageLimitBannerNotice(phase: UsageLimitPhase): UsageLimitNotice {
  return phase === "limited" ? "limit-reached" : "limit-reset";
}

/**
 * How a chat shows a usage-limit notice, given the device's "Usage-limit warnings" preference
 * (`ClientSettings.usageLimitWarnings` on web and desktop, the app's own preference on mobile).
 * With warnings off, the warnings are hidden, but a limit that stops the thread is still
 * explained, compactly: the person must see why their thread stopped and why follow-ups wait.
 */
export function usageLimitNoticePresentation(
  notice: UsageLimitNotice,
  warningsEnabled: boolean,
): UsageLimitNoticePresentation {
  if (warningsEnabled) return "full";
  return notice === "limit-reached" ? "compact" : "hidden";
}
