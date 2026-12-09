import * as Schema from "effect/Schema";
import {
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { SourceControlProviderError, SourceControlProviderInfo } from "./sourceControl.ts";
import { VcsDriverKind } from "./vcs.ts";
import { WorktreeCheckoutLocation, WorktreeId } from "./worktree.ts";
import { WorktreeSubmodules } from "./settings.ts";

const TrimmedNonEmptyStringSchema = TrimmedNonEmptyString;
const GIT_LIST_BRANCHES_MAX_LIMIT = 200;

/** A full Git commit id: 40 hex characters (SHA-1) or 64 (SHA-256), lowercase. */
export const GitCommitOid = Schema.String.check(
  Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
);
export type GitCommitOid = typeof GitCommitOid.Type;

// Domain Types

export const GitStackedAction = Schema.Literals([
  "commit",
  "push",
  "create_pr",
  "commit_push",
  "commit_push_pr",
]);
export type GitStackedAction = typeof GitStackedAction.Type;
export const GitActionProgressPhase = Schema.Literals(["branch", "commit", "push", "pr"]);
export type GitActionProgressPhase = typeof GitActionProgressPhase.Type;
export const GitActionProgressKind = /* @__PURE__ */ Schema.Literals([
  "action_started",
  "phase_started",
  "hook_started",
  "hook_output",
  "hook_finished",
  "action_finished",
  "action_failed",
]);
export type GitActionProgressKind = typeof GitActionProgressKind.Type;
export const GitActionProgressStream = Schema.Literals(["stdout", "stderr"]);
export type GitActionProgressStream = typeof GitActionProgressStream.Type;
const GitCommitStepStatus = Schema.Literals([
  "created",
  "skipped_no_changes",
  "skipped_not_requested",
]);
const GitPushStepStatus = Schema.Literals([
  "pushed",
  "skipped_not_requested",
  "skipped_up_to_date",
]);
const GitBranchStepStatus = Schema.Literals(["created", "skipped_not_requested"]);
const GitPrStepStatus = Schema.Literals(["created", "opened_existing", "skipped_not_requested"]);
const VcsStatusChangeRequestState = Schema.Literals(["open", "closed", "merged"]);
const GitPullRequestReference = TrimmedNonEmptyStringSchema;
const GitPullRequestState = Schema.Literals(["open", "closed", "merged"]);
const GitPreparePullRequestThreadMode = Schema.Literals(["local", "worktree"]);
export const GitRunStackedActionToastRunAction = Schema.Struct({
  kind: GitStackedAction,
});
export type GitRunStackedActionToastRunAction = typeof GitRunStackedActionToastRunAction.Type;
const GitRunStackedActionToastCta = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("none"),
  }),
  Schema.Struct({
    kind: Schema.Literal("open_pr"),
    label: TrimmedNonEmptyStringSchema,
    url: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("run_action"),
    label: TrimmedNonEmptyStringSchema,
    action: GitRunStackedActionToastRunAction,
  }),
]);
export type GitRunStackedActionToastCta = typeof GitRunStackedActionToastCta.Type;
const GitRunStackedActionToast = Schema.Struct({
  title: TrimmedNonEmptyStringSchema,
  description: Schema.optional(TrimmedNonEmptyStringSchema),
  cta: GitRunStackedActionToastCta,
});
export type GitRunStackedActionToast = typeof GitRunStackedActionToast.Type;

export const VcsRef = Schema.Struct({
  name: TrimmedNonEmptyStringSchema,
  isRemote: Schema.optional(Schema.Boolean),
  remoteName: Schema.optional(TrimmedNonEmptyStringSchema),
  current: Schema.Boolean,
  isDefault: Schema.Boolean,
  worktreePath: TrimmedNonEmptyStringSchema.pipe(Schema.NullOr),
});
export type VcsRef = typeof VcsRef.Type;

