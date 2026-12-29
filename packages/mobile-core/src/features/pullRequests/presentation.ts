import type {
  ChangeRequestChecksOverall,
  PullRequestReadinessTone,
} from "@ryco/client-runtime/state/pull-request-review";
import type { SourceControlLabel } from "@ryco/contracts";

import { relativeTime } from "../../model/relativeTime.ts";
import { describeCheckCounts } from "./model/pullRequestCheckRingModel.ts";
import { CHECKS_OVERALL_WORD } from "./model/pullRequestConfirmations.ts";
import {
  pullRequestLabelColor,
  pullRequestReviewGlyph,
  type PullRequestGlyphTone,
  type PullRequestStateGlyph,
} from "./model/pullRequestGlyphModel.ts";
import type { PullRequestCheckCounts, PullRequestRowReview } from "./model/pullRequestListModel.ts";

/** The shapes both topics send. */

export type Tone = PullRequestReadinessTone;

const STATE_TONE: Readonly<Record<PullRequestGlyphTone, Tone>> = {
  open: "success",
  draft: "neutral",
  merged: "merged",
  closed: "danger",
};

export const stateGlyph = ({ symbol, tone, label }: PullRequestStateGlyph) => ({
  symbol,
  tone: STATE_TONE[tone],
  label,
});

export function reviewGlyph(review: PullRequestRowReview) {
  const { symbol, tone, label } = pullRequestReviewGlyph(review);
  return { symbol, tone: tone === "muted" ? ("neutral" as const) : tone, label };
}

const CHECK_GLYPH: Readonly<
  Record<ChangeRequestChecksOverall, { readonly symbol: string; readonly tone: Tone }>
> = {
  passing: { symbol: "checkmark.circle.fill", tone: "success" },
  failing: { symbol: "xmark.circle.fill", tone: "danger" },
  pending: { symbol: "circle.dotted", tone: "progress" },
  none: { symbol: "circle", tone: "neutral" },
};

export const checkGlyph = (overall: ChangeRequestChecksOverall) => ({
  ...CHECK_GLYPH[overall],
  label: CHECKS_OVERALL_WORD[overall],
});

export const checkCounts = (counts: PullRequestCheckCounts) => ({
  total: counts.total,
  passed: counts.passed,
  failed: counts.failed,
  running: counts.running,
  description: describeCheckCounts(counts),
});

export const labelOf = (label: SourceControlLabel) => ({
  name: label.name,
  color: pullRequestLabelColor(label.color),
});

export const diffStats = (additions: number | null, deletions: number | null) =>
  additions === null && deletions === null
    ? null
    : { additions: additions ?? 0, deletions: deletions ?? 0 };

export const mention = (login: string | null | undefined) => (login ? `@${login}` : null);

export const timeLabel = (atMs: number | null) =>
  atMs === null ? null : relativeTime(new Date(atMs).toISOString());
