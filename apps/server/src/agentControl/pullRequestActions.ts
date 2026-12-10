/**
 * The pull requests of an agent's own chat, read and acted on through the node's source-control
 * providers (GitHub, GitLab, Forgejo, Bitbucket, Azure DevOps, wherever each supports the
 * operation): compact reads for `ryco_read_pull_request` and `ryco_read_ci_logs`, the exact
 * `pullRequestAction` plans the `ryco_propose_*` tools submit, and the run of an approved plan.
 *
 * Shared by the MCP tool module and the executor, both of which load it on first use. It imports
 * no boot module at runtime: the provider lookup and the pull request resolver are handed in.
 *
 * Ported in spirit from T3 Code's `pull_request_*`, `ci_logs` and `ci_rerun` MCP tools (#26751,
 * #26752, #38973, #39901), adapted to Ryco's approval model: every write is a proposal.
 *
 * @module agentControl/pullRequestActions
 */
import {
  AGENT_CONTROL_CI_LOG_JOBS_MAX,
  AGENT_CONTROL_CI_LOG_LINES_DEFAULT,
  AGENT_CONTROL_PULL_REQUEST_RERUN_RUNS_MAX,
  AGENT_CONTROL_PULL_REQUEST_STACK_LAYERS_MAX,
  type AgentControlPullRequestAction,
  type AgentControlPullRequestActionPlan,
  type AgentControlPullRequestMergeMethod,
  type AgentControlPullRequestTarget,
  type AgentControlReadCiLogsInput,
  type AgentControlReadPullRequestInput,
  type AgentControlReadPullRequestSection,
  type ChangeRequestActivity,
  type ChangeRequestReviewThread,
  type SourceControlChangeRequestDetail,
  type SourceControlProviderError,
  type SourceControlWorkflowJob,
  type SourceControlWorkflowRun,
  type ThreadId,
} from "@ryco/contracts";
import {
  checkStateGroup,
  classifyCheckState,
  epochMillis,
  summarizeChangeRequestChecks,
} from "@ryco/shared/changeRequestChecks";
import type { ChangeRequestHostRequest } from "@ryco/shared/changeRequestHostCapabilities";
import { Effect, Option } from "effect";

import type { SourceControlProviderShape } from "../sourceControl/SourceControlProvider.ts";
import { ToolFailure } from "./Mcp/toolFailure.ts";

/** A pull request of the caller's chat, and the checkout its repository is read through. */
export interface ResolvedPullRequest {
  readonly cwd: string;
  readonly number: number;
  readonly url: string | null;
}

export interface PullRequestActionDeps {
  /**
   * The chat's pull request: the named one (in any workspace of its project) or its workspace's.
   * Read-only: it links nothing.
   */
  readonly resolve: (input: {
    readonly threadId: ThreadId;
    readonly number?: number | undefined;
    readonly url?: string | undefined;
  }) => Effect.Effect<ResolvedPullRequest, { readonly detail: string }>;
  /** The checkout's provider, failing when its host cannot serve `request` (null: any). */
  readonly provider: (
    cwd: string,
    request: ChangeRequestHostRequest | null,
  ) => Effect.Effect<SourceControlProviderShape, SourceControlProviderError>;
}

const BODY_MAX_CHARS = 20_000;
const COMMENT_MAX_CHARS = 2_000;
const COMMENTS_MAX = 30;
const THREADS_MAX = 50;
const WORKFLOW_RUNS_READ = 50;

export const forge = <A>(effect: Effect.Effect<A, SourceControlProviderError>) =>
  effect.pipe(Effect.mapError((error) => new ToolFailure(error.detail.slice(0, 2_000))));

const clip = (text: string, max: number) =>
  text.length <= max ? { text, truncated: false } : { text: text.slice(0, max), truncated: true };

const iso = (value: Parameters<typeof epochMillis>[0]) => {
  const millis = epochMillis(value);
  return millis === null ? null : new Date(millis).toISOString();
};

/** Failed, cancelled and action-required checks: what a fix or a re-run is for. */
const failing = (status: string | null, conclusion: string | null) =>
  checkStateGroup(classifyCheckState({ status, conclusion })) === "attention";

export const resolvePullRequest = (
  deps: PullRequestActionDeps,
  threadId: ThreadId,
  input: { readonly number?: number | undefined; readonly url?: string | undefined },
) =>
  deps
    .resolve({ threadId, number: input.number, url: input.url })
    .pipe(Effect.mapError((error) => new ToolFailure(error.detail)));