const VcsWorktree = Schema.Struct({
  path: TrimmedNonEmptyStringSchema,
  refName: TrimmedNonEmptyStringSchema,
});
const GitResolvedPullRequest = Schema.Struct({
  number: PositiveInt,
  title: TrimmedNonEmptyStringSchema,
  url: Schema.String,
  baseBranch: TrimmedNonEmptyStringSchema,
  headBranch: TrimmedNonEmptyStringSchema,
  state: GitPullRequestState,
});
export type GitResolvedPullRequest = typeof GitResolvedPullRequest.Type;

// RPC Inputs

/**
 * `summary` streams only what a branch badge shows — `refName`,
 * `sourceControlProvider`, `isDefaultRef`, `hasPrimaryRemote`, `hasUpstream`
 * and `pr` — without git status, diffs or a fetch. Its working tree and
 * ahead / behind counts are not computed and read as empty / zero. Servers
 * without it answer with full status.
 */
export const VcsStatusView = Schema.Literals(["full", "summary"]);
export type VcsStatusView = typeof VcsStatusView.Type;

export const VcsStatusInput = Schema.Struct({
  cwd: TrimmedNonEmptyStringSchema,
  automaticRemoteRefreshIntervalMs: Schema.optional(NonNegativeInt),
  view: Schema.optional(VcsStatusView),
});
export type VcsStatusInput = typeof VcsStatusInput.Type;

export const VcsPullInput = Schema.Struct({
  cwd: TrimmedNonEmptyStringSchema,
});
export type VcsPullInput = typeof VcsPullInput.Type;

/**
 * Commit exactly the index as it stands, without resetting or adding files,
 * and only while it is still the one `expectedRevision` (the `stagedRevision`
 * of a `vcs.readLocalChanges` read) was taken from. Servers without
 * `capabilities.stagedOnlyCommit` drop this key and commit every change.
 */
export const GitStagedOnlyCommit = Schema.Struct({
  expectedRevision: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
});
export type GitStagedOnlyCommit = typeof GitStagedOnlyCommit.Type;

export const GitRunStackedActionInput = Schema.Struct({
  actionId: TrimmedNonEmptyStringSchema,
  /**
   * The action keeps running on the node when this request's stream closes: the client
   * attaches again with `git.resumeStackedAction` and stops it with `git.cancelStackedAction`.
   * Only clients that can attach again send it, with a random UUID `actionId`. Servers without
   * `capabilities.recoverableGitActions` drop this key and stop the action with its request.
   */
  recoverable: Schema.optional(Schema.Boolean),
  cwd: TrimmedNonEmptyStringSchema,
  action: GitStackedAction,
  worktreeId: Schema.optional(WorktreeId),
  linkedIssueNumbers: Schema.optional(Schema.Array(PositiveInt)),
  commitMessage: Schema.optional(TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(10_000))),
  featureBranch: Schema.optional(Schema.Boolean),
  filePaths: Schema.optional(
    Schema.Array(TrimmedNonEmptyStringSchema).check(Schema.isMinLength(1)),
  ),
  stagedOnly: Schema.optional(GitStagedOnlyCommit),
  /**
   * Pull request text for `create_pr` / `commit_push_pr`; a missing one is generated. Servers
   * without `capabilities.pullRequestOptions` drop these keys and generate both.
   */
  prTitle: Schema.optional(TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(300))),
  prBody: Schema.optional(TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(60_000))),
  /** Open the pull request as a draft; a host that has no drafts fails instead. */
  prDraft: Schema.optional(Schema.Boolean),
  /**
   * `create_pr` with uncommitted changes the user chose to leave out: the pull request takes
   * the committed work only, instead of failing "Commit local changes before creating a PR."
   */
  allowDirtyWorkingTree: Schema.optional(Schema.Boolean),
}).check(
  Schema.makeFilter((input) =>
    input.stagedOnly === undefined || input.filePaths === undefined
      ? undefined
      : {
          path: ["stagedOnly"],
          issue: "a staged-only commit takes the index as it is; provide stagedOnly or filePaths",
        },
  ),
);
export type GitRunStackedActionInput = typeof GitRunStackedActionInput.Type;

