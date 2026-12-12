import { DateTime, Deferred, Effect, FileSystem, Layer, Option, Result, Schema } from "effect";
import {
  SourceControlProviderError,
  SOURCE_CONTROL_WORKFLOW_LOG_MAX_BYTES,
  type ChangeRequest,
  type ChangeRequestState,
  type SourceControlChangeRequestDetail,
  type SourceControlChangeRequestStack,
  type SourceControlChangeRequestStackSummary,
  type SourceControlIssueComment,
  type SourceControlIssueDetail,
  type SourceControlIssueSummary,
  type SourceControlWorkflowJob,
  type SourceControlWorkflowJobLogResult,
  type SourceControlWorkflowRerunResult,
  type SourceControlWorkflowRun,
  type SourceControlWorkflowRunJobsResult,
  type SourceControlWorkflowRunListResult,
  type SourceControlWorkflowStep,
} from "@ryco/contracts";
import { truncateSourceControlDetailContent } from "@ryco/shared/sourceControlDetailContent";
import {
  classifySourceControlCommentAuthorRole,
  parseGitHubRepositoryIdentityFromUrl,
  parseGitHubRepositoryOwnerFromUrl,
} from "@ryco/shared/sourceControl";

import * as GitHubCli from "./GitHubCli.ts";
import {
  appendCommentMutationMarker,
  hasCommentMutationMarker,
  stripCommentMutationMarker,
} from "./gitHubCommentMutationMarker.ts";
import * as GitHubIssues from "./gitHubIssues.ts";
import * as GitHubPullRequestMutations from "./gitHubPullRequestMutations.ts";
import * as GitHubPullRequests from "./gitHubPullRequests.ts";
import type * as GitHubRepositoryLists from "./gitHubRepositoryLists.ts";
import * as GitHubRequiredChecks from "./gitHubRequiredChecks.ts";
import { sourceControlProviderErrorFrom } from "./forgeFailure.ts";
import * as SourceControlProvider from "./SourceControlProvider.ts";
import { changeRequestHostName } from "./pullRequestIndex.ts";
import { withSharedForgeReads } from "./sharedForgeReads.ts";
import { withSourceControlBodyFile } from "./sourceControlBodyFile.ts";
export { githubDiscovery as discovery } from "./SourceControlProviderDiscoveryCatalog.ts";

function providerError(
  operation: string,
  cause: GitHubCli.GitHubCliError,
): SourceControlProviderError {
  return sourceControlProviderErrorFrom("github", operation, cause);
}

function toChangeRequest(
  summary: GitHubCli.GitHubPullRequestSummary,
  stackSummary?: SourceControlChangeRequestStackSummary,
): ChangeRequest {
  return {
    provider: "github",
    number: summary.number,
    title: summary.title,
    url: summary.url,
    baseRefName: summary.baseRefName,
    headRefName: summary.headRefName,
    state: summary.state ?? "open",
    updatedAt: summary.updatedAt ?? Option.none(),
    ...(summary.isCrossRepository !== undefined
      ? { isCrossRepository: summary.isCrossRepository }
      : {}),
    ...(summary.isDraft !== undefined ? { isDraft: summary.isDraft } : {}),
    ...(summary.author ? { author: summary.author } : {}),
    ...(summary.assignees && summary.assignees.length > 0 ? { assignees: summary.assignees } : {}),
    ...(summary.labels && summary.labels.length > 0 ? { labels: summary.labels } : {}),
    ...(typeof summary.commentsCount === "number" ? { commentsCount: summary.commentsCount } : {}),
    ...(summary.headRepositoryNameWithOwner !== undefined
      ? { headRepositoryNameWithOwner: summary.headRepositoryNameWithOwner }
      : {}),
    ...(summary.headRepositoryOwnerLogin !== undefined
      ? { headRepositoryOwnerLogin: summary.headRepositoryOwnerLogin }
      : {}),
    ...(summary.headSha ? { headSha: summary.headSha } : {}),
    ...(summary.baseSha ? { baseSha: summary.baseSha } : {}),
    ...(summary.mergeability ? { mergeability: summary.mergeability } : {}),
    ...(summary.checkRollup ? { checkRollup: summary.checkRollup } : {}),
    ...(stackSummary ? { stackSummary } : {}),
    ...(summary.createdAt ? { createdAt: summary.createdAt } : {}),
    ...(summary.reviewDecision !== undefined ? { reviewDecision: summary.reviewDecision } : {}),
    ...(summary.additions !== undefined ? { additions: summary.additions } : {}),
    ...(summary.deletions !== undefined ? { deletions: summary.deletions } : {}),
    ...(summary.changedFiles !== undefined ? { changedFiles: summary.changedFiles } : {}),
  };
}

function toIssueSummary(raw: GitHubIssues.NormalizedGitHubIssueRecord): SourceControlIssueSummary {
  return {
    provider: "github",
    number: raw.number,
    title: raw.title,
    url: raw.url,
    state: raw.state,
    ...(raw.author ? { author: raw.author } : {}),
    updatedAt: raw.updatedAt.pipe(Option.map((s) => DateTime.fromDateUnsafe(new Date(s)))),
    labels: raw.labels,
    ...(raw.assignees.length > 0 ? { assignees: raw.assignees } : {}),
    ...(typeof raw.commentsCount === "number" ? { commentsCount: raw.commentsCount } : {}),
  };
}

function toSourceControlComment(
  raw: {
    readonly id?: string;
    readonly author: string;
    readonly body: string;
    readonly createdAt: string;
    readonly authorAssociation?: string;
    readonly reviewState?: SourceControlIssueComment["reviewState"];
    readonly reactions?: SourceControlIssueComment["reactions"];
  },
  context: {
    readonly itemAuthor: string | null | undefined;
    readonly repositoryOwner: string | null;
  },
): SourceControlIssueComment {
  return {
    ...(raw.id ? { id: raw.id } : {}),
    author: raw.author,
    body: stripCommentMutationMarker(raw.body),
    createdAt: DateTime.fromDateUnsafe(new Date(raw.createdAt)),
    ...(raw.authorAssociation ? { authorAssociation: raw.authorAssociation } : {}),
    authorRole: classifySourceControlCommentAuthorRole({
      commentAuthor: raw.author,
      itemAuthor: context.itemAuthor,
      repositoryOwner: context.repositoryOwner,
      authorAssociation: raw.authorAssociation,
    }),
    ...(raw.reviewState ? { reviewState: raw.reviewState } : {}),
    ...(raw.reactions && raw.reactions.length > 0 ? { reactions: raw.reactions } : {}),
  };
}