export const readDetail = (deps: PullRequestActionDeps, target: ResolvedPullRequest) =>
  deps.provider(target.cwd, null).pipe(
    Effect.flatMap((provider) =>
      provider.getChangeRequestDetail({
        cwd: target.cwd,
        reference: String(target.number),
        fullContent: true,
      }),
    ),
    forge,
  );

/** Review threads and timeline, where the host reports them (null: it does not). */
const readActivity = (deps: PullRequestActionDeps, target: ResolvedPullRequest) =>
  deps.provider(target.cwd, { operation: "getChangeRequestActivity" }).pipe(
    Effect.flatMap((provider) =>
      provider.getChangeRequestActivity === undefined
        ? Effect.succeed<ChangeRequestActivity | null>(null)
        : provider.getChangeRequestActivity({ cwd: target.cwd, reference: String(target.number) }),
    ),
    forge,
  );

/** The open layers of the pull request's native stack below it, bottom first. */
export const openLayersBelow = (detail: SourceControlChangeRequestDetail): Array<number> => {
  const stack = detail.stack;
  if (stack === undefined) return [];
  return stack.entries
    .filter((entry) => entry.position < stack.position && entry.state === "open")
    .map((entry) => entry.number);
};

const stackView = (detail: SourceControlChangeRequestDetail) =>
  detail.stack === undefined
    ? null
    : {
        position: detail.stack.position,
        size: detail.stack.size,
        layers: detail.stack.entries.map((entry) => ({
          position: entry.position,
          number: entry.number,
          state: entry.state,
          isDraft: entry.isDraft,
          baseRefName: entry.baseRefName,
        })),
      };

const threadView = (thread: ChangeRequestReviewThread) => ({
  id: thread.id,
  path: thread.path,
  line: thread.line,
  isResolved: thread.isResolved,
  isOutdated: thread.isOutdated,
  canReply: thread.viewerCanReply,
  canResolve: thread.isResolved ? thread.viewerCanUnresolve : thread.viewerCanResolve,
  comments: thread.comments.map((comment) => {
    const body = clip(comment.body, COMMENT_MAX_CHARS);
    return {
      author: comment.author.login,
      body: body.text,
      ...(body.truncated ? { truncated: true } : {}),
      createdAt: iso(comment.createdAt),
    };
  }),
  moreComments: thread.totalComments > thread.comments.length,
});

/**
 * `ryco_read_pull_request`: core state by default (small enough to read on every step), and
 * on request the body, every check, review threads (unresolved unless `includeResolved`) and the
 * conversation's comments and reviews. Thread ids feed `ryco_propose_pull_request_respond`.
 */
