import { Context, Effect, type DateTime } from "effect";
import {
  SourceControlProviderError,
  type ChangeRequestActivity,
  type ChangeRequestReviewThread,
  type ChangeRequestActivityInput,
  type ChangeRequestFileContents,
  type ChangeRequestFileContentsInput,
  type ChangeRequestInvolvement,
  type ChangeRequestReplyToThreadInput,
  type ChangeRequestReplyToThreadResult,
  type ChangeRequestSetThreadResolvedInput,
  type ChangeRequestSetThreadResolvedResult,
  type ChangeRequestSubmitReviewInput,
  type ChangeRequestSubmitReviewResult,
  type ChangeRequestUpdateCommentInput,
  type ChangeRequestUpdateCommentResult,
  type ChangeRequestUpdateInput,
  type ChangeRequestUpdateResult,
  type SourceControlGetChangeRequestFilesViewedInput,
  type SourceControlChangeRequestFilesViewed,
  type SourceControlSetChangeRequestFileViewedInput,
  type SourceControlSetChangeRequestFileViewedResult,
  type ChangeRequest,
  type ChangeRequestState,
  type IssueState,
  type PullRequestState,
  type SourceControlAssigneeCandidate,
  type SourceControlAddCommentReactionInput,
  type SourceControlChangeRequestDetail,
  type SourceControlMergeChangeRequestInput,
  type SourceControlMergeChangeRequestResult,
  type SourceControlWorkflowJobLogResult,
  type SourceControlWorkflowRerunInput,
  type SourceControlWorkflowRerunResult,
  type SourceControlWorkflowRunJobsResult,
  type SourceControlWorkflowRunListResult,
  type SourceControlIssueDetail,
  type SourceControlIssueSummary,
  type SourceControlLabel,
  type SourceControlProviderInfo,
  type SourceControlProviderKind,
  type SourceControlRepositoryCloneUrls,
  type SourceControlRepositoryVisibility,
} from "@ryco/contracts";
import {
  describeUnsupportedChangeRequestRequest,
  type ChangeRequestHostRequest,
} from "@ryco/shared/changeRequestHostCapabilities";

export interface SourceControlProviderContext {
  readonly provider: SourceControlProviderInfo;
  readonly remoteName: string;
  readonly remoteUrl: string;
}

export interface SourceControlRefSelector {
  readonly refName: string;
  readonly owner?: string;
  readonly repository?: string;
}

export interface SourceControlCloneAuthentication {
  readonly kind: "http-basic";
  readonly username: string;
  readonly password: string;
}

export function parseSourceControlOwnerRef(
  headSelector: string,
): SourceControlRefSelector | undefined {
  const match = /^([^:/\s]+):(.+)$/u.exec(headSelector.trim());
  const owner = match?.[1]?.trim();
  const refName = match?.[2]?.trim();
  return owner && refName ? { owner, refName } : undefined;
}

export function normalizeSourceBranch(headSelector: string): string {
  return parseSourceControlOwnerRef(headSelector)?.refName ?? headSelector.trim();
}

export function sourceBranch(input: {
  readonly headSelector: string;
  readonly source?: SourceControlRefSelector;
}): string {
  return input.source?.refName ?? normalizeSourceBranch(input.headSelector);
}

export function sourceControlRefFromInput(input: {
  readonly headSelector: string;
  readonly source?: SourceControlRefSelector;
}): SourceControlRefSelector | undefined {
  return input.source ?? parseSourceControlOwnerRef(input.headSelector);
}

/**
 * Fail fast when the host capability matrix (`getChangeRequestHostCapabilities`)
 * says `kind` cannot serve `request`, before any provider is loaded or called.
 * Silently ignoring an option would return unfiltered lists, whole-PR diffs,
 * or non-draft change requests, which is worse than a clear error.
 */
export function requireChangeRequestCapability(
  kind: SourceControlProviderKind,
  request: ChangeRequestHostRequest,
): Effect.Effect<void, SourceControlProviderError> {
  const detail = describeUnsupportedChangeRequestRequest(kind, request);
  return detail === null
    ? Effect.void
    : Effect.fail(
        new SourceControlProviderError({ provider: kind, operation: request.operation, detail }),
      );
}