function toIssueDetail(
  raw: GitHubIssues.NormalizedGitHubIssueDetail,
  options: { readonly fullContent: boolean },
): SourceControlIssueDetail {
  const comments = raw.comments.map((comment) => ({
    ...comment,
    body: stripCommentMutationMarker(comment.body),
  }));
  const content = options.fullContent
    ? { body: raw.body, comments, truncated: false }
    : truncateSourceControlDetailContent({ body: raw.body, comments });
  const repositoryOwner = parseGitHubRepositoryOwnerFromUrl(raw.url);
  return {
    ...toIssueSummary(raw),
    body: content.body,
    comments: content.comments.map((c) =>
      toSourceControlComment(c, { itemAuthor: raw.author, repositoryOwner }),
    ),
    truncated: content.truncated,
  };
}

function toChangeRequestDetail(
  raw: GitHubCli.GitHubPullRequestDetail,
  options: { readonly fullContent: boolean },
): SourceControlChangeRequestDetail {
  const comments = raw.comments.map((comment) => ({
    ...comment,
    body: stripCommentMutationMarker(comment.body),
  }));
  const content = options.fullContent
    ? { body: raw.body, comments, truncated: false }
    : truncateSourceControlDetailContent({ body: raw.body, comments });
  const repositoryOwner = parseGitHubRepositoryOwnerFromUrl(raw.url);
  return {
    ...toChangeRequest(raw),
    body: content.body,
    comments: content.comments.map((c) =>
      toSourceControlComment(c, { itemAuthor: raw.author, repositoryOwner }),
    ),
    truncated: content.truncated,
    ...(raw.linkedIssueNumbers.length > 0 ? { linkedIssueNumbers: raw.linkedIssueNumbers } : {}),
    ...(raw.reviewers && raw.reviewers.length > 0 ? { reviewers: raw.reviewers } : {}),
    ...(raw.commits && raw.commits.length > 0 ? { commits: raw.commits } : {}),
    ...(typeof raw.additions === "number" ? { additions: raw.additions } : {}),
    ...(typeof raw.deletions === "number" ? { deletions: raw.deletions } : {}),
    ...(typeof raw.changedFiles === "number" ? { changedFiles: raw.changedFiles } : {}),
    ...(raw.files && raw.files.length > 0 ? { files: raw.files } : {}),
    ...(raw.reviewerStates ? { reviewerStates: raw.reviewerStates } : {}),
    ...(raw.mergeStateStatus ? { mergeStateStatus: raw.mergeStateStatus } : {}),
    ...(raw.autoMerge !== undefined ? { autoMerge: raw.autoMerge } : {}),
    ...(raw.closedAt ? { closedAt: raw.closedAt } : {}),
    ...(raw.mergedAt ? { mergedAt: raw.mergedAt } : {}),
    ...(raw.mergedBy ? { mergedBy: raw.mergedBy } : {}),
  };
}