export const readPullRequest = (
  deps: PullRequestActionDeps,
  threadId: ThreadId,
  input: AgentControlReadPullRequestInput,
) =>
  Effect.gen(function* () {
    const target = yield* resolvePullRequest(deps, threadId, input);
    const include = new Set<AgentControlReadPullRequestSection>(input.include ?? []);
    const wantsActivity = include.has("threads") || include.has("comments");
    const [detail, activity] = yield* Effect.all(
      [
        readDetail(deps, target),
        // The unresolved count is part of the core state, so the activity is read either way
        // where the host has it; a host without it reads as null rather than failing the read.
        wantsActivity
          ? readActivity(deps, target)
          : readActivity(deps, target).pipe(Effect.orElseSucceed(() => null)),
      ],
      { concurrency: 2 },
    );
    const checks = summarizeChangeRequestChecks(detail.checkRollup);
    const threads = activity?.reviewThreads ?? null;
    const shownThreads =
      threads === null
        ? null
        : threads.filter((thread) => input.includeResolved === true || !thread.isResolved);
    const body = clip(detail.body, BODY_MAX_CHARS);
    const comments =
      activity === null
        ? detail.comments.map((comment) => ({
            kind: comment.reviewState === undefined ? "comment" : "review",
            author: comment.author,
            body: clip(comment.body, COMMENT_MAX_CHARS).text,
            createdAt: iso(comment.createdAt),
            ...(comment.reviewState === undefined ? {} : { reviewState: comment.reviewState }),
          }))
        : activity.timeline.flatMap((item) =>
            item.kind === "comment" || (item.kind === "review" && item.body.trim().length > 0)
              ? [
                  {
                    kind: item.kind,
                    id: item.id,
                    author: item.actor?.login ?? null,
                    body: clip(item.body, COMMENT_MAX_CHARS).text,
                    createdAt: iso(item.createdAt),
                    ...(item.kind === "review" ? { reviewState: item.state } : {}),
                  },
                ]
              : [],
          );
    return {
      provider: detail.provider,
      number: detail.number,
      title: detail.title,
      url: detail.url,
      state: detail.state,
      isDraft: detail.isDraft ?? false,
      author: detail.author ?? null,
      baseBranch: detail.baseRefName,
      headBranch: detail.headRefName,
      headSha: detail.headSha ?? null,
      mergeability: detail.mergeability ?? null,
      mergeStateStatus: detail.mergeStateStatus ?? null,
      reviewDecision: detail.reviewDecision ?? null,
      reviewers: (detail.reviewerStates ?? []).map((reviewer) => ({
        login: reviewer.login,
        state: reviewer.state,
      })),
      autoMerge: detail.autoMerge ?? null,
      mergeMethods:
        detail.mergeCapabilities === undefined
          ? null
          : (["merge", "squash", "rebase"] as const).filter(
              (method) => detail.mergeCapabilities?.[method] === true,
            ),
      stack: stackView(detail),
      checks: {
        overall: checks.overall,
        description: checks.description,
        failed: checks.failing.map((check) => check.label),
        failedRequired: checks.failingRequired.map((check) => check.label),
        pending: checks.groups.running.length,
        passed: checks.groups.completed.length,
      },
      unresolvedThreads:
        threads === null ? null : threads.filter((thread) => !thread.isResolved).length,
      ...(include.has("body")
        ? { body: body.text, ...(body.truncated ? { bodyTruncated: true } : {}) }
        : {}),
      ...(include.has("checks")
        ? {
            checkRuns: checks.checks.map((check) => ({
              name: check.label,
              state: check.state,
              required: check.required,
              url: check.url,
            })),
          }
        : {}),
      ...(include.has("threads")
        ? {
            threads:
              shownThreads === null ? null : shownThreads.slice(0, THREADS_MAX).map(threadView),
            ...(shownThreads !== null && shownThreads.length > THREADS_MAX
              ? { moreThreads: shownThreads.length - THREADS_MAX }
              : {}),
          }
        : {}),
      ...(include.has("comments")
        ? {
            comments: comments.slice(-COMMENTS_MAX),
            ...(comments.length > COMMENTS_MAX
              ? { olderComments: comments.length - COMMENTS_MAX }
              : {}),
          }
        : {}),
    };
  });

/** The runs of the pull request's head commit (every run when the host names no head). */
const headRuns = (
  deps: PullRequestActionDeps,
  target: ResolvedPullRequest,
  provider: SourceControlProviderShape,
) =>
  Effect.gen(function* () {
    if (provider.listWorkflowRuns === undefined) {
      return yield* Effect.fail(
        new ToolFailure("This repository's host does not report CI runs to Ryco."),
      );
    }
    const listed = yield* forge(
      provider.listWorkflowRuns({
        cwd: target.cwd,
        pullRequestNumber: target.number,
        limit: WORKFLOW_RUNS_READ,
      }),
    );
    const headSha = Option.getOrNull(listed.headSha);
    const runs =
      headSha === null
        ? listed.runs
        : listed.runs.filter((run) => run.commit.oid === headSha || run.sourceHeadOid === headSha);
    return { headSha, runs };
  });

const matchesCheck = (
  check: string | undefined,
  run: SourceControlWorkflowRun,
  jobName: string,
) => {
  if (check === undefined) return true;
  const wanted = check.trim().toLowerCase();
  const job = jobName.toLowerCase();
  const workflow = run.workflowName.toLowerCase();
  return job === wanted || workflow === wanted || `${workflow} / ${job}` === wanted;
};

const jobFailed = (job: SourceControlWorkflowJob) =>
  failing(job.status, Option.getOrNull(job.conclusion));
const runFailed = (run: SourceControlWorkflowRun) =>
  failing(run.status, Option.getOrNull(run.conclusion));

