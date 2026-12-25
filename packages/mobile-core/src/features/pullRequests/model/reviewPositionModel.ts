import { reviewRevisionStatus } from "@ryco/client-runtime/state/pull-request-review";
import type { SourceControlChangeRequestDetail } from "@ryco/contracts";

import type { MobileQueryResult } from "../../../persistence/mobileQueryCache.ts";
import type { PullRequestDetailTab, PullRequestDiffReadStatus } from "./pullRequestDetailModel.ts";
import type { PullRequestDiffRow } from "./pullRequestDiffModel.ts";
import type {
  PullRequestDiffAnchor,
  PullRequestFileDiffItem,
} from "./pullRequestFileReviewModel.ts";

/** Query strings and wildcards come from the navigation linker, never from a privileged caller. */
export type ReviewRouteParams = {
  readonly tab?: string | undefined;
  readonly reviewHead?: string | undefined;
  readonly reviewBase?: string | undefined;
  readonly reviewTarget?: string | undefined;
  readonly commit?: string | undefined;
  readonly line?: string | undefined;
  readonly side?: string | undefined;
};

export type ReviewPositionBlock =
  | "checking"
  | "unverified"
  | "changed"
  | "invalid"
  | "commit"
  | "file"
  | "line";

export function reviewTab(tab: string | undefined): PullRequestDetailTab {
  return tab === "checks" || tab === "commits" || tab === "files" ? tab : "conversation";
}

export function reviewAnchor(params: ReviewRouteParams): PullRequestDiffAnchor | null {
  if (
    typeof params.line !== "string" ||
    !/^[1-9]\d*$/u.test(params.line) ||
    !Number.isSafeInteger(Number(params.line))
  )
    return null;
  if (params.side !== undefined && params.side !== "left" && params.side !== "right") return null;
  return { line: Number(params.line), side: params.side ?? "right" };
}

type PositionRead = Pick<
  MobileQueryResult<SourceControlChangeRequestDetail>,
  "data" | "error" | "savedAt" | "fromCurrentSession" | "isFetching"
>;

type RawReviewRouteParams = Partial<Record<keyof ReviewRouteParams, unknown>>;

/** Repeated query parameters may arrive as arrays even on a typed route. */
function hasSingleValues(params: RawReviewRouteParams): params is ReviewRouteParams {
  const { reviewHead, reviewBase, reviewTarget, commit, line, side, tab } = params;
  return [reviewHead, reviewBase, reviewTarget, commit, line, side, tab].every(
    (value) => value === undefined || (typeof value === "string" && value.length > 0),
  );
}

/**
 * An ordinary unpinned route may show saved content. A review position must first
 * match the detail for this PR on this socket. A commit must be in that detail.
 * This only permits navigation. Review actions retain their own live viewer checks.
 */
export function reviewPositionBlock(input: {
  readonly params: RawReviewRouteParams;
  readonly number: number | null;
  readonly fileRoute: boolean;
  readonly detail: PositionRead;
  readonly commitDiffs: boolean;
}): ReviewPositionBlock | null {
  const { params, detail, number, fileRoute } = input;
  if (!hasSingleValues(params)) return "invalid";
  const { reviewHead, reviewBase, reviewTarget, commit, line, side, tab } = params;
  if (tab !== undefined && (reviewTab(tab) !== tab || (fileRoute && tab !== "files")))
    return "invalid";
  if (commit && !fileRoute && tab !== "files") return "invalid";
  const anchored = line !== undefined || side !== undefined;
  if (anchored && (!fileRoute || !reviewAnchor(params))) return "invalid";
  if (reviewHead === undefined)
    return reviewBase === undefined && reviewTarget === undefined && !commit && !anchored
      ? null
      : "invalid";
  if (detail.error) return "unverified";
  if (!detail.fromCurrentSession || detail.savedAt !== null || !detail.data)
    return detail.isFetching ? "checking" : "unverified";
  if (detail.data.number !== number) return "changed";
  const status = reviewRevisionStatus(params, detail.data);
  if (status === "changed") return "changed";
  if (status !== "current") return "unverified";
  if (commit && (!input.commitDiffs || !detail.data.commits?.some((entry) => entry.oid === commit)))
    return "commit";
  return null;
}

/** Never translate a stale anchor onto the nearest line or the opposite diff side. */
export function locateReviewAnchor(
  rows: ReadonlyArray<PullRequestDiffRow>,
  items: ReadonlyArray<PullRequestFileDiffItem>,
  anchor: PullRequestDiffAnchor | null,
): { readonly rowIndex: number; readonly itemIndex: number } | null {
  if (!anchor) return null;
  const rowIndex = rows.findIndex(
    (row) => (anchor.side === "left" ? row.oldLine : row.newLine) === anchor.line,
  );
  if (rowIndex < 0) return null;
  const itemIndex = items.findIndex((item) => item.kind === "row" && item.index === rowIndex);
  return itemIndex < 0 ? null : { rowIndex, itemIndex };
}

/** A path or line is resolved against a verified patch. A stale patch never qualifies. */
export function reviewFilePositionBlock(input: {
  readonly block: ReviewPositionBlock | null;
  readonly pinned: boolean;
  readonly supported: boolean;
  readonly current: boolean;
  readonly status: PullRequestDiffReadStatus;
  readonly hasFile: boolean;
  readonly missingAnchor: boolean;
}): ReviewPositionBlock | null {
  if (input.block || !input.pinned) return input.block;
  if (!input.supported) return "unverified";
  if (input.status === "waiting" || input.status === "loading") return "checking";
  if (!input.current || input.status !== "ready") return "unverified";
  if (!input.hasFile) return "file";
  return input.missingAnchor ? "line" : null;
}

export function reviewParamsForDetail(
  detail: SourceControlChangeRequestDetail | null,
): ReviewRouteParams {
  if (!detail?.headSha) return {};
  return {
    reviewHead: detail.headSha,
    reviewTarget: detail.baseRefName,
    reviewBase: detail.baseSha,
  };
}
