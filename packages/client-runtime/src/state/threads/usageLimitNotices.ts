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
  /**
   * A new draft whose default's account is out of usage opened on another account or provider,
   * or nothing else can take it: the composer only informs.
   */
  | "new-thread-fallback"
  /**
   * A new draft kept its default and the composer offers another provider with usage left, as the
   * owner chose with "Offer another provider" (`newThreadsProviderFallback: "offer"`).
   */
  | "new-thread-offer";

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
 * The notice of a new draft's usage fallback (`NewDraftUsageFallback.action`): an offer of another
 * provider, or information about a switch or about nothing else being able to take the thread.
 */
export function newThreadUsageFallbackNotice(
  action: "switched" | "offered" | "none",
): UsageLimitNotice {
  return action === "offered" ? "new-thread-offer" : "new-thread-fallback";
}

/**
 * How a chat shows a usage-limit notice, given the device's "Usage-limit warnings" preference
 * (`ClientSettings.usageLimitWarnings` on web and desktop, the app's own preference on mobile).
 * With warnings off, the warnings are hidden, but a limit that stops the thread is still
 * explained, compactly: the person must see why their thread stopped and why follow-ups wait.
 * An offer of another provider for a new thread still shows in full: the owner chose "offer" in
 * its own setting, and an offer is an action, not a warning.
 */
export function usageLimitNoticePresentation(
  notice: UsageLimitNotice,
  warningsEnabled: boolean,
): UsageLimitNoticePresentation {
  if (warningsEnabled || notice === "new-thread-offer") return "full";
  return notice === "limit-reached" ? "compact" : "hidden";
}