/** The failing jobs of the head's runs (or the jobs named `check`, failing or not). */
const failingJobs = (
  deps: PullRequestActionDeps,
  target: ResolvedPullRequest,
  check: string | undefined,
) =>
  Effect.gen(function* () {
    const provider = yield* forge(deps.provider(target.cwd, { operation: "getWorkflowRunJobs" }));
    const { headSha, runs } = yield* headRuns(deps, target, provider);
    if (provider.getWorkflowRunJobs === undefined) {
      return yield* Effect.fail(
        new ToolFailure("This repository's host does not report CI jobs to Ryco."),
      );
    }
    const getJobs = provider.getWorkflowRunJobs;
    // A named check may be one that passed; without one, only runs that failed are read.
    const candidates = check === undefined ? runs.filter(runFailed) : runs;
    const withJobs = yield* Effect.forEach(
      candidates,
      (run) =>
        forge(getJobs({ cwd: target.cwd, runId: run.runId })).pipe(
          Effect.map((result) => ({
            run,
            jobs: result.jobs.filter(
              (job) =>
                matchesCheck(check, run, job.name) && (check !== undefined || jobFailed(job)),
            ),
          })),
        ),
      { concurrency: 4 },
    );
    return {
      provider,
      headSha,
      allRuns: runs,
      matched: withJobs.filter((entry) => entry.jobs.length > 0),
    };
  });

const tailLines = (log: string, maxLines: number) => {
  const lines = log.replace(/\r\n?/gu, "\n").trimEnd().split("\n");
  return lines.length <= maxLines
    ? { text: lines.join("\n"), omittedLines: 0 }
    : { text: lines.slice(-maxLines).join("\n"), omittedLines: lines.length - maxLines };
};

/**
 * `ryco_read_ci_logs`: the end of each failing job's log on the pull request's head (or of the
 * jobs a named check matches), with the steps that failed. Checks the host runs outside its own
 * CI (external status contexts) are listed by name and link only.
 */
export const readCiLogs = (
  deps: PullRequestActionDeps,
  threadId: ThreadId,
  input: AgentControlReadCiLogsInput,
) =>
  Effect.gen(function* () {
    const target = yield* resolvePullRequest(deps, threadId, input);
    const maxLines = input.maxLines ?? AGENT_CONTROL_CI_LOG_LINES_DEFAULT;
    const { provider, headSha, allRuns, matched } = yield* failingJobs(deps, target, input.check);
    const jobs = matched.flatMap(({ run, jobs }) => jobs.map((job) => ({ run, job })));
    if (jobs.length === 0) {
      const names = [...new Set(allRuns.map((run) => run.workflowName))].slice(0, 30);
      return {
        number: target.number,
        headSha,
        jobs: [],
        note:
          input.check === undefined
            ? allRuns.some((run) => Option.isNone(run.conclusion))
              ? "No CI job has failed on the head commit; some are still running."
              : "No CI job has failed on the head commit."
            : `No CI job on the head commit matches "${input.check}". Workflows: ${names.join(", ") || "none"}.`,
      };
    }
    const getLog = provider.getWorkflowJobLog;
    const read = jobs.slice(0, AGENT_CONTROL_CI_LOG_JOBS_MAX);
    type LogRead = { readonly log: string } | { readonly error: string } | null;
    const readLog = (runId: string, jobId: string): Effect.Effect<LogRead> =>
      getLog === undefined
        ? Effect.succeed(null)
        : forge(getLog({ cwd: target.cwd, runId, jobId })).pipe(
            Effect.map((result): LogRead => ({ log: result.log })),
            // One unreadable log (expired, still uploading) must not hide the others.
            Effect.catch((error) => Effect.succeed<LogRead>({ error: error.reason })),
          );
    const logs = yield* Effect.forEach(
      read,
      ({ run, job }) =>
        readLog(run.runId, job.jobId).pipe(
          Effect.map((result) => {
            const tail =
              result === null || "error" in result ? null : tailLines(result.log, maxLines);
            return {
              workflow: run.workflowName,
              job: job.name,
              runId: run.runId,
              jobId: job.jobId,
              url: Option.getOrNull(job.url) ?? run.url,
              conclusion: Option.getOrNull(job.conclusion),
              failedSteps: job.steps
                .filter((step) => failing(step.status, Option.getOrNull(step.conclusion)))
                .map((step) => step.name),
              ...(tail === null
                ? {
                    log: null,
                    logUnavailable:
                      result !== null && "error" in result
                        ? result.error
                        : "The host gives no job logs.",
                  }
                : {
                    log: tail.text,
                    ...(tail.omittedLines > 0 ? { omittedLines: tail.omittedLines } : {}),
                  }),
            };
          }),
        ),
      { concurrency: 3 },
    );
    return {
      number: target.number,
      headSha,
      jobs: logs,
      ...(jobs.length > read.length
        ? {
            moreFailingJobs: jobs.slice(read.length).map(({ run, job }) => ({
              workflow: run.workflowName,
              job: job.name,
            })),
            note: "Name one with check to read its log.",
          }
        : {}),
    };
  });

