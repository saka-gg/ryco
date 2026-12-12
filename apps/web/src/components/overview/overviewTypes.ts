import type { SubagentStopAction } from "@ryco/client-runtime/state/session/subagentStop";
import type {
  EnvironmentId,
  SourceControlChangeRequestMergeability,
  ThreadId,
  ThreadPullRequestWatchShell,
  WorktreePullRequestLink,
} from "@ryco/contracts";
import type { ReactNode } from "react";

import type { ActivePlanState, LatestProposedPlanState } from "../../session-logic";
import type { AgentPanelModel, ThreadSubagentView } from "../../threadWorkspaceViewModel";
import type { OverviewWorkflowCheckRow } from "../overviewPullRequestChecks.logic";
import type { OverviewErrorInfo } from "./overviewErrors.logic";
import type { PrCheckStatusView } from "../projectExplorer/prCheckStatus";
import type { WorkspacePullRequestsPopoverProps } from "../worktrees/WorkspacePullRequestsPopover";

export interface OverviewPanelItem {
  label: string;
  value: string;
  detail?: string;
  additions?: number;
  deletions?: number;
  breakdown?: ReadonlyArray<{
    label: string;
    value: string;
    detail?: string;
    additions?: number;
    deletions?: number;
    muted?: boolean;
  }>;
  action?: "files" | "review";
  icon?: "changes";
}

export type OverviewPullRequestCheckRun = OverviewWorkflowCheckRow;

/**
 * The thread's workspace as the "Link pull request…" popover edits it, for a
 * workspace whose links can change (`useWorkspacePullRequestEditing().supported`).
 */
export type OverviewPullRequestLinking = Pick<
  WorkspacePullRequestsPopoverProps,
  | "environmentId"
  | "worktreeId"
  | "cwd"
  | "workspaceTitle"
  | "workspaceBranch"
  | "links"
  | "storedNumbers"
  | "shownNumber"
  | "canEdit"
  | "onOpenPullRequest"
>;

/** The thread an overview belongs to, with the pull request watches its shell carries. */
export interface OverviewPullRequestWatch {
  readonly threadId: ThreadId;
  readonly watches: ThreadPullRequestWatchShell | undefined;
}

export interface OverviewPullRequestState {
  /**
   * Pull request number. Absent when the state carries only branch-level CI
   * checks (e.g. the default branch has no pull request); PR-specific UI keys
   * off this being present.
   */
  number?: number;
  /** Pull request title. Absent for branch-only checks (see {@link number}). */
  title?: string;
  url?: string;
  state?: string;
  isDraft?: boolean;
  commentsCount?: number;
  /** Count of reviewers who have approved (from change-request participants). */
  reviewsApproved?: number;
  /** Count of reviewers from whom a review has been requested. */
  reviewsRequested?: number;
  checkStatus: PrCheckStatusView | null;
  checksLoading: boolean;
  /** Classified source-control fetch error (transient vs terminal), if any. */
  checksError?: OverviewErrorInfo;
  mergeability?: SourceControlChangeRequestMergeability;
  /** The host stack the pull request sits in (GitHub stacks of two or more layers). */
  stack?: { readonly number: number; readonly position: number; readonly size: number } | null;
  hasMergeConflicts: boolean;
  activeCheckCount: number;
  runs: ReadonlyArray<OverviewPullRequestCheckRun>;
  latestRuns: ReadonlyArray<OverviewPullRequestCheckRun>;
}

/**
 * Per-file git change type, mirroring the porcelain status letters.
 * M = modified, A = added, D = deleted, R = renamed, C = copied, T = type change.
 */
export type OverviewFileStatus = "M" | "A" | "D" | "R" | "C" | "T";

/** Where a changed file currently lives relative to the branch. */
export type OverviewFileCategory = "local" | "committed";

