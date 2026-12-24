import type { ClaudeCacheReviewPresentation } from "@ryco/client-runtime/state/composer";
import type { ClaudeCacheObservation } from "@ryco/contracts";

type ClaudeCacheReview = Parameters<ClaudeCacheReviewPresentation["review"]>[0];

export const CLAUDE_CACHE_REVIEW_TITLE = "Review large Claude resume";

export function describeObservedClaudeCache(evidence: ClaudeCacheObservation): string {
  return `Observed ${new Date(evidence.observedAt).toLocaleString()}: ${evidence.directInputTokens.toLocaleString()} direct input, ${evidence.cacheReadInputTokens.toLocaleString()} cache reads, ${evidence.cacheWriteInputTokens.toLocaleString()} cache writes. ${evidence.mainLoopTotals ? `Cumulative main-loop output: ${evidence.mainLoopTotals.outputTokens.toLocaleString()} tokens (a different scope from this request). ` : ""}Subagent usage is separate. Next-request cache availability is unknown; savings are not guaranteed. ${evidence.observedTtlSeconds ? `This write reported a ${evidence.observedTtlSeconds / 60}-minute lifetime.` : "No cache lifetime was reported."}`;
}

/** What the review before a large Claude resume says. */
export function describeClaudeCacheReview(
  review: Pick<ClaudeCacheReview, "reason" | "observation" | "compactUnavailableReason">,
): string {
  return `${review.reason}\n\n${describeObservedClaudeCache(review.observation)} ${review.compactUnavailableReason ?? "Compaction summarizes context and can consume tokens."}\n\nSettings → Defaults turns this review on or off for this device.`;
}
