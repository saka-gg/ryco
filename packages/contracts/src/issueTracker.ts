import * as Schema from "effect/Schema";

import { PositiveInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { SourceControlLabel } from "./sourceControl.ts";
import {
  WorkItemComment,
  WorkItemProviderKind,
  WorkItemState,
  WorkItemStateFilter,
} from "./workItems.ts";

/**
 * The issue trackers the Issues page reads. Repository trackers come from a
 * project's source-control remote; `jira` and `linear` are work-item trackers
 * (`WorkItemProviderKind`) reached through their own connections.
 */
export const RepositoryIssueTrackerKind = Schema.Literals([
  "github",
  "gitlab",
  "forgejo",
  "azure-devops",
  "bitbucket",
]);
export type RepositoryIssueTrackerKind = typeof RepositoryIssueTrackerKind.Type;

export const IssueTrackerKind = Schema.Union([RepositoryIssueTrackerKind, WorkItemProviderKind]);
export type IssueTrackerKind = typeof IssueTrackerKind.Type;

/**
 * Names one issue. `key` is the tracker's own identifier: the issue number
 * (`"123"`) on a repository tracker, the issue key (`"ENG-123"`) on Jira and
 * Linear. Links keep the existing shapes: a repository issue links as
 * `{ kind: "issue", number }`, a Jira or Linear issue as
 * `{ kind: "workItem", provider, key }`.
 */
export const IssueRef = Schema.Struct({
  tracker: IssueTrackerKind,
  key: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
});
export type IssueRef = typeof IssueRef.Type;

/** Invalidation hints only. Issue content always goes through an authorized read. */
export const IssueChangeScope = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("tracker"),
    projectId: ProjectId,
    cwd: TrimmedNonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal("repository"), cwd: TrimmedNonEmptyString }),
  Schema.Struct({ kind: Schema.Literal("jira"), projectId: ProjectId }),
]);
export type IssueChangeScope = typeof IssueChangeScope.Type;
export const IssueChange = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("resync"),
    feed: Schema.optionalKey(TrimmedNonEmptyString),
    sequence: Schema.Number,
  }),
  Schema.Struct({
    kind: Schema.Literals(["tracker", "jira"]),
    projectId: ProjectId,
    cwd: Schema.optional(TrimmedNonEmptyString),
    ref: IssueRef,
  }),
  Schema.Struct({
    kind: Schema.Literal("repository"),
    cwd: TrimmedNonEmptyString,
    ref: IssueRef,
  }),
]);
export type IssueChange = typeof IssueChange.Type;

export const IssueSummary = Schema.Struct({
  tracker: IssueTrackerKind,
  key: TrimmedNonEmptyString,
  /** How the tracker writes it: `#123` or `ENG-123`. */
  displayKey: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  url: Schema.String,
  /** Normalized for filters and badges; `stateName` keeps the tracker's own word. */
  state: WorkItemState,
  stateName: Schema.optional(TrimmedNonEmptyString),
  /** The tracker's container: `owner/repo`, a Jira project key or a Linear team key. */
  scope: Schema.optional(TrimmedNonEmptyString),
  author: Schema.optional(TrimmedNonEmptyString),
  assignees: Schema.Array(TrimmedNonEmptyString),
  labels: Schema.Array(SourceControlLabel),
  priority: Schema.optional(TrimmedNonEmptyString),
  commentsCount: Schema.optional(Schema.Number),
  createdAt: Schema.optional(Schema.Option(Schema.DateTimeUtc)),
  updatedAt: Schema.Option(Schema.DateTimeUtc),
});
export type IssueSummary = typeof IssueSummary.Type;

export const ISSUE_DETAIL_BODY_MAX_BYTES = 8 * 1024;
export const ISSUE_DETAIL_COMMENT_BODY_MAX_BYTES = 2 * 1024;
export const ISSUE_DETAIL_MAX_COMMENTS = 10;
export const ISSUE_LIST_MAX_LIMIT = 100;