export interface OverviewChangedFile {
  path: string;
  insertions: number;
  deletions: number;
  /**
   * "local" = has uncommitted working-tree changes; "committed" = already
   * committed on the branch. Undefined when the source can't distinguish (the
   * list is then rendered flat).
   */
  category?: OverviewFileCategory | undefined;
  /**
   * Single-letter change type shown as the colored M/A/D tag. Optional because
   * the current `VcsStatusResult.workingTree.files` contract does not yet carry
   * it (see the note in chat/useChatOverviewModel).
   */
  status?: OverviewFileStatus | undefined;
  /** Whether the file is staged for commit. Undefined when unknown. */
  staged?: boolean | undefined;
  /** Whether the file has unresolved merge conflicts. Undefined when unknown. */
  hasConflict?: boolean | undefined;
}

export interface OverviewChanges {
  files: ReadonlyArray<OverviewChangedFile>;
  insertions: number;
  deletions: number;
  refName: string | null;
  aheadCount: number;
  behindCount: number;
  /** Undefined until the remote half has answered. A branch without an upstream may still have been pushed. */
  hasUpstream?: boolean | undefined;
  upstreamRef?: string | null | undefined;
  /** Commits ahead of the default branch — what a first push would publish. */
  aheadOfDefaultCount?: number | undefined;
}

/**
 * Which parts of the overview's live data have answered for this checkout.
 * Until they have, their fields hold placeholders (no upstream, 0 ahead, no
 * pull request) that must not be read as real values.
 */
export interface OverviewDataReadiness {
  /** Git status carries its remote half: upstream, ahead / behind and the change request. */
  readonly remoteStatus: boolean;
  /** The change-request lookup has answered, so a missing pull request means "none". */
  readonly pullRequestLookup: boolean;
}

export type OverviewPanelMode = "floating" | "sheet" | "sidebar";

/** The data and callbacks rendered by the overview panel's Status Board. */
export interface OverviewLayoutProps {
  activePlan: ActivePlanState | null;
  activeProposedPlan: LatestProposedPlanState | null;
  changes?: OverviewChanges | undefined;
  overviewItems?: ReadonlyArray<OverviewPanelItem> | undefined;
  pullRequest?: OverviewPullRequestState | null | undefined;
  /** The workspace's other pull requests (not the one shown), current first. */
  otherPullRequests?: ReadonlyArray<WorktreePullRequestLink> | undefined;
  onRefreshPullRequest?: (() => void) | undefined;
  /** Links pull requests to the thread's workspace (desktop crown); absent where none can be. */
  pullRequestLinking?: OverviewPullRequestLinking | undefined;
  /** The thread's server-side pull request watches (desktop crown): Auto-fix CI in Checks. */
  pullRequestWatch?: OverviewPullRequestWatch | undefined;
  /**
   * Opens a pull request in the workspace panel: the shown one without a
   * number, another one pinned. ⌘/Ctrl-click keeps the host link.
   */
  onOpenPullRequestInApp?: ((number?: number) => void) | undefined;
  /**
   * Opens one check run in the workspace panel's pull request reader, landing
   * on its job (or the Checks tab); ⌘/Ctrl-click keeps the host link.
   */
  onOpenPullRequestCheck?: ((check: OverviewPullRequestCheckRun) => void) | undefined;
  isRefreshingPullRequest?: boolean | undefined;
  subagents?: ReadonlyArray<ThreadSubagentView> | undefined;
  /**
   * The thread's runtime agents grouped into workflows and direct agents. When
   * set, the crown's agents section renders it instead of {@link subagents}.
   */
  agentPanelModel?: AgentPanelModel | undefined;
  /** Opens one runtime agent's transcript in the workspace panel's Agents tab. */
  onOpenAgent?: ((agentId: string) => void) | undefined;
  /** Opens the Agents tab focused on one workflow. */
  onOpenAgentsWorkflow?: ((workflowId: string) => void) | undefined;
  /** Stop for the thread's native agents; without it the agent rows offer none. */
  stopAgent?: SubagentStopAction | undefined;
  sourceControlActions?: ReactNode | undefined;
  branchControl?: ReactNode | undefined;
  environmentId: EnvironmentId;
  markdownCwd: string | undefined;
  workspaceRoot: string | undefined;
  onOpenFiles?: (() => void) | undefined;
  onOpenReview?: (() => void) | undefined;
  onOpenSubagent?: ((subagent: ThreadSubagentView) => void) | undefined;
}