// ── Plans ─────────────────────────────────────────────────────────────

export const targetOf = (
  detail: SourceControlChangeRequestDetail,
): AgentControlPullRequestTarget => ({
  number: detail.number,
  url: /^https?:\/\//iu.test(detail.url) ? detail.url.slice(0, 2_048) : null,
  title: detail.title.slice(0, 300).trim() || null,
});

const planOf = (
  threadId: ThreadId,
  detail: SourceControlChangeRequestDetail,
  action: AgentControlPullRequestAction,
): AgentControlPullRequestActionPlan => ({
  kind: "pullRequestAction",
  threadId,
  pullRequest: targetOf(detail),
  action,
});

const openOnly = (detail: SourceControlChangeRequestDetail, what: string) =>
  detail.state === "open"
    ? Effect.void
    : Effect.fail(new ToolFailure(`#${detail.number} is ${detail.state}; ${what}`));

/** A comment on the pull request, or a reply in (and/or resolving) one review thread. */
export const respondPlan = (
  deps: PullRequestActionDeps,
  threadId: ThreadId,
  input: {
    readonly number?: number | undefined;
    readonly url?: string | undefined;
    readonly reviewThreadId?: string | undefined;
    readonly body?: string | undefined;
    readonly resolved?: boolean | undefined;
  },
) =>
  Effect.gen(function* () {
    const target = yield* resolvePullRequest(deps, threadId, input);
    if (input.reviewThreadId === undefined) {
      if (input.body === undefined) {
        return yield* Effect.fail(
          new ToolFailure("Pass body to comment, or reviewThreadId to reply in a review thread."),
        );
      }
      if (input.resolved !== undefined) {
        return yield* Effect.fail(new ToolFailure("resolved needs a reviewThreadId."));
      }
      yield* forge(deps.provider(target.cwd, { operation: "addChangeRequestComment" }));
      const detail = yield* readDetail(deps, target);
      return planOf(threadId, detail, { kind: "comment", body: input.body });
    }
    if (input.body === undefined && input.resolved === undefined) {
      return yield* Effect.fail(new ToolFailure("Pass body to reply, resolved, or both."));
    }
    if (input.body !== undefined) {
      yield* forge(deps.provider(target.cwd, { operation: "replyToReviewThread" }));
    }
    if (input.resolved !== undefined) {
      yield* forge(deps.provider(target.cwd, { operation: "setReviewThreadResolved" }));
    }
    const [detail, activity] = yield* Effect.all(
      [readDetail(deps, target), readActivity(deps, target)],
      { concurrency: 2 },
    );
    const thread = activity?.reviewThreads.find((entry) => entry.id === input.reviewThreadId);
    if (activity !== null && thread === undefined) {
      return yield* Effect.fail(
        new ToolFailure(
          `#${detail.number} has no review thread ${input.reviewThreadId}. Read the ids with ryco_read_pull_request include ["threads"].`,
        ),
      );
    }
    return planOf(threadId, detail, {
      kind: "reply",
      reviewThreadId: input.reviewThreadId,
      path: thread?.path.slice(0, 300) ?? null,
      ...(input.body === undefined ? {} : { body: input.body }),
      ...(input.resolved === undefined ? {} : { resolved: input.resolved }),
    });
  });

export const updatePlan = (
  deps: PullRequestActionDeps,
  threadId: ThreadId,
  input: {
    readonly number?: number | undefined;
    readonly url?: string | undefined;
    readonly title?: string | undefined;
    readonly body?: string | undefined;
    readonly draft?: boolean | undefined;
    readonly state?: "open" | "closed" | undefined;
  },
) =>
  Effect.gen(function* () {
    if (
      input.title === undefined &&
      input.body === undefined &&
      input.draft === undefined &&
      input.state === undefined
    ) {
      return yield* Effect.fail(new ToolFailure("Pass at least one of title, body, draft, state."));
    }
    const target = yield* resolvePullRequest(deps, threadId, input);
    const kinds = [
      ...(input.title !== undefined || input.body !== undefined ? (["edit"] as const) : []),
      ...(input.draft !== undefined ? (["set-draft"] as const) : []),
      ...(input.state === "closed" ? (["close"] as const) : []),
      ...(input.state === "open" ? (["reopen"] as const) : []),
    ];
    for (const action of kinds) {
      yield* forge(deps.provider(target.cwd, { operation: "updateChangeRequest", action }));
    }
    const detail = yield* readDetail(deps, target);
    if (detail.state === "merged") {
      return yield* Effect.fail(new ToolFailure(`#${detail.number} is merged already.`));
    }
    return planOf(threadId, detail, {
      kind: "update",
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.body === undefined ? {} : { body: input.body }),
      ...(input.draft === undefined ? {} : { draft: input.draft }),
      ...(input.state === undefined ? {} : { state: input.state }),
    });
  });

