import type { ChangeRequest } from "@ryco/contracts";

import { summarizeChangeRequestChecks } from "./checks.ts";
import { epochMillis, sameLogin } from "./internal.ts";

export type ChangeRequestListGroupKey = "needs-your-review" | "yours" | "others";

export interface ChangeRequestListGroup<T> {
  readonly key: ChangeRequestListGroupKey;
  readonly label: string;
  /** Ranked by merge readiness (or by search relevance while searching). */
  readonly entries: ReadonlyArray<T>;
}

/**
 * Merge-readiness tiers, best first. A known conflict is never ready, whatever
 * its checks or reviews say, so it always sorts last.
 */
export type ChangeRequestReadinessTier =
  | "ready" // open, green, approved
  | "green" // open, green, still waiting on a verdict
  | "open" // everything else that is open and not a draft
  | "draft"
  | "finished" // merged or closed
  | "conflicting";

const TIER_RANK: Record<ChangeRequestReadinessTier, number> = {
  ready: 0,
  green: 1,
  open: 2,
  draft: 3,
  finished: 4,
  conflicting: 5,
};

const GROUP_LABELS: Record<ChangeRequestListGroupKey, string> = {
  "needs-your-review": "Needs your review",
  yours: "Yours",
  others: "Others",
};

type RankableChangeRequest = Pick<
  ChangeRequest,
  | "number"
  | "state"
  | "isDraft"
  | "mergeability"
  | "mergeStateStatus"
  | "reviewDecision"
  | "checkRollup"
  | "additions"
  | "deletions"
  | "updatedAt"
  | "createdAt"
>;

type SearchableChangeRequest = Pick<
  ChangeRequest,
  "number" | "title" | "headRefName" | "baseRefName" | "author" | "labels"
> & {
  /** Cross-repository results show their repository and the account that reported them. */
  readonly repositoryLabel?: string;
  readonly viewerLogin?: string | null;
};

export function changeRequestReadinessTier(
  entry: RankableChangeRequest,
): ChangeRequestReadinessTier {
  if (entry.mergeability === "conflicting" || entry.mergeStateStatus === "dirty") {
    return "conflicting";
  }
  if (entry.state !== "open") return "finished";
  if (entry.isDraft === true || entry.mergeStateStatus === "draft") return "draft";
  // A merge the host refuses (behind, or a rule it enforces) is not ready, whatever else is green.
  if (entry.mergeStateStatus === "blocked" || entry.mergeStateStatus === "behind") return "open";
  // No checks reported is not a failure: a repository without CI is green.
  const overall = summarizeChangeRequestChecks(entry.checkRollup).overall;
  const green = overall === "passing" || overall === "none";
  if (green && entry.reviewDecision === "approved") return "ready";
  if (green && entry.reviewDecision !== "changes_requested") return "green";
  return "open";
}

function diffSize(entry: RankableChangeRequest): number | null {
  if (entry.additions === undefined && entry.deletions === undefined) return null;
  const size = (entry.additions ?? 0) + (entry.deletions ?? 0);
  return size > 0 ? size : null;
}

function recency(entry: RankableChangeRequest): number {
  return epochMillis(entry.updatedAt) ?? epochMillis(entry.createdAt) ?? 0;
}

/**
 * Tier first; within a tier measured diffs before unknown sizes, smaller diffs
 * first, then the most recently updated.
 */
export function compareByMergeReadiness(
  left: RankableChangeRequest,
  right: RankableChangeRequest,
): number {
  return (
    TIER_RANK[changeRequestReadinessTier(left)] - TIER_RANK[changeRequestReadinessTier(right)] ||
    compareWithinTier(left, right)
  );
}

function compareWithinTier(left: RankableChangeRequest, right: RankableChangeRequest): number {
  const leftSize = diffSize(left);
  const rightSize = diffSize(right);
  if (leftSize === null && rightSize !== null) return 1;
  if (leftSize !== null && rightSize === null) return -1;
  if (leftSize !== null && rightSize !== null && leftSize !== rightSize) {
    return leftSize - rightSize;
  }
  return recency(right) - recency(left) || right.number - left.number;
}

/** A tier can summarize hundreds of check runs. Compute it at most once per
 * row in this sort and only when two rows tie on search relevance. */
function readinessComparator() {
  const tiers = new Map<RankableChangeRequest, number>();
  const rank = (entry: RankableChangeRequest) => {
    const known = tiers.get(entry);
    if (known !== undefined) return known;
    const tier = TIER_RANK[changeRequestReadinessTier(entry)];
    tiers.set(entry, tier);
    return tier;
  };
  return (left: RankableChangeRequest, right: RankableChangeRequest) =>
    rank(left) - rank(right) || compareWithinTier(left, right);
}

export function rankChangeRequestsByMergeReadiness<T extends RankableChangeRequest>(
  entries: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return entries.toSorted(readinessComparator());
}

export interface RankChangeRequestsOptions<T> {
  /**
   * Whether the viewer's review is requested. The list rows do not carry this,
   * so callers derive it, e.g. from a parallel `involvement: "review-requested"`
   * list query (see `reviewRequestedPredicate`).
   */
  readonly isReviewRequested?: (entry: T) => boolean;
  /**
   * Whether the row is the viewer's own. Overrides the `viewerLogin` comparison,
   * for lists whose rows come from several accounts (pull requests across nodes).
   */
  readonly isOwn?: (entry: T) => boolean;
  /** When set, rows are filtered by and ranked on relevance to this query. */
  readonly query?: string;
}

/**
 * Groups a list for the viewer — needs your review, yours (drafts included,
 * ranked below ready work), others — and ranks each group by merge readiness.
 * Empty groups are omitted. Without a viewer login (or `isOwn`) no row is the
 * viewer's own.
 */