/** Optional change request operations a provider may not implement. */
export type OptionalChangeRequestOperation =
  | "mergeChangeRequest"
  | "getChangeRequestActivity"
  | "getChangeRequestFileContents"
  | "submitChangeRequestReview"
  | "replyToReviewThread"
  | "setReviewThreadResolved"
  | "updateChangeRequestComment"
  | "updateChangeRequest";

const OPTIONAL_CHANGE_REQUEST_OPERATION_LABELS: Record<OptionalChangeRequestOperation, string> = {
  mergeChangeRequest: "pull request merges",
  getChangeRequestActivity: "the review timeline",
  getChangeRequestFileContents: "expanding diff context",
  submitChangeRequestReview: "submitting reviews",
  replyToReviewThread: "replying to review threads",
  setReviewThreadResolved: "resolving review threads",
  updateChangeRequestComment: "editing comments",
  updateChangeRequest: "updating change requests",
};

/** The provider has no method for `operation` (the matrix may still list it as unsupported). */
export function unsupportedChangeRequestOperation(
  kind: SourceControlProviderKind,
  operation: OptionalChangeRequestOperation,
): Effect.Effect<never, SourceControlProviderError> {
  return Effect.fail(
    new SourceControlProviderError({
      provider: kind,
      operation,
      detail: `This source control provider does not support ${OPTIONAL_CHANGE_REQUEST_OPERATION_LABELS[operation]}.`,
    }),
  );
}

/** Batched link states (see `getLinkStates`). */
export interface SourceControlLinkStates {
  readonly pullRequests: ReadonlyMap<
    number,
    {
      readonly state: PullRequestState;
      readonly isDraft: boolean;
      readonly terminalAt: DateTime.Utc | null;
    }
  >;
  readonly issues: ReadonlyMap<number, IssueState>;
}

/**
 * A cheap summary of what a pull request watch reports, compared between
 * passes so the watch reads a change request in full only when it moved.
 * `status` moves with the state, mergeability, head or checks, which the
 * detail read reports; `remarks` moves with comments, reviews and review
 * threads, which only the costlier activity read reports. `revision`, where
 * the host gives one, moves with the rest a change request row shows (GitHub:
 * `updatedAt`, which title, label and review-request edits move, and the draft
 * flag), so a row read can stand on a fingerprint too.
 */
export interface ChangeRequestWatchFingerprint {
  readonly status: string;
  readonly remarks: string;
  readonly revision?: string;
  /** Base branch and commit of a focused review. Independent of activity and watch status. */
  readonly comparison?: string;
}

/** One page of a search across every repository on a host (see `searchInvolvedChangeRequests`). */
export interface SourceControlInvolvedSearchPage {
  /** The host searched (`github.com`). */
  readonly host: string;
  /** The account the host answered for. */
  readonly viewerLogin: string | null;
  readonly items: ReadonlyArray<ChangeRequest>;
  /** More change requests matched than the page holds. */
  readonly truncated: boolean;
  /** Matches the host did not return to this account (organization access policies). */
  readonly skippedRows: number;
}