export const IssueDetail = Schema.Struct({
  ...IssueSummary.fields,
  body: Schema.String,
  comments: Schema.Array(WorkItemComment),
  /** The body or a comment was cut to the byte caps above. */
  truncated: Schema.Boolean,
});
export type IssueDetail = typeof IssueDetail.Type;

/** Why a tracker contributed no rows: not set up for this project, or its read failed. */
export const IssueTrackerSourceStatus = Schema.Literals(["ready", "unconfigured", "error"]);
export type IssueTrackerSourceStatus = typeof IssueTrackerSourceStatus.Type;

export const IssueTrackerSource = Schema.Struct({
  tracker: IssueTrackerKind,
  /** `owner/repo`, the Jira site and project keys, or the Linear workspace. */
  label: Schema.String,
  status: IssueTrackerSourceStatus,
  detail: Schema.optional(Schema.String),
});
export type IssueTrackerSource = typeof IssueTrackerSource.Type;

export const IssuesListInput = Schema.Struct({
  projectId: ProjectId,
  /** Only these trackers; every tracker the project has when absent. */
  trackers: Schema.optional(Schema.Array(IssueTrackerKind)),
  /** A subset of the default list, so an absent connection stays hidden. */
  configuredOnly: Schema.optional(Schema.Boolean),
  state: WorkItemStateFilter,
  query: Schema.optional(Schema.String),
  /** Rows per tracker, at most `ISSUE_LIST_MAX_LIMIT`. */
  limit: Schema.optional(PositiveInt),
});
export type IssuesListInput = typeof IssuesListInput.Type;

/**
 * Every tracker is read on its own: one that fails or is not set up reports
 * that in `sources` and the others' rows still arrive.
 */
export const IssuesListResult = Schema.Struct({
  issues: Schema.Array(IssueSummary),
  sources: Schema.Array(IssueTrackerSource),
});
export type IssuesListResult = typeof IssuesListResult.Type;

export const IssuesGetInput = Schema.Struct({
  projectId: ProjectId,
  ref: IssueRef,
});
export type IssuesGetInput = typeof IssuesGetInput.Type;

export const IssuesAddCommentInput = Schema.Struct({
  projectId: ProjectId,
  ref: IssueRef,
  body: TrimmedNonEmptyString.check(Schema.isMaxLength(65_536)),
});
export type IssuesAddCommentInput = typeof IssuesAddCommentInput.Type;

export class IssueTrackerError extends Schema.TaggedError<IssueTrackerError>()(
  "IssueTrackerError",
  {
    tracker: Schema.optional(IssueTrackerKind),
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

// ── Linear connection ────────────────────────────────────────────────

/**
 * Linear is read with a personal API key the node keeps in its secret store,
 * saved from Settings. The key never leaves the node: clients only ever see
 * this summary.
 */
export const LinearTeam = Schema.Struct({
  id: TrimmedNonEmptyString,
  key: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
});
export type LinearTeam = typeof LinearTeam.Type;

export const LinearConnectionSummary = Schema.Struct({
  connected: Schema.Boolean,
  accountName: Schema.NullOr(TrimmedNonEmptyString),
  organizationName: Schema.NullOr(TrimmedNonEmptyString),
  teams: Schema.Array(LinearTeam),
  /** Why the stored key could not be used. */
  error: Schema.NullOr(Schema.String),
});
export type LinearConnectionSummary = typeof LinearConnectionSummary.Type;

export const LINEAR_API_KEY_MAX_LENGTH = 512;

export const LinearSaveApiKeyInput = Schema.Struct({
  apiKey: TrimmedNonEmptyString.check(Schema.isMaxLength(LINEAR_API_KEY_MAX_LENGTH)),
});
export type LinearSaveApiKeyInput = typeof LinearSaveApiKeyInput.Type;

export class LinearConnectionError extends Schema.TaggedError<LinearConnectionError>()(
  "LinearConnectionError",
  {
    operation: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