/**
 * Attaches to a recoverable action again: the exact input it was started with. It replays the
 * action's current progress, then follows it to its end. It never starts an action.
 */
export const GitResumeStackedActionInput = GitRunStackedActionInput;
export type GitResumeStackedActionInput = typeof GitResumeStackedActionInput.Type;

export const GitCancelStackedActionInput = Schema.Struct({
  actionId: TrimmedNonEmptyStringSchema,
});
export type GitCancelStackedActionInput = typeof GitCancelStackedActionInput.Type;

/** `cancelled: false` when no running action of this client has the id. */
export const GitCancelStackedActionResult = Schema.Struct({
  cancelled: Schema.Boolean,
});
export type GitCancelStackedActionResult = typeof GitCancelStackedActionResult.Type;

export const VcsListRefsInput = Schema.Struct({
  fetchOrigin: Schema.optional(Schema.Boolean),
  originOnly: Schema.optional(Schema.Boolean),
  cwd: TrimmedNonEmptyStringSchema,
  query: Schema.optional(TrimmedNonEmptyStringSchema.check(Schema.isMaxLength(256))),
  cursor: Schema.optional(NonNegativeInt),
  limit: Schema.optional(
    PositiveInt.check(Schema.isLessThanOrEqualTo(GIT_LIST_BRANCHES_MAX_LIMIT)),
  ),
});
export type VcsListRefsInput = typeof VcsListRefsInput.Type;

/**
 * Fetches a new worktree's base from origin ahead of the first send, which then
 * reuses that fetch while it is in flight or recent instead of fetching again.
 * `refName` is the base the send will name (`origin/<branch>` or `origin/HEAD`).
 */
export const VcsPrefetchWorktreeBaseInput = Schema.Struct({
  cwd: TrimmedNonEmptyStringSchema,
  refName: TrimmedNonEmptyStringSchema,
});
export type VcsPrefetchWorktreeBaseInput = typeof VcsPrefetchWorktreeBaseInput.Type;

export const VcsCreateWorktreeInput = Schema.Struct({
  fetchOrigin: Schema.optional(Schema.Boolean),
  cwd: TrimmedNonEmptyStringSchema,
  refName: TrimmedNonEmptyStringSchema,
  newRefName: Schema.optional(TrimmedNonEmptyStringSchema),
  path: Schema.NullOr(TrimmedNonEmptyStringSchema),
  // "none": the new checkout never reuses the source's installed dependencies. Otherwise the
  // `worktreeDependencyReuse` preference decides, in the background (copy-on-write clones on
  // macOS). "copyInstallDirs", the full copy it replaced, is accepted for older callers and
  // means the same as leaving the field out.
  dependencyHydration: Schema.optional(Schema.Literals(["none", "copyInstallDirs"])),
});
export type VcsCreateWorktreeInput = typeof VcsCreateWorktreeInput.Type;

export const GitPullRequestRefInput = Schema.Struct({
  cwd: TrimmedNonEmptyStringSchema,
  reference: GitPullRequestReference,
});
export type GitPullRequestRefInput = typeof GitPullRequestRefInput.Type;

export const GitPreparePullRequestThreadInput = Schema.Struct({
  cwd: TrimmedNonEmptyStringSchema,
  reference: GitPullRequestReference,
  mode: GitPreparePullRequestThreadMode,
  projectId: Schema.optional(ProjectId),
  worktreesDir: Schema.optional(TrimmedNonEmptyStringSchema),
  // "projectMetadata" preserves the legacy project-local checkout location.
  // New worktrees should use the default app-managed location.
  worktreeLocation: Schema.optional(WorktreeCheckoutLocation),
  threadId: Schema.optional(ThreadId),
});
export type GitPreparePullRequestThreadInput = typeof GitPreparePullRequestThreadInput.Type;