export interface SourceControlProviderShape {
  readonly kind: SourceControlProviderKind;
  readonly listChangeRequests: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly source?: SourceControlRefSelector;
    readonly headSelector: string;
    readonly state: ChangeRequestState | "all";
    readonly limit?: number;
    /** Skip optional stack enrichment when only branch/status fields are consumed. */
    readonly includeStackSummary?: boolean;
    /**
     * `summary` asks only for identity, branches, state, draft, author and
     * timestamps — no comment counts, checks, review state or diff stats —
     * where the host lets a list choose its fields (GitHub). Status lookups
     * and the change request index use it; omitted means every field list
     * rows show (comment counts, never comment bodies).
     */
    readonly fields?: "full" | "summary";
    /**
     * Narrow to change requests involving the authenticated viewer. Providers
     * that cannot filter server-side must fail rather than return everything.
     */
    readonly involvement?: ChangeRequestInvolvement;
    /** Free-text search combined with `involvement` and `state`; same failure rule. */
    readonly query?: string;
  }) => Effect.Effect<ReadonlyArray<ChangeRequest>, SourceControlProviderError>;
  readonly getChangeRequest: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly reference: string;
  }) => Effect.Effect<ChangeRequest, SourceControlProviderError>;
  readonly createChangeRequest: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly source?: SourceControlRefSelector;
    readonly target?: SourceControlRefSelector;
    readonly baseRefName: string;
    readonly headSelector: string;
    readonly title: string;
    readonly bodyFile: string;
    /** Open as a draft; providers that cannot must fail instead of opening it ready. */
    readonly draft?: boolean;
  }) => Effect.Effect<void, SourceControlProviderError>;
  readonly getRepositoryCloneUrls: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly repository: string;
  }) => Effect.Effect<SourceControlRepositoryCloneUrls, SourceControlProviderError>;
  readonly searchRepositories?: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly query?: string;
    readonly limit?: number;
  }) => Effect.Effect<ReadonlyArray<SourceControlRepositoryCloneUrls>, SourceControlProviderError>;
  readonly cloneAuthentication?: (input: {
    readonly remoteUrl: string;
  }) => Effect.Effect<SourceControlCloneAuthentication | null, SourceControlProviderError>;
  readonly createRepository: (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly visibility: SourceControlRepositoryVisibility;
  }) => Effect.Effect<SourceControlRepositoryCloneUrls, SourceControlProviderError>;
  readonly getDefaultBranch: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
  }) => Effect.Effect<string | null, SourceControlProviderError>;
  readonly checkoutChangeRequest: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly reference: string;
    readonly force?: boolean;
  }) => Effect.Effect<void, SourceControlProviderError>;
  readonly listIssues: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly state: "open" | "closed" | "all";
    readonly limit?: number;
  }) => Effect.Effect<ReadonlyArray<SourceControlIssueSummary>, SourceControlProviderError>;
  readonly getIssue: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly reference: string;
    readonly fullContent?: boolean;
  }) => Effect.Effect<SourceControlIssueDetail, SourceControlProviderError>;
  readonly addIssueComment: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly reference: string;
    readonly body: string;
    readonly clientMutationId?: string;
  }) => Effect.Effect<SourceControlIssueDetail, SourceControlProviderError>;
  readonly addIssueCommentReaction: (
    input: SourceControlAddCommentReactionInput & {
      readonly context?: SourceControlProviderContext;
    },
  ) => Effect.Effect<SourceControlIssueDetail, SourceControlProviderError>;
  readonly searchIssues: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly state?: "open" | "closed" | "all";
    readonly query: string;
    readonly limit?: number;
  }) => Effect.Effect<ReadonlyArray<SourceControlIssueSummary>, SourceControlProviderError>;
  readonly searchChangeRequests: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    /** An explicit refresh must not join an earlier automatic search. */
    readonly fresh?: boolean;
    readonly state?: "open" | "closed" | "merged" | "all";
    readonly query: string;
    readonly limit?: number;
  }) => Effect.Effect<ReadonlyArray<ChangeRequest>, SourceControlProviderError>;
  readonly getChangeRequestDetail: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly reference: string;
    readonly fullContent?: boolean;
    /** A fresh identity/revision check can skip stack, merge and checks enrichment. */
    readonly identityOnly?: boolean;
  }) => Effect.Effect<SourceControlChangeRequestDetail, SourceControlProviderError>;
  readonly addChangeRequestComment: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly reference: string;
    readonly body: string;
    readonly clientMutationId?: string;
  }) => Effect.Effect<SourceControlChangeRequestDetail, SourceControlProviderError>;
  readonly addChangeRequestCommentReaction: (
    input: SourceControlAddCommentReactionInput & {
      readonly context?: SourceControlProviderContext;
    },
  ) => Effect.Effect<SourceControlChangeRequestDetail, SourceControlProviderError>;
  readonly getChangeRequestFilesViewed?: (
    input: SourceControlGetChangeRequestFilesViewedInput & {
      readonly context?: SourceControlProviderContext;
    },
  ) => Effect.Effect<SourceControlChangeRequestFilesViewed, SourceControlProviderError>;
  readonly setChangeRequestFileViewed?: (
    input: SourceControlSetChangeRequestFileViewedInput & {
      readonly context?: SourceControlProviderContext;
    },
  ) => Effect.Effect<SourceControlSetChangeRequestFileViewedResult, SourceControlProviderError>;
  readonly getChangeRequestDiff: (input: {
    /** A provider must reject an unverified or changed comparison whenever
     * the caller pins either revision, including a change during the read. */
    readonly expectedHeadSha?: string | undefined;
    readonly expectedBaseSha?: string | undefined;
    /** Scope to one commit of the change request; providers that cannot must fail. */
    readonly commitSha?: string | undefined;
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly reference: string;
  }) => Effect.Effect<string, SourceControlProviderError>;
  readonly mergeChangeRequest?: (
    input: SourceControlMergeChangeRequestInput & {
      readonly context?: SourceControlProviderContext;
    },
  ) => Effect.Effect<SourceControlMergeChangeRequestResult, SourceControlProviderError>;
  /** Review conversation, timeline, and viewer capabilities for the pull request page. */
  readonly getChangeRequestActivity?: (
    input: ChangeRequestActivityInput & { readonly context?: SourceControlProviderContext },
  ) => Effect.Effect<ChangeRequestActivity, SourceControlProviderError>;
  /**
   * The change request's watch fingerprint (GitHub: one GraphQL point, where
   * the detail and activity reads it gates cost several calls each). Null when
   * the host has none for it (the URL names no repository the host reads, or
   * the change request is gone), so the watch reads it in full. Optional:
   * hosts without one have their watched change requests read in full.
   */
  readonly getChangeRequestWatchFingerprint?: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly number: number;
    /** The change request's web URL (`ChangeRequest.url`), which names its repository and host. */
    readonly url: string;
    /**
     * An answer the host gave at or after this time may stand in for a new read, within the
     * provider's own reuse window (GitHub: 20 s, 5 min for a pull request nobody updated for
     * 30 min). Omitted: ask the host now.
     */
    readonly reuseSinceMs?: number | undefined;
  }) => Effect.Effect<ChangeRequestWatchFingerprint | null, SourceControlProviderError>;
  /**
   * A token for the state of the repository's change requests as the change request index
   * lists them: equal tokens mean none was opened or changed in between (GitHub: one
   * conditional request, a 304 the host does not count while nothing changed). Null when the
   * host cannot tell that cheaply; the index then lists again. Optional: hosts without it
   * are listed whenever their index expires.
   */
  readonly getChangeRequestListVersion?: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
  }) => Effect.Effect<string | null, SourceControlProviderError>;
  /**
   * One review thread with every comment the host returns for it (GitHub: up to 100), for a
   * pull request watch whose activity read carried only the first page of a long thread. Null
   * when the host has no such read; the watch then treats that conversation as not read whole.
   */
  readonly getChangeRequestReviewThread?: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly reference: string;
    readonly threadId: string;
  }) => Effect.Effect<ChangeRequestReviewThread | null, SourceControlProviderError>;
  readonly getChangeRequestFileContents?: (
    input: ChangeRequestFileContentsInput & { readonly context?: SourceControlProviderContext },
  ) => Effect.Effect<ChangeRequestFileContents, SourceControlProviderError>;
  readonly submitChangeRequestReview?: (
    input: ChangeRequestSubmitReviewInput & { readonly context?: SourceControlProviderContext },
  ) => Effect.Effect<ChangeRequestSubmitReviewResult, SourceControlProviderError>;
  readonly replyToReviewThread?: (
    input: ChangeRequestReplyToThreadInput & { readonly context?: SourceControlProviderContext },
  ) => Effect.Effect<ChangeRequestReplyToThreadResult, SourceControlProviderError>;
  readonly setReviewThreadResolved?: (
    input: ChangeRequestSetThreadResolvedInput & {
      readonly context?: SourceControlProviderContext;
    },
  ) => Effect.Effect<ChangeRequestSetThreadResolvedResult, SourceControlProviderError>;
  readonly updateChangeRequestComment?: (
    input: ChangeRequestUpdateCommentInput & { readonly context?: SourceControlProviderContext },
  ) => Effect.Effect<ChangeRequestUpdateCommentResult, SourceControlProviderError>;
  /** Apply one lifecycle action and return the fresh, uncapped detail. */
  readonly updateChangeRequest?: (
    input: ChangeRequestUpdateInput & { readonly context?: SourceControlProviderContext },
  ) => Effect.Effect<ChangeRequestUpdateResult, SourceControlProviderError>;
  readonly createIssue: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly title: string;
    readonly body: string;
    readonly labels?: ReadonlyArray<string>;
    readonly assignees?: ReadonlyArray<string>;
  }) => Effect.Effect<SourceControlIssueSummary, SourceControlProviderError>;
  readonly listLabels: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
  }) => Effect.Effect<ReadonlyArray<SourceControlLabel>, SourceControlProviderError>;
  readonly listAssignees: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
  }) => Effect.Effect<ReadonlyArray<SourceControlAssigneeCandidate>, SourceControlProviderError>;
  readonly getPullRequestState: (input: {
    readonly number: number;
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
  }) => Effect.Effect<
    {
      readonly state: PullRequestState;
      readonly isDraft: boolean;
      /**
       * Forge-reported time the PR reached its current merged/closed state;
       * `null` while open. Absent when the forge reports no close time.
       */
      readonly terminalAt?: DateTime.Utc | null;
    },
    SourceControlProviderError
  >;
  /**
   * `getPullRequestState` and `getIssueState` for several pull requests and issues of one
   * repository at once (GitHub: one GraphQL request per 50 numbers). Numbers the forge does
   * not resolve are absent from the result. Optional: callers read one at a time without it.
   */
  readonly getLinkStates?: (input: {
    readonly pullRequestNumbers: ReadonlyArray<number>;
    readonly issueNumbers: ReadonlyArray<number>;
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
  }) => Effect.Effect<SourceControlLinkStates, SourceControlProviderError>;
  /**
   * Change requests involving the viewer across every repository on the host `cwd`'s
   * repository belongs to, newest activity first (GitHub: one search). Optional: without
   * it, callers read each repository's involvement list.
   */
  readonly searchInvolvedChangeRequests?: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly involvement: ChangeRequestInvolvement;
    readonly state: ChangeRequestState | "all";
    readonly limit?: number;
  }) => Effect.Effect<SourceControlInvolvedSearchPage, SourceControlProviderError>;
  readonly getIssueState: (input: {
    readonly number: number;
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
  }) => Effect.Effect<{ readonly state: IssueState }, SourceControlProviderError>;
  readonly listWorkflowRuns?: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly pullRequestNumber?: number;
    readonly commitSha?: string;
    /** Branch scope when there is no pull request (e.g. the default branch). */
    readonly branch?: string;
    readonly limit?: number;
  }) => Effect.Effect<SourceControlWorkflowRunListResult, SourceControlProviderError>;
  readonly getWorkflowRunJobs?: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly runId: string;
  }) => Effect.Effect<SourceControlWorkflowRunJobsResult, SourceControlProviderError>;
  readonly getWorkflowJobLog?: (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly runId: string;
    readonly jobId: string;
  }) => Effect.Effect<SourceControlWorkflowJobLogResult, SourceControlProviderError>;
  readonly rerunWorkflow?: (
    input: SourceControlWorkflowRerunInput & { readonly context?: SourceControlProviderContext },
  ) => Effect.Effect<SourceControlWorkflowRerunResult, SourceControlProviderError>;
}