/** Re-run the failed jobs of the head's failing runs (or of the runs a named check is in). */
export const ciRerunPlan = (
  deps: PullRequestActionDeps,
  threadId: ThreadId,
  input: {
    readonly number?: number | undefined;
    readonly url?: string | undefined;
    readonly check?: string | undefined;
  },
) =>
  Effect.gen(function* () {
    const target = yield* resolvePullRequest(deps, threadId, input);
    yield* forge(deps.provider(target.cwd, { operation: "rerunWorkflow" }));
    const { matched } = yield* failingJobs(deps, target, input.check);
    // A named check that passed has nothing to re-run: only failed jobs are re-run.
    const runs = matched
      .map(({ run, jobs }) => ({ run, jobs: jobs.filter(jobFailed) }))
      .filter((entry) => entry.jobs.length > 0);
    if (runs.length === 0) {
      return yield* Effect.fail(
        new ToolFailure(
          input.check === undefined
            ? "No CI job has failed on the head commit, so there is nothing to re-run."
            : `No failed CI job on the head commit matches "${input.check}".`,
        ),
      );
    }
    const detail = yield* readDetail(deps, target);
    return planOf(threadId, detail, {
      kind: "rerunChecks",
      runs: runs.slice(0, AGENT_CONTROL_PULL_REQUEST_RERUN_RUNS_MAX).map(({ run, jobs }) => ({
        runId: run.runId,
        workflowName: run.workflowName.slice(0, 300),
        failedJobs: jobs.slice(0, 50).map((job) => job.name.slice(0, 300)),
      })),
    });
  });

export const defaultMergeMethod = (
  detail: SourceControlChangeRequestDetail,
): AgentControlPullRequestMergeMethod => {
  const allowed = detail.mergeCapabilities;
  if (allowed === undefined) return "merge";
  return allowed.squash ? "squash" : allowed.merge ? "merge" : "rebase";
};

/**
 * Merge at exactly `expectedHeadSha`. On a host that merges a native stack in one request
 * (GitHub), merging a layer also lands every open layer below it, so that needs `stack: true`
 * and the plan lists those layers for the card.
 */
export const mergePlan = (
  deps: PullRequestActionDeps,
  threadId: ThreadId,
  input: {
    readonly number?: number | undefined;
    readonly url?: string | undefined;
    readonly expectedHeadSha: string;
    readonly method?: AgentControlPullRequestMergeMethod | undefined;
    readonly deleteBranch?: boolean | undefined;
    readonly stack?: boolean | undefined;
  },
) =>
  Effect.gen(function* () {
    const target = yield* resolvePullRequest(deps, threadId, input);
    const detail = yield* readDetail(deps, target);
    yield* openOnly(detail, "there is nothing to merge.");
    const method = input.method ?? defaultMergeMethod(detail);
    const deleteBranch = input.deleteBranch ?? false;
    yield* forge(
      deps.provider(target.cwd, {
        operation: "mergeChangeRequest",
        mergeMethod: method,
        deleteBranch,
        expectedHeadSha: input.expectedHeadSha,
      }),
    );
    if (detail.mergeCapabilities !== undefined && !detail.mergeCapabilities[method]) {
      return yield* Effect.fail(
        new ToolFailure(`The ${method} merge method is disabled for this repository.`),
      );
    }
    if (detail.headSha !== undefined && detail.headSha !== input.expectedHeadSha) {
      return yield* Effect.fail(
        new ToolFailure(
          `#${detail.number}'s head is ${detail.headSha}, not ${input.expectedHeadSha}. Review the new commits, then propose the merge with the new head.`,
        ),
      );
    }
    const below = openLayersBelow(detail);
    if (input.stack === true && below.length === 0) {
      return yield* Effect.fail(
        new ToolFailure(
          detail.stack === undefined
            ? `#${detail.number} is not in a native stack. Merge it without stack.`
            : `#${detail.number} has no open layer below it. Merge it without stack.`,
        ),
      );
    }
    if (input.stack !== true && below.length > 0) {
      return yield* Effect.fail(
        new ToolFailure(
          `Merging #${detail.number} also lands the open stack layers below it (${below.map((number) => `#${number}`).join(", ")}). Pass stack: true to land them in this one merge, or merge the bottom layer alone.`,
        ),
      );
    }
    if (below.length > AGENT_CONTROL_PULL_REQUEST_STACK_LAYERS_MAX) {
      return yield* Effect.fail(new ToolFailure("The stack below is too large to merge at once."));
    }
    return planOf(threadId, detail, {
      kind: "merge",
      method,
      expectedHeadSha: input.expectedHeadSha,
      deleteBranch,
      stackLayersBelow: below,
    });
  });

