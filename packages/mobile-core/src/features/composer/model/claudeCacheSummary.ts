import type { ClaudeCacheObservation } from "@ryco/contracts";
import { formatTokenCount } from "@ryco/shared/tokenCount";

import { relativeTime } from "../../../model/relativeTime.ts";
import type { ThreadTexts } from "../../thread/texts.ts";

/**
 * Claude's observed prompt cache, as the phone shows it with what fills a chat's context window
 * (web's context meter shows the same counters, "Prompt cache"). Observations only: never a claim
 * about the next request.
 */
const summaryValues = (observation: ClaudeCacheObservation) => ({
  read: formatTokenCount(observation.cacheReadInputTokens),
  written: formatTokenCount(observation.cacheWriteInputTokens),
});

export const claudeCacheSummaryLabel = (observation: ClaudeCacheObservation, t: ThreadTexts) =>
  t("cache.summary", summaryValues(observation));

export interface ClaudeCacheDetailView {
  /** "128k read · 4.1k written · 2k uncached" */
  readonly headline: string;
  /** "Last request 3m ago · 5m write lifetime" */
  readonly lastRequest: string;
  /** Cumulative main-loop totals, a different scope from the request above. */
  readonly totals: string | null;
  readonly caveat: string;
}

export function buildClaudeCacheDetail(
  observation: ClaudeCacheObservation,
  t: ThreadTexts,
): ClaudeCacheDetailView {
  const age = relativeTime(observation.observedAt);
  const totals = observation.mainLoopTotals;
  return {
    headline: t("cache.headline", {
      ...summaryValues(observation),
      uncached: formatTokenCount(observation.directInputTokens),
    }),
    lastRequest: [
      age === "<1m" ? t("cache.requestNow") : t("cache.requestAgo", { age }),
      ...(observation.observedTtlSeconds
        ? [t("cache.lifetime", { minutes: Math.round(observation.observedTtlSeconds / 60) })]
        : []),
    ].join(" · "),
    totals: totals
      ? t("cache.totals", {
          read: formatTokenCount(totals.cacheReadInputTokens),
          written: formatTokenCount(totals.cacheWriteInputTokens),
          uncached: formatTokenCount(totals.directInputTokens),
          output: formatTokenCount(totals.outputTokens),
        })
      : null,
    caveat: t("cache.caveat"),
  };
}
