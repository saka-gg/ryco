import { i18n } from "@ryco/client-runtime/i18n";
import { mobilePullRequestsMessages } from "@ryco/client-runtime/i18n/messages/mobilePullRequests";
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

export const pullRequestText = () =>
  i18n.translator(i18n.getSnapshot(), mobilePullRequestsMessages);

/** What the machine puts around the host's words: which operation, which command, which folder. */
const MACHINE_WORDS = [
  /Source control provider \S+ failed in \S+?: /gu,
  /Source control repository operation \S+ failed for \S+?: /gu,
  /Git command failed in .+? \((?:[A-Za-z]:|\/).*?\) - /gu,
  /VCS process failed in .+? exited with \d+ - /gu,
  /VCS (?:output decode|repository detection) failed in .+? - /gu,
];

/** The host's own words for a failure, each sentence once. */
export function hostReason<Text extends string | null>(text: Text): Text {
  if (text === null) return text;
  const t = pullRequestText();
  const plain = text
    .replace(/VCS process timed out in .+? after \d+ms/gu, t("host.timedOut"))
    .replace(/VCS process failed to spawn in \S+: .+/gu, t("host.notStarted"));
  const said = MACHINE_WORDS.reduce<string>((rest, words) => rest.replace(words, ""), plain)
    .split("\n")
    .map((line) => line.trim().replace(/^(?:fatal|error): /u, ""))
    .filter((line) => line !== "" && !/^[A-Za-z]+Error$/u.test(line));
  return ([...new Set(said)].join("\n") || text) as Text;
}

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

export function diffStats(additions: number | null, deletions: number | null) {
  if (additions === null && deletions === null) return null;
  const counts = { additions: additions ?? 0, deletions: deletions ?? 0 };
  return { ...counts, accessibilityLabel: pullRequestText()("detail.diff", counts) };
}

export const mention = (login: string | null | undefined) => (login ? `@${login}` : null);

export const timeLabel = (atMs: number | null) =>
  atMs === null ? null : relativeTime(new Date(atMs).toISOString());