/**
 * Guard the options of a provider's required list/diff/create methods with the
 * capability matrix, so every caller (not only the ws handlers) asking for an
 * involvement filter, list search, single-commit diff, or draft the host does
 * not support gets a clear error instead of silently broader results. Flip the
 * host's flag in `@ryco/shared/changeRequestHostCapabilities` when the
 * provider implements it.
 */
export function withUnsupportedChangeRequestOptionGuards(
  provider: SourceControlProviderShape,
): SourceControlProviderShape {
  return {
    ...provider,
    listChangeRequests: (input) =>
      requireChangeRequestCapability(provider.kind, {
        operation: "listChangeRequests",
        involvement: input.involvement,
        query: input.query,
      }).pipe(Effect.andThen(() => provider.listChangeRequests(input))),
    getChangeRequestDiff: (input) =>
      requireChangeRequestCapability(provider.kind, {
        operation: "getChangeRequestDiff",
        commitSha: input.commitSha,
      }).pipe(Effect.andThen(() => provider.getChangeRequestDiff(input))),
    createChangeRequest: (input) =>
      requireChangeRequestCapability(provider.kind, {
        operation: "createChangeRequest",
        draft: input.draft,
      }).pipe(Effect.andThen(() => provider.createChangeRequest(input))),
  };
}

export class SourceControlProvider extends Context.Service<
  SourceControlProvider,
  SourceControlProviderShape
>()("ryco/source-control/SourceControlProvider") {}