export const VcsRemoveWorktreeInput = Schema.Struct({
  cwd: TrimmedNonEmptyStringSchema,
  path: TrimmedNonEmptyStringSchema,
  force: Schema.optional(Schema.Boolean),
});
export type VcsRemoveWorktreeInput = typeof VcsRemoveWorktreeInput.Type;

export const VcsCreateRefInput = Schema.Struct({
  cwd: TrimmedNonEmptyStringSchema,
  refName: TrimmedNonEmptyStringSchema,
  switchRef: Schema.optional(Schema.Boolean),
});
export type VcsCreateRefInput = typeof VcsCreateRefInput.Type;

export const VcsCreateRefResult = Schema.Struct({
  refName: TrimmedNonEmptyStringSchema,
});
export type VcsCreateRefResult = typeof VcsCreateRefResult.Type;

export const VcsSwitchRefInput = Schema.Struct({
  cwd: TrimmedNonEmptyStringSchema,
  refName: TrimmedNonEmptyStringSchema,
});
export type VcsSwitchRefInput = typeof VcsSwitchRefInput.Type;

export const VcsInitInput = Schema.Struct({
  cwd: TrimmedNonEmptyStringSchema,
  kind: Schema.optional(VcsDriverKind),
});
export type VcsInitInput = typeof VcsInitInput.Type;

// RPC Results

const VcsStatusChangeRequest = Schema.Struct({
  number: PositiveInt,
  title: TrimmedNonEmptyStringSchema,
  url: Schema.String,
  baseRef: TrimmedNonEmptyStringSchema,
  headRef: TrimmedNonEmptyStringSchema,
  state: VcsStatusChangeRequestState,
});

/** A per-file diff summary plus its rolled-up insertion/deletion totals. */
const VcsStatusDiffTotals = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({
      path: TrimmedNonEmptyStringSchema,
      insertions: NonNegativeInt,
      deletions: NonNegativeInt,
    }),
  ),
  insertions: NonNegativeInt,
  deletions: NonNegativeInt,
});

const VcsStatusLocalShape = {
  isRepo: Schema.Boolean,
  sourceControlProvider: Schema.optional(SourceControlProviderInfo),
  hasPrimaryRemote: Schema.Boolean,
  isDefaultRef: Schema.Boolean,
  refName: Schema.NullOr(TrimmedNonEmptyStringSchema),
  hasWorkingTreeChanges: Schema.Boolean,
  /** Uncommitted (staged + unstaged) working-tree changes. */
  workingTree: VcsStatusDiffTotals,
  /**
   * Committed changes on this branch relative to its base (merge-base of the
   * default branch and HEAD, i.e. `git diff base...HEAD` — the same set a PR
   * shows). Counts committed work whether or not it has been pushed. Omitted on
   * the default branch (nothing to compare against) and by non-git drivers.
   */
  committed: Schema.optional(VcsStatusDiffTotals),
};

const VcsStatusRemoteShape = {
  hasUpstream: Schema.Boolean,
  /**
   * The branch's upstream as Git names it (`origin/main`), null without one. Optional: older
   * nodes do not send it, and a client that needs it treats it as unknown.
   */
  upstreamRef: Schema.optional(Schema.NullOr(TrimmedNonEmptyStringSchema)),
  /**
   * The commit HEAD was at when `aheadCount` and `behindCount` were counted (so with no commit
   * ahead it is on the upstream). Absent on an unborn branch and from older nodes.
   */
  headCommit: Schema.optional(GitCommitOid),
  aheadCount: NonNegativeInt,
  behindCount: NonNegativeInt,
  aheadOfDefaultCount: Schema.optional(NonNegativeInt),
  pr: Schema.NullOr(VcsStatusChangeRequest),
};

export const VcsStatusLocalResult = Schema.Struct(VcsStatusLocalShape);
export type VcsStatusLocalResult = typeof VcsStatusLocalResult.Type;

export const VcsStatusRemoteResult = Schema.Struct(VcsStatusRemoteShape);
export type VcsStatusRemoteResult = typeof VcsStatusRemoteResult.Type;