// ── Execution ─────────────────────────────────────────────────────────

export interface PullRequestActionRunContext {
  /** Steps of this operation already done (a replay after a restart skips them). */
  readonly done: (step: string) => boolean;
  readonly markDone: (step: string) => Effect.Effect<void, ToolFailure>;
  /** Marks this operation's comments so a replay finds the one it posted. */
  readonly clientMutationId: string;
  /**
   * How long a chain merge waits for the host to settle a pull request (work out whether it
   * can merge after a retarget, land a queued merge): `attempts` reads, `intervalMs` apart.
   */
  readonly settle?: { readonly intervalMs: number; readonly attempts: number } | undefined;
}

const pullRequestLabel = (plan: AgentControlPullRequestActionPlan) => `#${plan.pullRequest.number}`;

/**
 * Runs an approved plan against the host, step by step: each step is checkpointed, comments carry
 * a mutation marker, and a merge re-reads the pull request first, so a replay after a restart
 * neither posts twice nor merges a moved head. Answers with the note the agent reads.
 */
export const runPullRequestAction = (
  deps: PullRequestActionDeps,
  plan: AgentControlPullRequestActionPlan,
  context: PullRequestActionRunContext,
) =>
  Effect.gen(function* () {
    const target = yield* resolvePullRequest(deps, plan.threadId, {
      number: plan.pullRequest.number,
      ...(plan.pullRequest.url === null ? {} : { url: plan.pullRequest.url }),
    });
    if (target.number !== plan.pullRequest.number) {
      return yield* Effect.fail(new ToolFailure("The pull request changed after the request."));
    }
    const reference = String(target.number);
    const label = pullRequestLabel(plan);
    const step = (name: string, effect: Effect.Effect<unknown, ToolFailure>) =>
      context.done(name) ? Effect.void : effect.pipe(Effect.andThen(() => context.markDone(name)));
    const action = plan.action;
    switch (action.kind) {
      case "comment": {
        const provider = yield* forge(
          deps.provider(target.cwd, { operation: "addChangeRequestComment" }),
        );
        yield* step(
          "comment",
          forge(
            provider.addChangeRequestComment({
              cwd: target.cwd,
              reference,
              body: action.body,
              clientMutationId: context.clientMutationId,
            }),
          ),
        );
        return `Commented on ${label}.`;
      }
      case "reply": {
        if (action.body !== undefined) {
          const body = action.body;
          const provider = yield* forge(
            deps.provider(target.cwd, { operation: "replyToReviewThread" }),
          );
          const reply = provider.replyToReviewThread;
          if (reply === undefined) {
            return yield* Effect.fail(new ToolFailure("This host cannot reply to review threads."));
          }
          yield* step(
            "reply",
            forge(
              reply({
                cwd: target.cwd,
                reference,
                threadId: action.reviewThreadId,
                body,
                clientMutationId: context.clientMutationId,
              }),
            ),
          );
        }
        if (action.resolved !== undefined) {
          const resolved = action.resolved;
          const provider = yield* forge(
            deps.provider(target.cwd, { operation: "setReviewThreadResolved" }),
          );
          const resolve = provider.setReviewThreadResolved;
          if (resolve === undefined) {
            return yield* Effect.fail(new ToolFailure("This host cannot resolve review threads."));
          }
          yield* step(
            "resolve",
            forge(
              resolve({ cwd: target.cwd, reference, threadId: action.reviewThreadId, resolved }),
            ),
          );
        }
        return [
          action.body === undefined ? null : `Replied in the review thread on ${label}.`,
          action.resolved === undefined
            ? null
            : action.resolved
              ? "Resolved the thread."
              : "Reopened the thread.",
        ]
          .filter((part) => part !== null)
          .join(" ");
      }
      case "update": {
        const actions = [
          ...(action.title !== undefined || action.body !== undefined
            ? [
                {
                  name: "edit",
                  value: {
                    kind: "edit" as const,
                    ...(action.title === undefined ? {} : { title: action.title }),
                    ...(action.body === undefined ? {} : { body: action.body }),
                  },
                },
              ]
            : []),
          ...(action.draft === undefined
            ? []
            : [{ name: "set-draft", value: { kind: "set-draft" as const, draft: action.draft } }]),
          ...(action.state === "closed"
            ? [{ name: "close", value: { kind: "close" as const } }]
            : action.state === "open"
              ? [{ name: "reopen", value: { kind: "reopen" as const } }]
              : []),
        ];
        for (const entry of actions) {
          const provider = yield* forge(
            deps.provider(target.cwd, {
              operation: "updateChangeRequest",
              action: entry.value.kind,
            }),
          );
          const update = provider.updateChangeRequest;
          if (update === undefined) {
            return yield* Effect.fail(new ToolFailure("This host cannot update pull requests."));
          }
          yield* step(
            `update:${entry.name}`,
            forge(update({ cwd: target.cwd, reference, action: entry.value })),
          );
        }
        return `Updated ${label}.`;
      }
      case "rerunChecks": {
        const provider = yield* forge(deps.provider(target.cwd, { operation: "rerunWorkflow" }));
        const rerun = provider.rerunWorkflow;
        if (rerun === undefined) {
          return yield* Effect.fail(new ToolFailure("This host cannot re-run CI from Ryco."));
        }
        for (const run of action.runs) {
          yield* step(
            `rerun:${run.runId}`,
            forge(rerun({ cwd: target.cwd, runId: run.runId, target: "failed-jobs" })),
          );
        }
        return `Re-running the failed jobs of ${action.runs.length} CI run${action.runs.length === 1 ? "" : "s"} on ${label}. ryco_watch_pull_request wakes this chat when they finish.`;
      }
      case "merge": {
        if (context.done("merge")) return `Merged ${label}.`;
        const detail = yield* readDetail(deps, target);
        // A merge that landed before a restart recorded it is done, not stale.
        if (detail.state === "merged") return `${label} is merged.`;
        yield* openOnly(detail, "it was not merged.");
        if (detail.headSha !== undefined && detail.headSha !== action.expectedHeadSha) {
          return yield* Effect.fail(
            new ToolFailure(
              `${label}'s head moved to ${detail.headSha} after the request; it was not merged.`,
            ),
          );
        }
        const below = openLayersBelow(detail);
        if (
          below.length !== action.stackLayersBelow.length ||
          below.some((number, index) => action.stackLayersBelow[index] !== number)
        ) {
          return yield* Effect.fail(
            new ToolFailure(
              `The open stack layers below ${label} changed after the request (now: ${below.map((number) => `#${number}`).join(", ") || "none"}); it was not merged.`,
            ),
          );
        }
        const provider = yield* forge(
          deps.provider(target.cwd, {
            operation: "mergeChangeRequest",
            mergeMethod: action.method,
            deleteBranch: action.deleteBranch,
            expectedHeadSha: action.expectedHeadSha,
          }),
        );
        const merge = provider.mergeChangeRequest;
        if (merge === undefined) {
          return yield* Effect.fail(new ToolFailure("This host cannot merge from Ryco."));
        }
        const result = yield* forge(
          merge({
            cwd: target.cwd,
            reference,
            mergeMethod: action.method,
            deleteBranch: action.deleteBranch,
            expectedHeadSha: action.expectedHeadSha,
          }),
        );
        yield* context.markDone("merge");
        const layers =
          action.stackLayersBelow.length === 0
            ? ""
            : ` with the stack layers below it (${action.stackLayersBelow.map((number) => `#${number}`).join(", ")})`;
        return result.outcome === "enqueued"
          ? `Queued ${label}${layers} to merge; the merge queue lands it once its checks pass.`
          : `Merged ${label}${layers}.`;
      }
      case "mergeChain": {
        // Its own module, which imports this one: loaded here rather than imported.
        const { runMergeChain } = yield* Effect.promise(() => import("./pullRequestChainMerge.ts"));
        return yield* runMergeChain(deps, plan, action, context);
      }
    }
  });
