import type { ChangeRequestChecksOverall } from "@ryco/client-runtime/state/pull-request-review";

import type { ReviewPositionBlock } from "./reviewPositionModel.ts";
import type { PullRequestCheckRow } from "./pullRequestDetailModel.ts";
import type { PullRequestFreshness } from "./pullRequestFreshness.ts";
import type { PullRequestReviewerState } from "./pullRequestPeopleModel.ts";

/**
 * What the pull request screens of both phone apps say around an action: the
 * questions asked before a change goes out, and why something is not current.
 */

export interface PullRequestConfirmation {
  readonly title: string;
  readonly message: string;
  /** The button that sends it. */
  readonly confirm: string;
}

/** Asked before the one-tap approve: what goes out with it. */
export function approvePullRequestConfirmation(input: {
  readonly number: number;
  /** Line comments written on the reviewed head. */
  readonly comments: number;
  readonly outdatedNote: string | null;
  readonly summary: string;
}): PullRequestConfirmation {
  return {
    title: `Approve #${input.number}?`,
    message: [
      input.comments > 0
        ? `Sends an approving review with your ${input.comments} line ${input.comments === 1 ? "comment" : "comments"}.`
        : "Sends an approving review.",
      input.outdatedNote,
      input.summary.trim() ? "Includes your draft summary." : null,
    ]
      .filter((line) => line !== null)
      .join(" "),
    confirm: "Approve",
  };
}

export function updateBranchConfirmation(
  method: "merge" | "rebase" | undefined,
): PullRequestConfirmation {
  return {
    title: "Update the branch?",
    message:
      method === "rebase"
        ? "Rebases the branch onto its base. Anyone else working on it will need to pull."
        : "Merges the base branch into this branch.",
    confirm: "Update",
  };
}

/** The bar's Review button: "Review · 2" with line comments in the draft. */
export function reviewButtonLabel(sending: boolean, comments: number): string {
  if (sending) return "Sending…";
  return comments > 0 ? `Review · ${comments}` : "Review";
}

export function reviewCommentsNote(comments: number): string | null {
  return comments > 0
    ? `${comments} line ${comments === 1 ? "comment" : "comments"} will be sent with this review.`
    : null;
}

export const REVIEW_DRAFT_HIDDEN =
  "This device has no verified draft for this reviewer and repository. Check the active account and refresh.";

export function legacyReviewDraftNote(target: {
  readonly viewer: string;
  readonly url: string;
}): string {
  return `This older draft has no saved account. Check the text before using it as @${target.viewer} on ${target.url}.`;
}

/** "Jan 14, 10:05 AM", when a shown copy was saved. */
export function savedAtLabel(savedAt: number): string {
  return new Date(savedAt).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function freshnessNoticeText(savedAt: number | null, message: string): string {
  return savedAt === null ? message : `Saved ${savedAtLabel(savedAt)}. ${message}`;
}

export interface PullRequestReadNoticeModel {
  readonly savedAt: number | null;
  readonly message: string;
  readonly action: "retry" | "use-latest" | null;
}

export const READ_NOTICE_ACTION = { retry: "Retry", "use-latest": "Use latest" } as const;

/** Why the pull request on screen is not the latest, and what the reader can do about it. */
export function pullRequestReadNotice(input: {
  readonly freshness: PullRequestFreshness;
  readonly offlineLabel: string | null;
  readonly revisionChange: string | null;
}): PullRequestReadNoticeModel | null {
  const { freshness, offlineLabel, revisionChange } = input;
  if (offlineLabel) {
    return {
      savedAt: freshness.savedAt,
      message: `${offlineLabel} is offline. Reconnect for the latest review.`,
      action: null,
    };
  }
  if (freshness.message !== null) {
    return {
      savedAt: freshness.savedAt,
      message: freshness.message,
      action: freshness.state === "checking" ? null : "retry",
    };
  }
  return revisionChange ? { savedAt: null, message: revisionChange, action: "use-latest" } : null;
}

const POSITION_REASON: Readonly<Record<ReviewPositionBlock, string>> = {
  checking: "Checking the linked revision on this machine…",
  changed: "The head commit or base branch has changed since this link was copied.",
  unverified: "The linked revision couldn’t be verified. Reconnect and try again.",
  invalid: "The review link is incomplete or invalid.",
  commit: "The linked commit couldn’t be verified in this pull request.",
  file: "The linked file isn’t available in this revision.",
  line: "This line isn’t in the displayed diff for this revision.",
};

export function reviewPositionNotice(block: ReviewPositionBlock): {
  readonly title: string;
  readonly reason: string;
} {
  return {
    title: block === "checking" ? "Checking review link" : "Review position unavailable",
    reason: POSITION_REASON[block],
  };
}

export const REVIEWER_STATE_SYMBOL: Readonly<Record<PullRequestReviewerState, string>> = {
  approved: "checkmark.circle.fill",
  "changes-requested": "exclamationmark.bubble.fill",
  commented: "bubble.left.fill",
  pending: "clock",
};

export const REVIEWER_STATE_WORD: Readonly<Record<PullRequestReviewerState, string>> = {
  approved: "approved",
  "changes-requested": "requested changes",
  commented: "commented",
  pending: "review requested",
};

/** "Passed · 2m 11s · Required · CI". */
export function checkRowDetail(row: PullRequestCheckRow): string {
  return [
    row.stateLabel,
    row.duration,
    row.required ? "Required" : null,
    row.workflowName !== row.label ? row.workflowName : null,
  ]
    .filter((part) => part !== null && part !== "")
    .join(" · ");
}

export function moreRepliesNote(count: number): string | null {
  return count > 0 ? `${count} more ${count === 1 ? "reply" : "replies"} on the host` : null;
}

/** What a check's picture means, for VoiceOver. */
export const CHECKS_OVERALL_WORD: Readonly<Record<ChangeRequestChecksOverall, string>> = {
  passing: "Checks passed",
  failing: "Checks failing",
  pending: "Checks running",
  none: "No checks",
};