export const VcsStatusResult = Schema.Struct({
  ...VcsStatusLocalShape,
  ...VcsStatusRemoteShape,
});
export type VcsStatusResult = typeof VcsStatusResult.Type;

export const VcsStatusStreamEvent = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    local: VcsStatusLocalResult,
    remote: Schema.NullOr(VcsStatusRemoteResult),
  }),
  Schema.TaggedStruct("localUpdated", {
    local: VcsStatusLocalResult,
  }),
  Schema.TaggedStruct("remoteUpdated", {
    remote: Schema.NullOr(VcsStatusRemoteResult),
  }),
]);
export type VcsStatusStreamEvent = typeof VcsStatusStreamEvent.Type;

export const VcsListRefsResult = Schema.Struct({
  refs: Schema.Array(VcsRef),
  isRepo: Schema.Boolean,
  hasPrimaryRemote: Schema.Boolean,
  nextCursor: NonNegativeInt.pipe(Schema.NullOr),
  totalCount: NonNegativeInt,
});
export type VcsListRefsResult = typeof VcsListRefsResult.Type;

export const WorktreeSubmoduleInitialization = Schema.Struct({
  mode: WorktreeSubmodules,
  source: Schema.Literals(["project", "repository", "node"]),
  status: Schema.Literals(["initialized", "skipped"]),
  reason: Schema.String,
});
export type WorktreeSubmoduleInitialization = typeof WorktreeSubmoduleInitialization.Type;

export const VcsCreateWorktreeResult = Schema.Struct({
  worktree: VcsWorktree,
  submoduleInitialization: Schema.optional(WorktreeSubmoduleInitialization),
});
export type VcsCreateWorktreeResult = typeof VcsCreateWorktreeResult.Type;

export const GitResolvePullRequestResult = Schema.Struct({
  pullRequest: GitResolvedPullRequest,
});
export type GitResolvePullRequestResult = typeof GitResolvePullRequestResult.Type;

export const GitPreparePullRequestThreadResult = Schema.Struct({
  pullRequest: GitResolvedPullRequest,
  branch: TrimmedNonEmptyStringSchema,
  worktreePath: TrimmedNonEmptyStringSchema.pipe(Schema.NullOr),
  submoduleInitialization: Schema.optional(WorktreeSubmoduleInitialization),
});
export type GitPreparePullRequestThreadResult = typeof GitPreparePullRequestThreadResult.Type;

export const VcsSwitchRefResult = Schema.Struct({
  refName: Schema.NullOr(TrimmedNonEmptyStringSchema),
});
export type VcsSwitchRefResult = typeof VcsSwitchRefResult.Type;

export const GitRunStackedActionResult = Schema.Struct({
  action: GitStackedAction,
  branch: Schema.Struct({
    status: GitBranchStepStatus,
    name: Schema.optional(TrimmedNonEmptyStringSchema),
  }),
  commit: Schema.Struct({
    status: GitCommitStepStatus,
    commitSha: Schema.optional(TrimmedNonEmptyStringSchema),
    subject: Schema.optional(TrimmedNonEmptyStringSchema),
  }),
  push: Schema.Struct({
    status: GitPushStepStatus,
    branch: Schema.optional(TrimmedNonEmptyStringSchema),
    upstreamBranch: Schema.optional(TrimmedNonEmptyStringSchema),
    setUpstream: Schema.optional(Schema.Boolean),
  }),
  pr: Schema.Struct({
    status: GitPrStepStatus,
    url: Schema.optional(Schema.String),
    number: Schema.optional(PositiveInt),
    baseBranch: Schema.optional(TrimmedNonEmptyStringSchema),
    headBranch: Schema.optional(TrimmedNonEmptyStringSchema),
    title: Schema.optional(TrimmedNonEmptyStringSchema),
  }),
  toast: GitRunStackedActionToast,
});
export type GitRunStackedActionResult = typeof GitRunStackedActionResult.Type;