export function rankChangeRequests<T extends RankableChangeRequest & SearchableChangeRequest>(
  list: ReadonlyArray<T>,
  viewerLogin: string | null | undefined,
  options?: RankChangeRequestsOptions<T>,
): ReadonlyArray<ChangeRequestListGroup<T>> {
  const query = options?.query?.trim() ?? "";
  const buckets: Record<ChangeRequestListGroupKey, T[]> = {
    "needs-your-review": [],
    yours: [],
    others: [],
  };
  // Every group has the same ordering. Keep the results' order after grouping
  // instead of parsing and scoring the same text on every comparison.
  const candidates = query.length > 0 ? searchChangeRequests(list, query) : list;
  const isOwn = options?.isOwn ?? ((entry: T) => sameLogin(entry.author, viewerLogin));
  for (const entry of candidates) {
    if (isOwn(entry)) buckets.yours.push(entry);
    else if (options?.isReviewRequested?.(entry) === true) buckets["needs-your-review"].push(entry);
    else buckets.others.push(entry);
  }
  const rank = (entries: ReadonlyArray<T>): ReadonlyArray<T> =>
    query.length > 0 ? entries : rankChangeRequestsByMergeReadiness(entries);
  return (["needs-your-review", "yours", "others"] as const)
    .filter((key) => buckets[key].length > 0)
    .map((key) => ({ key, label: GROUP_LABELS[key], entries: rank(buckets[key]) }));
}

/** Membership test built from a review-requested list, for `isReviewRequested`. */
export function reviewRequestedPredicate(
  reviewRequested: ReadonlyArray<Pick<ChangeRequest, "number">> | null | undefined,
): (entry: Pick<ChangeRequest, "number">) => boolean {
  const numbers = new Set((reviewRequested ?? []).map((entry) => entry.number));
  return (entry) => numbers.has(entry.number);
}

// ── Search ──────────────────────────────────────────────────────────────

export interface ChangeRequestSearchQuery {
  /** Set when the query names one change request: `#123`, `123`, or a pasted URL. */
  readonly number: number | null;
  /** Lower-cased free-text terms; every term must match somewhere. */
  readonly terms: ReadonlyArray<string>;
  readonly text: string;
}

const CHANGE_REQUEST_URL_PATTERNS: ReadonlyArray<RegExp> = [
  /\/pulls?\/(\d+)(?:[/?#]|$)/u, // GitHub, Forgejo/Gitea
  /\/-\/merge_requests\/(\d+)(?:[/?#]|$)/u, // GitLab
  /\/merge_requests\/(\d+)(?:[/?#]|$)/u,
  /\/pull-requests\/(\d+)(?:[/?#]|$)/u, // Bitbucket
  /\/pullrequest\/(\d+)(?:[/?#]|$)/iu, // Azure DevOps
];

export function parseChangeRequestSearchQuery(raw: string): ChangeRequestSearchQuery {
  const text = raw.trim();
  if (/^https?:\/\//iu.test(text)) {
    for (const pattern of CHANGE_REQUEST_URL_PATTERNS) {
      const match = pattern.exec(text);
      if (match?.[1]) return { number: Number(match[1]), terms: [], text };
    }
  }
  const numberMatch = /^#?(\d+)$/u.exec(text);
  if (numberMatch?.[1]) return { number: Number(numberMatch[1]), terms: [], text };
  return {
    number: null,
    terms: text
      .toLowerCase()
      .split(/\s+/u)
      .filter((term) => term.length > 0),
    text,
  };
}

/**
 * Relevance of a row to a query, 0 for no match. Coarse on purpose: "this is
 * the one" (number / exact title), "the title says so", "every word appears
 * somewhere the row shows".
 */
export function scoreChangeRequestMatch(entry: SearchableChangeRequest, raw: string): number {
  return scoreParsedMatch(entry, parseChangeRequestSearchQuery(raw));
}

function scoreParsedMatch(entry: SearchableChangeRequest, query: ChangeRequestSearchQuery): number {
  if (query.number !== null) return entry.number === query.number ? 100 : 0;
  if (query.terms.length === 0) return 1;
  const needle = query.terms.join(" ");
  const title = entry.title.toLowerCase();
  const head = entry.headRefName.toLowerCase();
  const author = entry.author?.toLowerCase() ?? "";
  const labels = (entry.labels ?? []).map((label) => label.name.toLowerCase());
  const haystack = [
    `#${entry.number}`,
    title,
    head,
    entry.baseRefName.toLowerCase(),
    author,
    ...labels,
  ];
  if (entry.repositoryLabel) haystack.push(entry.repositoryLabel.toLowerCase());
  if (entry.viewerLogin) haystack.push(`@${entry.viewerLogin.toLowerCase()}`);
  if (!query.terms.every((term) => haystack.some((field) => field.includes(term)))) return 0;
  if (title === needle) return 90;
  if (title.includes(needle)) return 80;
  if (query.terms.every((term) => title.includes(term))) return 70;
  if (head.includes(needle)) return 60;
  if (author === needle || author.includes(needle)) return 50;
  if (labels.some((label) => label === needle)) return 40;
  return 20;
}

/** Filters by query and orders by relevance, then merge readiness. */
export function searchChangeRequests<T extends SearchableChangeRequest & RankableChangeRequest>(
  list: ReadonlyArray<T>,
  query: string,
): ReadonlyArray<T> {
  if (query.trim().length === 0) return list;
  const parsed = parseChangeRequestSearchQuery(query);
  const compare = readinessComparator();
  return list
    .map((entry) => ({ entry, score: scoreParsedMatch(entry, parsed) }))
    .filter(({ score }) => score > 0)
    .toSorted((left, right) => right.score - left.score || compare(left.entry, right.entry))
    .map(({ entry }) => entry);
}