function optionFromString(value: string | null | undefined): Option.Option<string> {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

function dateTimeOption(value: string | null | undefined): Option.Option<DateTime.Utc> {
  const trimmed = value?.trim() ?? "";
  if (trimmed.length === 0) return Option.none();
  const date = new Date(trimmed);
  if (!Number.isFinite(date.getTime())) return Option.none();
  return Option.some(DateTime.fromDateUnsafe(date));
}

/** A pull request's state as `getPullRequestState` and `getLinkStates` report it. */
function pullRequestLinkState(record: GitHubRepositoryLists.GitHubPullRequestStateRecord): {
  readonly state: "open" | "closed" | "merged";
  readonly isDraft: boolean;
  readonly terminalAt: DateTime.Utc | null;
} {
  const terminal =
    record.state === "merged"
      ? (record.mergedAt ?? record.closedAt)
      : record.state === "closed"
        ? record.closedAt
        : null;
  const terminalAt = terminal === null ? null : DateTime.make(terminal);
  return {
    state: record.state,
    isDraft: record.isDraft,
    terminalAt: terminalAt !== null && Option.isSome(terminalAt) ? terminalAt.value : null,
  };
}

function durationMsOption(
  startedAt: string | null | undefined,
  finishedAt: string | null | undefined,
): Option.Option<number> {
  const started = startedAt ? new Date(startedAt) : null;
  const finished = finishedAt ? new Date(finishedAt) : null;
  if (
    started === null ||
    finished === null ||
    !Number.isFinite(started.getTime()) ||
    !Number.isFinite(finished.getTime())
  ) {
    return Option.none();
  }
  return Option.some(Math.max(0, finished.getTime() - started.getTime()));
}

/**
 * Pick the commit oid of the most recent run in a branch-scoped result. GitHub
 * returns runs newest-first, but we compare start times defensively and fall
 * back to that ordering when timestamps are absent or tied. Returns null when
 * no usable oid is present (e.g. the placeholder "unknown").
 */
function newestWorkflowRunCommitOid(
  runs: ReadonlyArray<GitHubCli.GitHubWorkflowRun>,
): string | null {
  let newest: GitHubCli.GitHubWorkflowRun | null = null;
  for (const run of runs) {
    if (newest === null || (run.startedAt ?? "") > (newest.startedAt ?? "")) {
      newest = run;
    }
  }
  const oid = newest?.commit.oid.trim();
  return oid && oid !== "unknown" ? oid : null;
}

function toWorkflowRun(raw: GitHubCli.GitHubWorkflowRun): SourceControlWorkflowRun {
  return {
    provider: "github",
    runId: raw.runId,
    workflowName: raw.workflowName,
    ...(raw.displayTitle ? { displayTitle: raw.displayTitle } : {}),
    branch: optionFromString(raw.branch),
    ...(raw.event ? { event: raw.event } : {}),
    commit: raw.commit,
    actor: optionFromString(raw.actor),
    status: raw.status,
    conclusion: optionFromString(raw.conclusion),
    startedAt: dateTimeOption(raw.startedAt),
    updatedAt: dateTimeOption(raw.updatedAt),
    durationMs: durationMsOption(raw.startedAt, raw.updatedAt),
    url: raw.url,
  };
}

function toWorkflowStep(
  raw: GitHubCli.GitHubWorkflowJob["steps"][number],
): SourceControlWorkflowStep {
  return {
    number: Math.max(0, Math.trunc(raw.number)),
    name: raw.name,
    status: raw.status,
    conclusion: optionFromString(raw.conclusion),
    startedAt: dateTimeOption(raw.startedAt),
    completedAt: dateTimeOption(raw.completedAt),
    durationMs: durationMsOption(raw.startedAt, raw.completedAt),
  };
}

function toWorkflowJob(raw: GitHubCli.GitHubWorkflowJob): SourceControlWorkflowJob {
  return {
    jobId: raw.jobId,
    name: raw.name,
    status: raw.status,
    conclusion: optionFromString(raw.conclusion),
    startedAt: dateTimeOption(raw.startedAt),
    completedAt: dateTimeOption(raw.completedAt),
    durationMs: durationMsOption(raw.startedAt, raw.completedAt),
    url: optionFromString(raw.url),
    steps: raw.steps.map(toWorkflowStep),
  };
}

function truncateWorkflowLog(
  log: string,
): Pick<SourceControlWorkflowJobLogResult, "log" | "truncated"> {
  if (Buffer.byteLength(log, "utf8") <= SOURCE_CONTROL_WORKFLOW_LOG_MAX_BYTES) {
    return { log, truncated: false };
  }
  const buffer = Buffer.from(log, "utf8").subarray(0, SOURCE_CONTROL_WORKFLOW_LOG_MAX_BYTES);
  return { log: buffer.toString("utf8"), truncated: true };
}

/**
 * Head branches a landed merge leaves behind, top layer first: the merged
 * pull request's own (unless it comes from a fork, which is not ours to
 * delete) and, for a stacked merge, every open layer below it, which lands
 * with it. A lower layer's head is the base of the layer above, so it always
 * lives in the base repository.
 */
export function landedHeadBranches(input: {
  readonly pullRequest: {
    readonly number: number;
    readonly headRefName: string;
    readonly isCrossRepository?: boolean | undefined;
  };
  readonly stack: SourceControlChangeRequestStack | null;
}): ReadonlyArray<string> {
  const { pullRequest, stack } = input;
  const position = stack?.entries.find((entry) => entry.number === pullRequest.number)?.position;
  const lower =
    stack && position !== undefined
      ? stack.entries
          .filter((entry) => entry.position < position && entry.state === "open")
          .toSorted((left, right) => right.position - left.position)
          .map((entry) => entry.headRefName)
      : [];
  const own = pullRequest.isCrossRepository === true ? [] : [pullRequest.headRefName];
  return [...new Set([...own, ...lower])];
}

export const make = Effect.fn("makeGitHubSourceControlProvider")(function* () {
  const github = yield* GitHubCli.GitHubCli;
  const fileSystem = yield* FileSystem.FileSystem;
  const invokeGitHubEffect = <A>(
    operation: string,
    invoke: () => Effect.Effect<A, GitHubCli.GitHubCliError>,
  ): Effect.Effect<A, GitHubCli.GitHubCliError> =>
    Effect.try({
      try: invoke,
      catch: (cause) =>
        new GitHubCli.GitHubCliError({
          operation,
          detail: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
    }).pipe(Effect.flatten);

  /**
   * Stack summaries by repository and number, shared for a minute, for the
   * searches that still list through `gh` (lists read them in their own
   * GraphQL request). Searches overlap as the query is typed, and each would
   * otherwise ask GitHub again for the same pull requests; concurrent
   * searches wait for the read already in flight. Failed reads are not kept.
   */
  const stackSummaries = new Map<
    string,
    {
      readonly expiresAtMs: number;
      readonly summary: Deferred.Deferred<SourceControlChangeRequestStackSummary | null>;
    }
  >();
  const STACK_SUMMARY_REUSE_MS = 60_000;
  const STACK_SUMMARY_CAPACITY = 2_048;

  const readStackSummaries = (input: {
    readonly cwd: string;
    readonly key: string;
    readonly host: string;
    readonly repository: string;
    readonly numbers: ReadonlyArray<number>;
  }) =>
    // Registration is uninterruptible and this read settles the deferreds it
    // registered itself (not whatever the map holds by then: an entry may be
    // evicted or replaced meanwhile), so lists waiting on them never hang.
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const nowMs = Date.now();
        const owned: Array<
          readonly [
            number,
            string,
            Deferred.Deferred<SourceControlChangeRequestStackSummary | null>,
          ]
        > = [];
        const waits: Array<
          readonly [number, Deferred.Deferred<SourceControlChangeRequestStackSummary | null>]
        > = [];
        for (const number of new Set(input.numbers)) {
          const entryKey = `${input.key}\u0000${number}`;
          const cached = stackSummaries.get(entryKey);
          if (cached && cached.expiresAtMs > nowMs) {
            waits.push([number, cached.summary]);
            continue;
          }
          const summary = yield* Deferred.make<SourceControlChangeRequestStackSummary | null>();
          stackSummaries.set(entryKey, { expiresAtMs: nowMs + STACK_SUMMARY_REUSE_MS, summary });
          owned.push([number, entryKey, summary]);
          waits.push([number, summary]);
        }
        for (const oldest of stackSummaries.keys()) {
          if (stackSummaries.size <= STACK_SUMMARY_CAPACITY) break;
          stackSummaries.delete(oldest);
        }
        if (owned.length > 0) {
          // Settled however the read ends (failure, defect, interruption);
          // only answers are kept.
          const settle = (
            fetched: ReadonlyMap<number, SourceControlChangeRequestStackSummary> | null,
          ) =>
            Effect.forEach(
              owned,
              ([number, entryKey, summary]) =>
                Effect.suspend(() => {
                  if (fetched === null && stackSummaries.get(entryKey)?.summary === summary) {
                    stackSummaries.delete(entryKey);
                  }
                  return Deferred.succeed(summary, fetched?.get(number) ?? null);
                }),
              { discard: true },
            );
          yield* restore(
            invokeGitHubEffect("getPullRequestStackSummaries", () =>
              github.getPullRequestStackSummaries({
                cwd: input.cwd,
                host: input.host,
                repository: input.repository,
                numbers: owned.map(([number]) => number),
              }),
            ),
          ).pipe(
            Effect.onExit((exit) => settle(exit._tag === "Success" ? exit.value : null)),
            Effect.exit,
          );
        }
        const summaries = new Map<number, SourceControlChangeRequestStackSummary>();
        for (const [number, deferred] of waits) {
          const summary = yield* restore(Deferred.await(deferred));
          if (summary) summaries.set(number, summary);
        }
        return summaries;
      }),
    );

  const enrichChangeRequestsWithStacks = (input: {
    readonly cwd: string;
    readonly items: ReadonlyArray<ChangeRequest>;
  }): Effect.Effect<ReadonlyArray<ChangeRequest>> =>
    Effect.gen(function* () {
      const groups = new Map<
        string,
        {
          readonly host: string;
          readonly repository: string;
          readonly numbers: number[];
        }
      >();
      for (const item of input.items) {
        const identity = parseGitHubRepositoryIdentityFromUrl(item.url);
        if (!identity) continue;
        const key = `${identity.host}\u0000${identity.nameWithOwner.toLowerCase()}`;
        const existing = groups.get(key);
        if (existing) {
          existing.numbers.push(item.number);
        } else {
          groups.set(key, {
            host: identity.host,
            repository: identity.nameWithOwner,
            numbers: [item.number],
          });
        }
      }
      if (groups.size === 0) return input.items;

      const groupSummaries = yield* Effect.forEach(
        groups.entries(),
        ([key, group]) =>
          readStackSummaries({
            cwd: input.cwd,
            key,
            host: group.host,
            repository: group.repository,
            numbers: group.numbers,
          }).pipe(Effect.map((summaries) => ({ key, summaries }))),
        { concurrency: 2 },
      );
      const summaries = new Map<string, SourceControlChangeRequestStackSummary>();
      for (const result of groupSummaries) {
        for (const [number, summary] of result.summaries) {
          summaries.set(`${result.key}\u0000${number}`, summary);
        }
      }
      if (summaries.size === 0) return input.items;
      return input.items.map((item) => {
        const identity = parseGitHubRepositoryIdentityFromUrl(item.url);
        if (!identity) return item;
        const key = `${identity.host}\u0000${identity.nameWithOwner.toLowerCase()}`;
        const stackSummary = summaries.get(`${key}\u0000${item.number}`);
        return stackSummary ? { ...item, stackSummary } : item;
      });
    }).pipe(Effect.catch(() => Effect.succeed(input.items)));

  const withTempBodyFile = <A>(
    input: {
      readonly operation: string;
      readonly prefix: string;
      readonly body: string;
    },
    useBodyFile: (bodyFile: string) => Effect.Effect<A, SourceControlProviderError>,
  ) => withSourceControlBodyFile(fileSystem, { ...input, provider: "github" }, useBodyFile);

  const listChangeRequests: SourceControlProvider.SourceControlProviderShape["listChangeRequests"] =
    (input) => {
      const enrich = (items: ReadonlyArray<ChangeRequest>) =>
        input.includeStackSummary === false
          ? Effect.succeed(items)
          : enrichChangeRequestsWithStacks({ cwd: input.cwd, items });
      const headSelector = input.headSelector.trim();
      const query = input.query?.trim() ?? "";
      // Involvement and free-text search are server-side GitHub search scopes.
      const searchScoped = input.involvement !== undefined || query.length > 0;
      if (
        input.state === "open" &&
        headSelector.length > 0 &&
        !searchScoped &&
        input.fields !== "summary"
      ) {
        return github
          .listOpenPullRequests({
            cwd: input.cwd,
            headSelector,
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
          })
          .pipe(
            Effect.map((items) => items.map((item) => toChangeRequest(item))),
            Effect.flatMap(enrich),
            Effect.mapError((error) => providerError("listChangeRequests", error)),
          );
      }

      // Rows for lists (the page, overview, explorer and pickers share one
      // superset): one GraphQL request with comment counts, not bodies, and
      // stack summaries in the same request instead of a second round trip.
      // The summary view (the change request index, branch lookups, pickers)
      // is the same list with only identity, branches, state and timestamps.
      // Free-text search keeps `gh`'s own search (its advanced-search syntax).
      if (query.length === 0) {
        const summary = input.fields === "summary";
        return github
          .listPullRequests({
            cwd: input.cwd,
            state: input.state,
            ...(headSelector.length > 0 ? { headSelector } : {}),
            ...(input.involvement !== undefined ? { involvement: input.involvement } : {}),
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
            ...(summary ? { fields: "summary" as const } : {}),
            ...(summary || input.includeStackSummary === false
              ? { includeStackSummary: false }
              : {}),
          })
          .pipe(
            Effect.map((items) =>
              items.map((item) => toChangeRequest(item.summary, item.stackSummary ?? undefined)),
            ),
            // Summary rows carry no stacks; a caller that wants them anyway
            // gets the separate lookup, as before.
            Effect.flatMap((items) => (summary ? enrich(items) : Effect.succeed(items))),
            Effect.mapError((error) => providerError("listChangeRequests", error)),
          );
      }

      const stateArg: ChangeRequestState | "all" = input.state;
      const executeListChangeRequests = (jsonFields: ReadonlyArray<string>) =>
        github.execute({
          cwd: input.cwd,
          args: GitHubPullRequestMutations.buildGitHubPullRequestSearchListArgs({
            involvement: input.involvement,
            query,
            state: stateArg,
            headSelector,
            limit: input.limit ?? 20,
            jsonFields: GitHubCli.formatGitHubJsonFields(jsonFields),
          }),
        });

      const listed =
        input.fields === "summary"
          ? executeListChangeRequests(GitHubCli.GITHUB_PULL_REQUEST_SUMMARY_LIST_JSON_FIELDS)
          : executeListChangeRequests(GitHubCli.GITHUB_PULL_REQUEST_LIST_JSON_FIELDS).pipe(
              Effect.catchIf(GitHubCli.isStatusCheckRollupAccessError, () =>
                executeListChangeRequests(
                  GitHubCli.withoutStatusCheckRollupJsonField(
                    GitHubCli.GITHUB_PULL_REQUEST_LIST_JSON_FIELDS,
                  ),
                ),
              ),
            );
      return listed.pipe(
        Effect.flatMap((result) => {
          const raw = result.stdout.trim();
          if (raw.length === 0) {
            return Effect.succeed([]);
          }
          return Effect.sync(() => GitHubPullRequests.decodeGitHubPullRequestListJson(raw)).pipe(
            Effect.flatMap((decoded) =>
              Result.isSuccess(decoded)
                ? Effect.succeed(decoded.success.map((item) => toChangeRequest(item)))
                : Effect.fail(
                    new SourceControlProviderError({
                      provider: "github",
                      operation: "listChangeRequests",
                      detail: "GitHub CLI returned invalid change request JSON.",
                      cause: decoded.failure,
                    }),
                  ),
            ),
          );
        }),
        Effect.flatMap(enrich),
        Effect.mapError((error) =>
          Schema.is(SourceControlProviderError)(error)
            ? error
            : providerError("listChangeRequests", error),
        ),
      );
    };

  /**
   * Which rollup checks are required, read on the head the rollup describes.
   * Skipped without checks to mark; a failed lookup leaves every check
   * unmarked (unknown, which is not the same as optional).
   */
  const readRequiredChecks = (input: {
    readonly cwd: string;
    readonly host: string;
    readonly repository: string;
    readonly detail: GitHubCli.GitHubPullRequestDetail;
  }): Effect.Effect<ReadonlyArray<GitHubRequiredChecks.NormalizedGitHubRequiredCheck>> => {
    const { detail } = input;
    const headSha = detail.headSha;
    if (!headSha || !detail.checkRollup || detail.checkRollup.length === 0) {
      return Effect.succeed([]);
    }
    return invokeGitHubEffect("getPullRequestRequiredChecks", () =>
      github.getPullRequestRequiredChecks({
        cwd: input.cwd,
        host: input.host,
        repository: input.repository,
        number: detail.number,
        headSha,
      }),
    ).pipe(Effect.orElseSucceed(() => []));
  };

  const getChangeRequestDetail: SourceControlProvider.SourceControlProviderShape["getChangeRequestDetail"] =
    (input) =>
      Effect.gen(function* () {
        const raw = yield* github
          .getPullRequestDetail({ cwd: input.cwd, reference: input.reference })
          .pipe(Effect.mapError((error) => providerError("getChangeRequestDetail", error)));
        const detail = toChangeRequestDetail(raw, { fullContent: input.fullContent ?? false });
        if (input.identityOnly) return detail;
        const identity = parseGitHubRepositoryIdentityFromUrl(raw.url);
        if (!identity) return { ...detail, stackMetadataIncomplete: true };

        const enhancements = yield* Effect.all(
          {
            stack: invokeGitHubEffect("getPullRequestStack", () =>
              github.getPullRequestStack({
                cwd: input.cwd,
                host: identity.host,
                repository: identity.nameWithOwner,
                number: raw.number,
              }),
            ).pipe(
              Effect.match({
                onSuccess: (value) => ({ ok: true as const, value }),
                onFailure: () => ({ ok: false as const }),
              }),
            ),
            capabilities: invokeGitHubEffect("getRepositoryMergeCapabilities", () =>
              github.getRepositoryMergeCapabilities({
                cwd: input.cwd,
                host: identity.host,
                repository: identity.nameWithOwner,
              }),
            ).pipe(
              Effect.match({
                onSuccess: (value) => ({ ok: true as const, value }),
                onFailure: () => ({ ok: false as const }),
              }),
            ),
            requiredChecks: readRequiredChecks({
              cwd: input.cwd,
              host: identity.host,
              repository: identity.nameWithOwner,
              detail: raw,
            }),
          },
          { concurrency: 3 },
        );
        const stack = enhancements.stack.ok ? enhancements.stack.value : null;
        const capabilities = enhancements.capabilities.ok ? enhancements.capabilities.value : null;
        return {
          ...detail,
          ...(detail.checkRollup && enhancements.requiredChecks.length > 0
            ? {
                checkRollup: GitHubRequiredChecks.applyGitHubRequiredChecks(
                  detail.checkRollup,
                  enhancements.requiredChecks,
                ),
              }
            : {}),
          ...(stack ? { stack } : {}),
          stackMetadataIncomplete: !enhancements.stack.ok,
          ...(capabilities
            ? {
                mergeCapabilities: {
                  merge: capabilities.merge,
                  squash: capabilities.squash,
                  rebase: capabilities.rebase,
                },
              }
            : {}),
          ...(capabilities?.deleteBranchOnMerge !== undefined
            ? { deleteBranchOnMerge: capabilities.deleteBranchOnMerge }
            : {}),
        };
      });

  const provider = SourceControlProvider.SourceControlProvider.of({
    kind: "github",
    listChangeRequests,
    getChangeRequest: (input) =>
      github.getPullRequest(input).pipe(
        Effect.map(toChangeRequest),
        Effect.mapError((error) => providerError("getChangeRequest", error)),
      ),
    createChangeRequest: (input) =>
      github
        .createPullRequest({
          cwd: input.cwd,
          baseBranch: input.baseRefName,
          headSelector: input.headSelector,
          title: input.title,
          bodyFile: input.bodyFile,
          ...(input.draft ? { draft: true } : {}),
        })
        .pipe(Effect.mapError((error) => providerError("createChangeRequest", error))),
    getRepositoryCloneUrls: (input) =>
      github
        .getRepositoryCloneUrls(input)
        .pipe(Effect.mapError((error) => providerError("getRepositoryCloneUrls", error))),
    createRepository: (input) =>
      github
        .createRepository(input)
        .pipe(Effect.mapError((error) => providerError("createRepository", error))),
    getDefaultBranch: (input) =>
      github
        .getDefaultBranch(input)
        .pipe(Effect.mapError((error) => providerError("getDefaultBranch", error))),
    checkoutChangeRequest: (input) =>
      github
        .checkoutPullRequest(input)
        .pipe(Effect.mapError((error) => providerError("checkoutChangeRequest", error))),
    listIssues: (input) =>
      github
        .listIssues({
          cwd: input.cwd,
          state: input.state,
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
        })
        .pipe(
          Effect.map((items) => items.map(toIssueSummary)),
          Effect.mapError((error) => providerError("listIssues", error)),
        ),
    getIssue: (input) =>
      github.getIssue({ cwd: input.cwd, reference: input.reference }).pipe(
        Effect.map((raw) => toIssueDetail(raw, { fullContent: input.fullContent ?? false })),
        Effect.mapError((error) => providerError("getIssue", error)),
      ),
    addIssueComment: (input) =>
      Effect.gen(function* () {
        const existing = input.clientMutationId
          ? yield* github
              .getIssue({ cwd: input.cwd, reference: input.reference })
              .pipe(Effect.mapError((error) => providerError("addIssueComment", error)))
          : null;
        if (existing && hasCommentMutationMarker(existing.comments, input.clientMutationId)) {
          return toIssueDetail(existing, { fullContent: true });
        }

        yield* withTempBodyFile(
          {
            operation: "addIssueComment",
            prefix: "ryco-gh-comment-body-",
            body: appendCommentMutationMarker(input.body, input.clientMutationId),
          },
          (bodyFile) =>
            github
              .addIssueComment({
                cwd: input.cwd,
                reference: input.reference,
                bodyFile,
              })
              .pipe(Effect.mapError((error) => providerError("addIssueComment", error))),
        );
        const updated = yield* github
          .getIssue({ cwd: input.cwd, reference: input.reference })
          .pipe(Effect.mapError((error) => providerError("addIssueComment", error)));
        return toIssueDetail(updated, { fullContent: true });
      }),
    addIssueCommentReaction: (input) =>
      Effect.gen(function* () {
        const reactionGroups = yield* github
          .getCommentReactionGroups({ cwd: input.cwd, commentIds: [input.commentId] })
          .pipe(Effect.mapError((error) => providerError("addIssueCommentReaction", error)));
        const viewerHasReacted =
          reactionGroups
            .find((group) => group.id === input.commentId)
            ?.reactions.find((reaction) => reaction.content === input.content)?.viewerHasReacted ===
          true;
        const reactionMutation = viewerHasReacted ? github.removeReaction : github.addReaction;
        yield* reactionMutation({
          cwd: input.cwd,
          subjectId: input.commentId,
          content: input.content,
        }).pipe(Effect.mapError((error) => providerError("addIssueCommentReaction", error)));
        const updated = yield* github
          .getIssue({ cwd: input.cwd, reference: input.reference })
          .pipe(Effect.mapError((error) => providerError("addIssueCommentReaction", error)));
        return toIssueDetail(updated, { fullContent: true });
      }),
    searchIssues: (input) =>
      github
        .searchIssues({
          cwd: input.cwd,
          ...(input.state !== undefined ? { state: input.state } : {}),
          query: input.query,
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
        })
        .pipe(
          Effect.map((items) => items.map(toIssueSummary)),
          Effect.mapError((error) => providerError("searchIssues", error)),
        ),
    searchChangeRequests: (input) =>
      github
        .searchPullRequests({
          cwd: input.cwd,
          ...(input.state !== undefined ? { state: input.state } : {}),
          query: input.query,
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
        })
        .pipe(
          Effect.map((items) => items.map((item) => toChangeRequest(item))),
          Effect.flatMap((items) => enrichChangeRequestsWithStacks({ cwd: input.cwd, items })),
          Effect.mapError((error) => providerError("searchChangeRequests", error)),
        ),
    getChangeRequestDetail,
    mergeChangeRequest: (input) =>
      Effect.gen(function* () {
        const pullRequest = yield* github.getPullRequest({
          cwd: input.cwd,
          reference: input.reference,
        });
        const identity = parseGitHubRepositoryIdentityFromUrl(pullRequest.url);
        if (!identity) {
          return yield* new SourceControlProviderError({
            provider: "github",
            operation: "mergeChangeRequest",
            detail: "Could not verify the pull request's base GitHub repository.",
          });
        }

        const { stack, capabilities } = yield* Effect.all(
          {
            stack: github.getPullRequestStack({
              cwd: input.cwd,
              host: identity.host,
              repository: identity.nameWithOwner,
              number: pullRequest.number,
            }),
            capabilities: github.getRepositoryMergeCapabilities({
              cwd: input.cwd,
              host: identity.host,
              repository: identity.nameWithOwner,
            }),
          },
          { concurrency: 2 },
        ).pipe(Effect.mapError((error) => providerError("mergeChangeRequest", error)));
        if (!capabilities[input.mergeMethod]) {
          return yield* new SourceControlProviderError({
            provider: "github",
            operation: "mergeChangeRequest",
            detail: `The ${input.mergeMethod} merge method is disabled for this repository.`,
          });
        }
        if (
          input.expectedHeadSha &&
          pullRequest.headSha &&
          pullRequest.headSha !== input.expectedHeadSha
        ) {
          return yield* new SourceControlProviderError({
            provider: "github",
            operation: "mergeChangeRequest",
            detail:
              "The pull request's head changed since it was loaded. Refresh and review the new commits, then try again.",
          });
        }
        const result = yield* github
          .mergePullRequestAsync({
            cwd: input.cwd,
            host: identity.host,
            repository: identity.nameWithOwner,
            number: pullRequest.number,
            mergeMethod: input.mergeMethod,
            stackMembership: stack ? "stacked" : "standalone",
            ...(input.expectedHeadSha ? { expectedHeadSha: input.expectedHeadSha } : {}),
          })
          .pipe(Effect.mapError((error) => providerError("mergeChangeRequest", error)));
        // A queued merge has not landed yet. A stacked merge lands every open
        // layer below, so their branches go too.
        if (
          input.deleteBranch === true &&
          result.outcome === "merged" &&
          capabilities.deleteBranchOnMerge !== true
        ) {
          yield* Effect.forEach(
            landedHeadBranches({ pullRequest, stack }),
            (branch) =>
              github
                .deleteBranch({
                  cwd: input.cwd,
                  host: identity.host,
                  repository: identity.nameWithOwner,
                  branch,
                })
                .pipe(
                  // The merge itself succeeded; a failed cleanup must not report it as failed.
                  Effect.catch((error) =>
                    Effect.logWarning("Merged pull request but could not delete a head branch.", {
                      branch,
                      detail: error.detail,
                    }),
                  ),
                ),
            { discard: true },
          );
        }
        return result;
      }).pipe(
        Effect.mapError((error) =>
          Schema.is(SourceControlProviderError)(error)
            ? error
            : providerError("mergeChangeRequest", error),
        ),
      ),
    addChangeRequestComment: (input) =>
      Effect.gen(function* () {
        const existing = input.clientMutationId
          ? yield* github
              .getPullRequestDetail({ cwd: input.cwd, reference: input.reference })
              .pipe(Effect.mapError((error) => providerError("addChangeRequestComment", error)))
          : null;
        if (existing && hasCommentMutationMarker(existing.comments, input.clientMutationId)) {
          return toChangeRequestDetail(existing, { fullContent: true });
        }

        yield* withTempBodyFile(
          {
            operation: "addChangeRequestComment",
            prefix: "ryco-gh-comment-body-",
            body: appendCommentMutationMarker(input.body, input.clientMutationId),
          },
          (bodyFile) =>
            github
              .addPullRequestComment({
                cwd: input.cwd,
                reference: input.reference,
                bodyFile,
              })
              .pipe(Effect.mapError((error) => providerError("addChangeRequestComment", error))),
        );
        const updated = yield* github
          .getPullRequestDetail({ cwd: input.cwd, reference: input.reference })
          .pipe(Effect.mapError((error) => providerError("addChangeRequestComment", error)));
        return toChangeRequestDetail(updated, { fullContent: true });
      }),
    addChangeRequestCommentReaction: (input) =>
      Effect.gen(function* () {
        const reactionGroups = yield* github
          .getCommentReactionGroups({ cwd: input.cwd, commentIds: [input.commentId] })
          .pipe(
            Effect.mapError((error) => providerError("addChangeRequestCommentReaction", error)),
          );
        const viewerHasReacted =
          reactionGroups
            .find((group) => group.id === input.commentId)
            ?.reactions.find((reaction) => reaction.content === input.content)?.viewerHasReacted ===
          true;
        const reactionMutation = viewerHasReacted ? github.removeReaction : github.addReaction;
        yield* reactionMutation({
          cwd: input.cwd,
          subjectId: input.commentId,
          content: input.content,
        }).pipe(
          Effect.mapError((error) => providerError("addChangeRequestCommentReaction", error)),
        );
        const updated = yield* github
          .getPullRequestDetail({ cwd: input.cwd, reference: input.reference })
          .pipe(
            Effect.mapError((error) => providerError("addChangeRequestCommentReaction", error)),
          );
        return toChangeRequestDetail(updated, { fullContent: true });
      }),
    getChangeRequestFilesViewed: (input) =>
      github
        .getPullRequestFilesViewed(input)
        .pipe(Effect.mapError((error) => providerError("getChangeRequestFilesViewed", error))),
    setChangeRequestFileViewed: (input) =>
      github
        .setPullRequestFileViewed(input)
        .pipe(Effect.mapError((error) => providerError("setChangeRequestFileViewed", error))),
    getChangeRequestDiff: (input) =>
      github
        .getPullRequestDiff(input)
        .pipe(Effect.mapError((error) => providerError("getChangeRequestDiff", error))),
    getChangeRequestActivity: (input) =>
      github
        .getPullRequestActivity({ cwd: input.cwd, reference: input.reference })
        .pipe(Effect.mapError((error) => providerError("getChangeRequestActivity", error))),
    // The pull request's own URL names the repository and host, whichever checkout reads it.
    getChangeRequestListVersion: (input) =>
      github.getPullRequestListVersion === undefined
        ? Effect.succeed(null)
        : github.getPullRequestListVersion({ cwd: input.cwd }),
    getChangeRequestWatchFingerprint: (input) => {
      const identity = parseGitHubRepositoryIdentityFromUrl(input.url);
      if (!identity) return Effect.succeed(null);
      return github
        .getPullRequestWatchFingerprint({
          cwd: input.cwd,
          host: identity.host,
          repository: identity.nameWithOwner,
          number: input.number,
          ...(input.reuseSinceMs !== undefined ? { reuseSinceMs: input.reuseSinceMs } : {}),
        })
        .pipe(Effect.mapError((cause) => providerError("getChangeRequestWatchFingerprint", cause)));
    },
    getChangeRequestReviewThread: (input) =>
      github
        .getPullRequestReviewThread({
          cwd: input.cwd,
          reference: input.reference,
          threadId: input.threadId,
        })
        .pipe(Effect.mapError((error) => providerError("getChangeRequestReviewThread", error))),
    getChangeRequestFileContents: ({ context: _context, ...input }) =>
      github
        .getPullRequestFileContents(input)
        .pipe(Effect.mapError((error) => providerError("getChangeRequestFileContents", error))),
    submitChangeRequestReview: (input) =>
      github
        .submitPullRequestReview({
          cwd: input.cwd,
          reference: input.reference,
          event: input.event,
          body: input.body,
          comments: input.comments,
          expectedHeadSha: input.expectedHeadSha,
        })
        .pipe(Effect.mapError((error) => providerError("submitChangeRequestReview", error))),
    replyToReviewThread: (input) =>
      github
        .replyToPullRequestReviewThread({
          cwd: input.cwd,
          reference: input.reference,
          threadId: input.threadId,
          body: input.body,
          clientMutationId: input.clientMutationId,
        })
        .pipe(
          Effect.map((thread) => ({ thread })),
          Effect.mapError((error) => providerError("replyToReviewThread", error)),
        ),
    setReviewThreadResolved: (input) =>
      github
        .setPullRequestReviewThreadResolved({
          cwd: input.cwd,
          reference: input.reference,
          threadId: input.threadId,
          resolved: input.resolved,
        })
        .pipe(Effect.mapError((error) => providerError("setReviewThreadResolved", error))),
    updateChangeRequestComment: ({ context: _context, ...input }) =>
      github
        .updatePullRequestComment(input)
        .pipe(Effect.mapError((error) => providerError("updateChangeRequestComment", error))),
    updateChangeRequest: (input) =>
      Effect.gen(function* () {
        const action = input.action;
        const apply = (bodyFile?: string) =>
          github
            .updatePullRequest({
              cwd: input.cwd,
              reference: input.reference,
              action,
              ...(bodyFile ? { bodyFile } : {}),
            })
            .pipe(Effect.mapError((error) => providerError("updateChangeRequest", error)));
        if (action.kind === "edit" && action.body !== undefined) {
          yield* withTempBodyFile(
            { operation: "updateChangeRequest", prefix: "ryco-gh-pr-body-", body: action.body },
            apply,
          );
        } else {
          yield* apply();
        }
        const detail = yield* getChangeRequestDetail({
          cwd: input.cwd,
          reference: input.reference,
          fullContent: true,
        });
        return { detail };
      }),
    createIssue: (input) =>
      withTempBodyFile(
        {
          operation: "createIssue",
          prefix: "ryco-gh-issue-body-",
          body: input.body,
        },
        (bodyFile) =>
          Effect.gen(function* () {
            const created = yield* github
              .createIssue({
                cwd: input.cwd,
                title: input.title,
                bodyFile,
                ...(input.labels ? { labels: input.labels } : {}),
                ...(input.assignees ? { assignees: input.assignees } : {}),
              })
              .pipe(Effect.mapError((cause) => providerError("createIssue", cause)));
            const detail = yield* github
              .getIssue({ cwd: input.cwd, reference: String(created.number) })
              .pipe(
                Effect.mapError((cause) => providerError("createIssue", cause)),
                Effect.catch(() =>
                  Effect.succeed({
                    provider: "github",
                    number: created.number,
                    title: input.title,
                    url: created.url,
                    state: "open" as const,
                    updatedAt: Option.none(),
                  } satisfies SourceControlIssueSummary),
                ),
              );
            if ("body" in detail) {
              return toIssueSummary(detail);
            }
            return detail;
          }),
      ),
    listLabels: (input) =>
      github
        .listLabels({ cwd: input.cwd })
        .pipe(Effect.mapError((cause) => providerError("listLabels", cause))),
    listAssignees: (input) =>
      github.listAssignees({ cwd: input.cwd }).pipe(
        Effect.map((users) =>
          users.map((u) => ({
            login: u.login,
            ...(u.name ? { displayName: u.name } : {}),
            ...(u.avatarUrl ? { avatarUrl: u.avatarUrl } : {}),
          })),
        ),
        Effect.mapError((cause) => providerError("listAssignees", cause)),
      ),
    // The batched state read with one number: one GraphQL document, which the
    // client sends over HTTPS when it can (`gh pr view` always starts gh).
    getPullRequestState: (input) =>
      github.getLinkStates({ cwd: input.cwd, pullRequests: [input.number], issues: [] }).pipe(
        Effect.flatMap((records) => {
          const record = records.pullRequests.get(input.number);
          return record === undefined
            ? Effect.fail(
                new GitHubCli.GitHubCliError({
                  operation: "getPullRequestState",
                  detail: `GitHub could not resolve pull request #${input.number}.`,
                }),
              )
            : Effect.succeed(pullRequestLinkState(record));
        }),
        Effect.mapError((cause) => providerError("getPullRequestState", cause)),
      ),
    getLinkStates: (input) =>
      github
        .getLinkStates({
          cwd: input.cwd,
          pullRequests: input.pullRequestNumbers,
          issues: input.issueNumbers,
        })
        .pipe(
          Effect.map((records) => ({
            pullRequests: new Map(
              [...records.pullRequests].map(
                ([number, record]) => [number, pullRequestLinkState(record)] as const,
              ),
            ),
            issues: records.issues,
          })),
          Effect.mapError((cause) => providerError("getLinkStates", cause)),
        ),
    searchInvolvedChangeRequests: (input) =>
      github
        .searchInvolvedPullRequests({
          cwd: input.cwd,
          host:
            (input.context ? changeRequestHostName(input.context.provider.baseUrl) : null) ??
            "github.com",
          involvement: input.involvement,
          state: input.state,
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
        })
        .pipe(
          Effect.map((page) => ({
            host: page.host,
            viewerLogin: page.viewerLogin,
            items: page.items.map((item) => toChangeRequest(item.summary)),
            truncated: page.truncated,
            skippedRows: page.skippedRows,
          })),
          Effect.mapError((cause) => providerError("searchInvolvedChangeRequests", cause)),
        ),
    // Only the state: one aliased GraphQL read, not the issue's body, comments and
    // comment reactions.
    getIssueState: (input) =>
      github.getLinkStates({ cwd: input.cwd, pullRequests: [], issues: [input.number] }).pipe(
        Effect.flatMap((records) => {
          const state = records.issues.get(input.number);
          return state === undefined
            ? Effect.fail(
                new GitHubCli.GitHubCliError({
                  operation: "getIssueState",
                  detail: `GitHub could not resolve issue #${input.number}.`,
                }),
              )
            : Effect.succeed({ state });
        }),
        Effect.mapError((cause) => providerError("getIssueState", cause)),
      ),
    listWorkflowRuns: (input) =>
      Effect.gen(function* () {
        let repositoryNameWithOwner: string | null = null;
        let headSha: string | null = input.commitSha?.trim() || null;

        if (input.pullRequestNumber !== undefined && headSha === null) {
          const context = yield* github.getPullRequestWorkflowContext({
            cwd: input.cwd,
            reference: String(input.pullRequestNumber),
          });
          repositoryNameWithOwner =
            context.baseRepositoryNameWithOwner ?? context.headRepositoryNameWithOwner;
          headSha = context.headSha;
        }

        // With neither a pull request nor an explicit commit, fall back to a
        // branch scope (the default branch has no PR head to filter on). GitHub
        // returns runs across every commit on the branch, so we narrow to the
        // newest commit below to mirror the single-commit view a PR head gives.
        const branch =
          headSha === null && input.pullRequestNumber === undefined
            ? input.branch?.trim() || null
            : null;

        const fetched = yield* github.listWorkflowRuns({
          cwd: input.cwd,
          ...(headSha ? { headSha } : {}),
          ...(branch ? { branch } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
        });

        let runs = fetched;
        let resolvedHeadSha = headSha;
        if (branch !== null && fetched.length > 0) {
          const oid = newestWorkflowRunCommitOid(fetched);
          if (oid !== null) {
            resolvedHeadSha = oid;
            runs = fetched.filter((run) => run.commit.oid === oid);
          }
        }

        repositoryNameWithOwner =
          repositoryNameWithOwner ??
          runs.find((run) => run.repositoryNameWithOwner !== null)?.repositoryNameWithOwner ??
          null;

        return {
          provider: "github",
          repository: optionFromString(repositoryNameWithOwner),
          pullRequestNumber:
            input.pullRequestNumber !== undefined
              ? Option.some(input.pullRequestNumber)
              : Option.none(),
          headSha: optionFromString(resolvedHeadSha),
          runs: runs.map(toWorkflowRun),
        } satisfies SourceControlWorkflowRunListResult;
      }).pipe(Effect.mapError((cause) => providerError("listWorkflowRuns", cause))),
    getWorkflowRunJobs: (input) =>
      github.listWorkflowRunJobs({ cwd: input.cwd, runId: input.runId }).pipe(
        Effect.map(
          (jobs) =>
            ({
              provider: "github",
              runId: input.runId,
              jobs: jobs.map(toWorkflowJob),
            }) satisfies SourceControlWorkflowRunJobsResult,
        ),
        Effect.mapError((cause) => providerError("getWorkflowRunJobs", cause)),
      ),
    getWorkflowJobLog: (input) =>
      github.getWorkflowJobLog(input).pipe(
        Effect.map((log) => {
          const truncated = truncateWorkflowLog(log);
          return {
            provider: "github",
            runId: input.runId,
            jobId: input.jobId,
            ...truncated,
          } satisfies SourceControlWorkflowJobLogResult;
        }),
        Effect.mapError((cause) => providerError("getWorkflowJobLog", cause)),
      ),
    rerunWorkflow: (input) =>
      Effect.gen(function* () {
        if (input.target === "job") {
          yield* github.rerunWorkflowJob({ cwd: input.cwd, jobId: input.jobId });
          return {
            provider: "github",
            runId: input.runId,
            target: "job",
            jobId: input.jobId,
          } satisfies SourceControlWorkflowRerunResult;
        }

        yield* github.rerunFailedWorkflowJobs({ cwd: input.cwd, runId: input.runId });
        return {
          provider: "github",
          runId: input.runId,
          target: "failed-jobs",
        } satisfies SourceControlWorkflowRerunResult;
      }).pipe(Effect.mapError((cause) => providerError("rerunWorkflow", cause))),
  });
  return withSharedForgeReads(provider, github.credentialFingerprint);
});

export const layer = Layer.effect(SourceControlProvider.SourceControlProvider, make());