export const VcsPullResult = Schema.Struct({
  status: Schema.Literals(["pulled", "skipped_up_to_date"]),
  refName: TrimmedNonEmptyStringSchema,
  upstreamRef: TrimmedNonEmptyStringSchema.pipe(Schema.NullOr),
});
export type VcsPullResult = typeof VcsPullResult.Type;

// RPC / domain errors
export class GitCommandError extends Schema.TaggedError<GitCommandError>()("GitCommandError", {
  operation: Schema.String,
  command: Schema.String,
  cwd: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Git command failed in ${this.operation}: ${this.command} (${this.cwd}) - ${this.detail}`;
  }
}

export class TextGenerationError extends Schema.TaggedError<TextGenerationError>()(
  "TextGenerationError",
  {
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Text generation failed in ${this.operation}: ${this.detail}`;
  }
}

export class GitManagerError extends Schema.TaggedError<GitManagerError>()("GitManagerError", {
  operation: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Git manager failed in ${this.operation}: ${this.detail}`;
  }
}

/** A staged-only commit found HEAD, the branch or the staged changes moved since its review. */
export class GitStagedIndexChangedError extends Schema.TaggedError<GitStagedIndexChangedError>()(
  "GitStagedIndexChangedError",
  {
    cwd: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

/**
 * Why a recoverable action ended without an outcome to report. `missing`: the node holds no
 * record of it (it restarted, dropped an old record, or the start never arrived). The client
 * reasons: `unsupported` (the node cannot attach again), `expired` (no usable connection in
 * time) and `ended` (the account session ended).
 */
export const GitActionResultUnavailableReason = Schema.Literals([
  "missing",
  "unsupported",
  "expired",
  "ended",
]);
export type GitActionResultUnavailableReason = typeof GitActionResultUnavailableReason.Type;

/** A recoverable action's outcome is unknown to this client. Nothing was run again. */
export class GitActionResultUnavailableError extends Schema.TaggedError<GitActionResultUnavailableError>()(
  "GitActionResultUnavailableError",
  {
    actionId: Schema.String,
    reason: GitActionResultUnavailableReason,
  },
) {
  override get message(): string {
    return "Ryco couldn't get the result of this Git action. Check the repository status before trying again.";
  }
}

/**
 * A running recoverable action was stopped: by its client (`requested`), or because the
 * pairing it ran under was revoked (`access-revoked`). Steps that finished stay done.
 */
export class GitActionStoppedError extends Schema.TaggedError<GitActionStoppedError>()(
  "GitActionStoppedError",
  {
    actionId: Schema.String,
    phase: Schema.NullOr(GitActionProgressPhase),
    reason: Schema.Literals(["requested", "access-revoked"]),
  },
) {
  override get message(): string {
    return "The Git action was stopped. Steps that already finished stay done; check the repository status.";
  }
}

export const GitManagerServiceError = Schema.Union([
  GitManagerError,
  GitCommandError,
  GitStagedIndexChangedError,
  SourceControlProviderError,
  TextGenerationError,
]);
export type GitManagerServiceError = typeof GitManagerServiceError.Type;

const GitActionProgressBase = Schema.Struct({
  actionId: TrimmedNonEmptyStringSchema,
  cwd: TrimmedNonEmptyStringSchema,
  action: GitStackedAction,
});

const GitActionStartedEvent = Schema.Struct({
  ...GitActionProgressBase.fields,
  kind: Schema.Literal("action_started"),
  phases: Schema.Array(GitActionProgressPhase),
});
const GitActionPhaseStartedEvent = Schema.Struct({
  ...GitActionProgressBase.fields,
  kind: Schema.Literal("phase_started"),
  phase: GitActionProgressPhase,
  label: TrimmedNonEmptyStringSchema,
});
const GitActionHookStartedEvent = Schema.Struct({
  ...GitActionProgressBase.fields,
  kind: Schema.Literal("hook_started"),
  hookName: TrimmedNonEmptyStringSchema,
});
const GitActionHookOutputEvent = Schema.Struct({
  ...GitActionProgressBase.fields,
  kind: Schema.Literal("hook_output"),
  hookName: Schema.NullOr(TrimmedNonEmptyStringSchema),
  stream: GitActionProgressStream,
  text: TrimmedNonEmptyStringSchema,
});
const GitActionHookFinishedEvent = Schema.Struct({
  ...GitActionProgressBase.fields,
  kind: Schema.Literal("hook_finished"),
  hookName: TrimmedNonEmptyStringSchema,
  exitCode: Schema.NullOr(Schema.Int),
  durationMs: Schema.NullOr(NonNegativeInt),
});
const GitActionFinishedEvent = Schema.Struct({
  ...GitActionProgressBase.fields,
  kind: Schema.Literal("action_finished"),
  result: GitRunStackedActionResult,
});
const GitActionFailedEvent = Schema.Struct({
  ...GitActionProgressBase.fields,
  kind: Schema.Literal("action_failed"),
  phase: Schema.NullOr(GitActionProgressPhase),
  message: TrimmedNonEmptyStringSchema,
});

export const GitActionProgressEvent = Schema.Union([
  GitActionStartedEvent,
  GitActionPhaseStartedEvent,
  GitActionHookStartedEvent,
  GitActionHookOutputEvent,
  GitActionHookFinishedEvent,
  GitActionFinishedEvent,
  GitActionFailedEvent,
]);
export type GitActionProgressEvent = typeof GitActionProgressEvent.Type;

/** A branch/tag name or object ID, not a revision expression or a Git option. */
export const GitComparisonRef = TrimmedNonEmptyStringSchema.check(
  Schema.isMaxLength(256),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/),
  Schema.isPattern(/^(?!.*\.\.).*$/),
);
/**
 * `mode` picks the left endpoint (the merge-base of `ref` and HEAD, or `ref` itself). The right
 * endpoint is HEAD, or with `target: "workingTree"` the working files, including staged, unstaged
 * and untracked changes. Only nodes that advertise `capabilities.workingTreeComparison` honour
 * `target`; older ones drop the key and echo the selection without it.
 */
export const GitComparisonSelection = Schema.Struct({
  ref: GitComparisonRef,
  mode: Schema.Literals(["mergeBase", "direct"]),
  target: Schema.optionalKey(Schema.Literal("workingTree")),
});
export type GitComparisonSelection = typeof GitComparisonSelection.Type;
/**
 * The `revision` of a review the client holds: a node whose answer is still
 * that revision sends it without its patch, as `unchanged`. Older nodes drop
 * the key and send the whole answer.
 */
const GitKnownReviewRevision = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

export const GitReadComparisonInput = Schema.Struct({
  cwd: TrimmedNonEmptyStringSchema,
  selection: GitComparisonSelection,
  ignoreWhitespace: Schema.Boolean,
  /** `source.revision` of the comparison held for this selection. */
  knownRevision: Schema.optional(GitKnownReviewRevision),
});
export type GitReadComparisonInput = typeof GitReadComparisonInput.Type;
/** Immutable endpoints shared by patch rendering and subsequent revision reads. */
export const GitComparisonSource = Schema.Struct({
  repositoryPath: TrimmedNonEmptyStringSchema,
  worktreePath: TrimmedNonEmptyStringSchema,
  refOid: TrimmedNonEmptyStringSchema,
  /** HEAD when the comparison was read; with a working-tree target not the patch's right side. */
  headOid: TrimmedNonEmptyStringSchema,
  baseOid: TrimmedNonEmptyStringSchema,
  /** Present when the right side is the working files rather than `headOid`. */
  target: Schema.optionalKey(Schema.Literal("workingTree")),
  revision: TrimmedNonEmptyStringSchema,
});
export type GitComparisonSource = typeof GitComparisonSource.Type;
export const GitReadComparisonResult = Schema.Struct({
  selection: GitComparisonSelection,
  source: GitComparisonSource,
  /** Empty when `unchanged`. */
  patch: Schema.String,
  /** Still `knownRevision`: keep the patch already held. */
  unchanged: Schema.optional(Schema.Literal(true)),
});
export type GitReadComparisonResult = typeof GitReadComparisonResult.Type;

/** One immutable committed-file line. No symbolic refs or working-tree fallback. */
export const GitReadLineBlameInput = Schema.Struct({
  cwd: TrimmedNonEmptyStringSchema,
  oid: GitCommitOid,
  filePath: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(4096),
    Schema.isPattern(
      // Reject control characters in RPC paths; never pass them through to Git.
      // eslint-disable-next-line no-control-regex
      /^(?![/\\])(?![A-Za-z]:)(?!.*(?:^|\/)\.\.?(?:\/|$))(?!.*[\\\x00-\x1f\x7f]).+$/,
    ),
  ),
  line: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(10_000_000)),
});
export type GitReadLineBlameInput = typeof GitReadLineBlameInput.Type;
export const GitReadLineBlameResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("committed"),
    oid: Schema.String,
    author: Schema.String,
    summary: Schema.String,
    authorTime: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({ kind: Schema.Literal("unavailable"), reason: Schema.String }),
]);
export type GitReadLineBlameResult = typeof GitReadLineBlameResult.Type;

/**
 * One stored blob named by a review patch's `index` line. Patches without
 * `--full-index` carry abbreviated IDs. No path, index or working-tree lookup.
 */
export const GitReadImageBlobInput = Schema.Struct({
  cwd: TrimmedNonEmptyStringSchema,
  oid: Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{4,40}|[0-9a-f]{64})$/)),
});
export type GitReadImageBlobInput = typeof GitReadImageBlobInput.Type;
/** The mime type is sniffed from the blob's bytes, never from a path. */
export const GitReadImageBlobResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("image"),
    dataBase64: Schema.String,
    mimeType: TrimmedNonEmptyStringSchema,
    sizeBytes: NonNegativeInt,
  }),
  Schema.Struct({ kind: Schema.Literal("unavailable"), reason: Schema.String }),
]);
export type GitReadImageBlobResult = typeof GitReadImageBlobResult.Type;

export const GitLocalChangesInput = Schema.Struct({
  cwd: TrimmedNonEmptyStringSchema,
  /** `revision` of the review held. */
  knownRevision: Schema.optional(GitKnownReviewRevision),
});
export type GitLocalChangesInput = typeof GitLocalChangesInput.Type;
export const GitLocalChangesScope = Schema.Literals(["staged", "unstaged"]);
export type GitLocalChangesScope = typeof GitLocalChangesScope.Type;
const GitLocalPatch = Schema.Struct({
  patch: Schema.String,
  files: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      hunkCount: NonNegativeInt,
      fileAction: Schema.Boolean,
      hunkAction: Schema.Boolean,
    }),
  ),
});
export const GitLocalChangesResult = Schema.Struct({
  worktreePath: Schema.String,
  headOid: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Schema.String),
  indexIdentity: Schema.String,
  revision: Schema.String,
  /**
   * Binds the worktree, branch, HEAD and the staged index content, but not the
   * unstaged side: the `expectedRevision` of a staged-only commit. Absent on
   * older servers.
   */
  stagedRevision: Schema.optional(Schema.String),
  /** Both sides empty when `unchanged`. */
  staged: GitLocalPatch,
  unstaged: GitLocalPatch,
  /** Still `knownRevision`: keep the review already held. */
  unchanged: Schema.optional(Schema.Literal(true)),
});
export type GitLocalChangesResult = typeof GitLocalChangesResult.Type;
export const GitApplyIndexPatchInput = Schema.Struct({
  cwd: TrimmedNonEmptyStringSchema,
  scope: GitLocalChangesScope,
  expectedRevision: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  fileId: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  hunkIndex: Schema.optional(NonNegativeInt),
});
export type GitApplyIndexPatchInput = typeof GitApplyIndexPatchInput.Type;
