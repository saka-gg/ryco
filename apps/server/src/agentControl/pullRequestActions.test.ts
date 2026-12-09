import { assert, describe, it } from "@effect/vitest";
import {
  SourceControlProviderError,
  ThreadId,
  type AgentControlPullRequestActionPlan,
  type ChangeRequestActivity,
  type SourceControlChangeRequestDetail,
  type SourceControlChangeRequestStackEntry,
  type SourceControlCheckRollupItem,
  type SourceControlWorkflowJob,
  type SourceControlWorkflowRun,
} from "@ryco/contracts";
import { DateTime, Effect, Option } from "effect";

import type { SourceControlProviderShape } from "../sourceControl/SourceControlProvider.ts";
import {
  ciRerunPlan,
  mergePlan,
  readCiLogs,
  readPullRequest,
  respondPlan,
  runPullRequestAction,
  type PullRequestActionDeps,
} from "./pullRequestActions.ts";

const threadId = ThreadId.make("thread-caller");
const HEAD = "a".repeat(40);
const at = DateTime.makeUnsafe("2026-12-01T10:00:00.000Z");

const check = (
  name: string,
  conclusion: string | null,
  status = conclusion === null ? "in_progress" : "completed",
): SourceControlCheckRollupItem => ({
  kind: "check-run",
  name,
  workflowName: "CI",
  status: Option.some(status),
  conclusion: conclusion === null ? Option.none() : Option.some(conclusion),
  url: Option.some(`https://github.com/acme/app/actions/runs/1/job/${name}`),
  startedAt: Option.some(at),
  completedAt: Option.none(),
});

const layer = (
  position: number,
  number: number,
  state: "open" | "merged" = "open",
): SourceControlChangeRequestStackEntry => ({
  position,
  number,
  title: `Layer ${position}`,
  url: `https://github.com/acme/app/pull/${number}`,
  headRefName: `layer-${position}`,
  baseRefName: position === 1 ? "main" : `layer-${position - 1}`,
  state,
  isDraft: false,
  mergeability: "mergeable",
});

const detailOf = (
  overrides: Partial<SourceControlChangeRequestDetail> = {},
): SourceControlChangeRequestDetail => ({
  provider: "github",
  number: 12,
  title: "Ship it",
  url: "https://github.com/acme/app/pull/12",
  baseRefName: "main",
  headRefName: "feature",
  state: "open",
  updatedAt: Option.some(at),
  isDraft: false,
  author: "octocat",
  headSha: HEAD,
  mergeability: "mergeable",
  mergeStateStatus: "clean",
  reviewDecision: "approved",
  body: "Body text",
  comments: [],
  truncated: false,
  checkRollup: [check("lint", "success"), check("test", "failure"), check("build", null)],
  mergeCapabilities: { merge: true, squash: true, rebase: false },
  ...overrides,
});

const activity: ChangeRequestActivity = {
  provider: "github",
  number: 12,
  headSha: HEAD,
  viewer: null,
  timeline: [
    {
      kind: "comment",
      id: "IC_1",
      createdAt: at,
      actor: { login: "reviewer" },
      body: "Please fix the test",
    },
  ],
  timelineTruncated: false,
  reviewThreads: [
    {
      id: "PRRT_open",
      path: "src/app.ts",
      subjectType: "line",
      side: "right",
      line: 4,
      isResolved: false,
      isOutdated: false,
      viewerCanReply: true,
      viewerCanResolve: true,
      viewerCanUnresolve: false,
      comments: [
        {
          id: "PRRC_1",
          author: { login: "reviewer" },
          body: "Rename this",
          createdAt: at,
        },
      ],
      totalComments: 1,
    },
    {
      id: "PRRT_done",
      path: "src/old.ts",
      subjectType: "line",
      side: "right",
      line: 2,
      isResolved: true,
      isOutdated: false,
      viewerCanReply: true,
      viewerCanResolve: false,
      viewerCanUnresolve: true,
      comments: [],
      totalComments: 0,
    },
  ],
  reviewThreadsTruncated: false,
  pendingReview: null,
};

const run = (
  runId: string,
  conclusion: string | null,
  sha = HEAD,
  workflowName = "CI",
): SourceControlWorkflowRun => ({
  provider: "github",
  runId,
  workflowName,
  branch: Option.some("feature"),
  commit: { oid: sha, shortOid: sha.slice(0, 7) },
  actor: Option.none(),
  status: conclusion === null ? "in_progress" : "completed",
  conclusion: conclusion === null ? Option.none() : Option.some(conclusion),
  startedAt: Option.none(),
  updatedAt: Option.none(),
  durationMs: Option.none(),
  url: `https://github.com/acme/app/actions/runs/${runId}`,
});

const job = (jobId: string, name: string, conclusion: string): SourceControlWorkflowJob => ({
  jobId,
  name,
  status: "completed",
  conclusion: Option.some(conclusion),
  startedAt: Option.none(),
  completedAt: Option.none(),
  durationMs: Option.none(),
  url: Option.some(`https://github.com/acme/app/actions/runs/1/job/${jobId}`),
  steps: [
    {
      number: 1,
      name: "Run tests",
      status: "completed",
      conclusion: Option.some(conclusion),
      startedAt: Option.none(),
      completedAt: Option.none(),
      durationMs: Option.none(),
    },
  ],
});

interface Harness {
  readonly deps: PullRequestActionDeps;
  readonly calls: Array<{ readonly method: string; readonly input: unknown }>;
}

const harness = (
  input: {
    readonly detail?: () => SourceControlChangeRequestDetail;
    readonly activity?: ChangeRequestActivity | null;
    readonly runs?: ReadonlyArray<SourceControlWorkflowRun>;
    readonly jobs?: Record<string, ReadonlyArray<SourceControlWorkflowJob>>;
  } = {},
): Harness => {
  const calls: Array<{ readonly method: string; readonly input: unknown }> = [];
  const record =
    <I, A>(method: string, answer: (input: I) => A) =>
    (value: I) =>
      Effect.sync(() => {
        calls.push({ method, input: value });
        return answer(value);
      });
  const provider = {
    kind: "github",
    getChangeRequestDetail: record("getChangeRequestDetail", () =>
      (input.detail ?? (() => detailOf()))(),
    ),
    getChangeRequestActivity:
      input.activity === null
        ? undefined
        : record("getChangeRequestActivity", () => input.activity ?? activity),
    listWorkflowRuns: record("listWorkflowRuns", () => ({
      provider: "github",
      repository: Option.some("acme/app"),
      pullRequestNumber: Option.some(12),
      headSha: Option.some(HEAD),
      runs: input.runs ?? [run("100", "failure"), run("99", "failure", "b".repeat(40))],
    })),
    getWorkflowRunJobs: record("getWorkflowRunJobs", (value: { readonly runId: string }) => ({
      provider: "github",
      runId: value.runId,
      jobs: input.jobs?.[value.runId] ?? [job("1", "test", "failure"), job("2", "lint", "success")],
    })),
    getWorkflowJobLog: record(
      "getWorkflowJobLog",
      (value: { readonly runId: string; readonly jobId: string }) => ({
        provider: "github",
        runId: value.runId,
        jobId: value.jobId,
        log: Array.from({ length: 300 }, (_, index) => `line ${index + 1}`).join("\n"),
        truncated: false,
      }),
    ),
    rerunWorkflow: record("rerunWorkflow", (value: { readonly runId: string }) => ({
      provider: "github",
      runId: value.runId,
      target: "failed-jobs",
    })),
    addChangeRequestComment: record("addChangeRequestComment", () => detailOf()),
    replyToReviewThread: record("replyToReviewThread", () => ({
      thread: activity.reviewThreads[0]!,
    })),
    setReviewThreadResolved: record("setReviewThreadResolved", () => ({
      threadId: "PRRT_open",
      isResolved: true,
    })),
    mergeChangeRequest: record("mergeChangeRequest", () => ({ outcome: "merged" })),
  } as unknown as SourceControlProviderShape;
  return {
    calls,
    deps: {
      resolve: (request) =>
        Effect.succeed({
          cwd: "/repo",
          number: request.number ?? 12,
          url: "https://github.com/acme/app/pull/12",
        }),
      provider: (_cwd, request) =>
        request?.operation === "getChangeRequestFileContents"
          ? Effect.fail(
              new SourceControlProviderError({
                provider: "github",
                operation: request.operation,
                detail: "unsupported",
              }),
            )
          : Effect.succeed(provider),
    },
  };
};

const stacked = () =>
  detailOf({
    number: 13,
    stack: {
      number: 1,
      size: 3,
      position: 3,
      baseRefName: "main",
      entries: [layer(1, 11, "merged"), layer(2, 12), layer(3, 13)],
    },
  });

describe("readPullRequest", () => {
  it.effect("answers with compact core state by default", () =>
    Effect.gen(function* () {
      const { deps } = harness();
      const result = yield* readPullRequest(deps, threadId, {});
      assert.strictEqual(result.headSha, HEAD);
      assert.deepStrictEqual(result.checks.failed, ["test"]);
      assert.strictEqual(result.checks.pending, 1);
      assert.strictEqual(result.checks.passed, 1);
      assert.strictEqual(result.unresolvedThreads, 1);
      assert.deepStrictEqual(result.mergeMethods, ["merge", "squash"]);
      assert.isFalse("body" in result);
      assert.isFalse("threads" in result);
    }),
  );

  it.effect("adds unresolved threads, comments and body on request", () =>
    Effect.gen(function* () {
      const { deps } = harness();
      const result = yield* readPullRequest(deps, threadId, {
        include: ["threads", "comments", "body"],
      });
      assert.deepStrictEqual(
        result.threads?.map((thread) => thread.id),
        ["PRRT_open"],
      );
      assert.strictEqual(result.comments?.[0]?.body, "Please fix the test");
      assert.strictEqual(result.body, "Body text");
      const all = yield* readPullRequest(deps, threadId, {
        include: ["threads"],
        includeResolved: true,
      });
      assert.strictEqual(all.threads?.length, 2);
    }),
  );

  it.effect("reads a host without review activity as null", () =>
    Effect.gen(function* () {
      const { deps } = harness({ activity: null });
      const result = yield* readPullRequest(deps, threadId, {});
      assert.isNull(result.unresolvedThreads);
    }),
  );
});

describe("readCiLogs", () => {
  it.effect("tails the failing jobs of the head commit only", () =>
    Effect.gen(function* () {
      const { deps, calls } = harness();
      const result = yield* readCiLogs(deps, threadId, { maxLines: 5 });
      assert.strictEqual(result.jobs.length, 1);
      const [first] = result.jobs;
      assert.strictEqual(first?.job, "test");
      assert.deepStrictEqual(first?.failedSteps, ["Run tests"]);
      assert.strictEqual(first?.log, "line 296\nline 297\nline 298\nline 299\nline 300");
      // The older run on another commit is never read.
      assert.deepStrictEqual(
        calls.filter((call) => call.method === "getWorkflowRunJobs").map((call) => call.input),
        [{ cwd: "/repo", runId: "100" }],
      );
    }),
  );

  it.effect("says when nothing failed", () =>
    Effect.gen(function* () {
      const { deps } = harness({ runs: [run("100", "success")] });
      const result = yield* readCiLogs(deps, threadId, {});
      assert.deepStrictEqual(result.jobs, []);
      assert.strictEqual(result.note, "No CI job has failed on the head commit.");
    }),
  );
});

describe("plans", () => {
  it.effect("a comment, or a reply in a known review thread", () =>
    Effect.gen(function* () {
      const { deps } = harness();
      const comment = yield* respondPlan(deps, threadId, { body: "Thanks" });
      assert.deepStrictEqual(comment.action, { kind: "comment", body: "Thanks" });
      assert.deepStrictEqual(comment.pullRequest, {
        number: 12,
        url: "https://github.com/acme/app/pull/12",
        title: "Ship it",
      });
      const reply = yield* respondPlan(deps, threadId, {
        reviewThreadId: "PRRT_open",
        body: "Done",
        resolved: true,
      });
      assert.deepStrictEqual(reply.action, {
        kind: "reply",
        reviewThreadId: "PRRT_open",
        path: "src/app.ts",
        body: "Done",
        resolved: true,
      });
      const unknown = yield* Effect.flip(
        respondPlan(deps, threadId, { reviewThreadId: "PRRT_nope", body: "Done" }),
      );
      assert.include(unknown.reason, "has no review thread PRRT_nope");
    }),
  );

  it.effect("re-runs only the failed runs of the head", () =>
    Effect.gen(function* () {
      const { deps } = harness();
      const plan = yield* ciRerunPlan(deps, threadId, {});
      assert.deepStrictEqual(plan.action, {
        kind: "rerunChecks",
        runs: [{ runId: "100", workflowName: "CI", failedJobs: ["test"] }],
      });
      const nothing = yield* Effect.flip(
        ciRerunPlan(harness({ runs: [run("100", "success")] }).deps, threadId, {}),
      );
      assert.include(nothing.reason, "nothing to re-run");
    }),
  );

  it.effect("merges at the head the agent saw, with the default method", () =>
    Effect.gen(function* () {
      const { deps } = harness();
      const plan = yield* mergePlan(deps, threadId, { expectedHeadSha: HEAD });
      assert.deepStrictEqual(plan.action, {
        kind: "merge",
        method: "squash",
        expectedHeadSha: HEAD,
        deleteBranch: false,
        stackLayersBelow: [],
      });
      const moved = yield* Effect.flip(
        mergePlan(deps, threadId, { expectedHeadSha: "b".repeat(40) }),
      );
      assert.include(moved.reason, "head is");
      const disabled = yield* Effect.flip(
        mergePlan(deps, threadId, { expectedHeadSha: HEAD, method: "rebase" }),
      );
      assert.include(disabled.reason, "rebase merge method is disabled");
    }),
  );

  it.effect("needs stack: true to land the open layers below, and lists them", () =>
    Effect.gen(function* () {
      const { deps } = harness({ detail: stacked });
      const refused = yield* Effect.flip(
        mergePlan(deps, threadId, { number: 13, expectedHeadSha: HEAD }),
      );
      assert.include(refused.reason, "#12");
      assert.include(refused.reason, "stack: true");
      const plan = yield* mergePlan(deps, threadId, {
        number: 13,
        expectedHeadSha: HEAD,
        stack: true,
      });
      assert.deepStrictEqual(
        plan.action.kind === "merge" ? plan.action.stackLayersBelow : null,
        [12],
      );
      const single = yield* Effect.flip(
        mergePlan(harness().deps, threadId, { expectedHeadSha: HEAD, stack: true }),
      );
      assert.include(single.reason, "not in a native stack");
    }),
  );
});

describe("runPullRequestAction", () => {
  const context = (done: ReadonlyArray<string> = []) => {
    const steps = [...done];
    return {
      steps,
      context: {
        done: (step: string) => steps.includes(step),
        markDone: (step: string) => Effect.sync(() => void steps.push(step)),
        clientMutationId: "ryco-agent-control-op-1",
      },
    };
  };
  const planOf = (
    action: AgentControlPullRequestActionPlan["action"],
    number = 12,
  ): AgentControlPullRequestActionPlan => ({
    kind: "pullRequestAction",
    threadId,
    pullRequest: { number, url: null, title: "Ship it" },
    action,
  });

  it.effect("posts a comment once, marked for replays", () =>
    Effect.gen(function* () {
      const { deps, calls } = harness();
      const { steps, context: ctx } = context();
      const note = yield* runPullRequestAction(deps, planOf({ kind: "comment", body: "Hi" }), ctx);
      assert.strictEqual(note, "Commented on #12.");
      assert.deepStrictEqual(steps, ["comment"]);
      const posted = calls.find((call) => call.method === "addChangeRequestComment");
      assert.deepStrictEqual(posted?.input, {
        cwd: "/repo",
        reference: "12",
        body: "Hi",
        clientMutationId: "ryco-agent-control-op-1",
      });
      // A replay after the step was recorded posts nothing.
      yield* runPullRequestAction(deps, planOf({ kind: "comment", body: "Hi" }), ctx);
      assert.strictEqual(
        calls.filter((call) => call.method === "addChangeRequestComment").length,
        1,
      );
    }),
  );

  it.effect("re-runs each run's failed jobs", () =>
    Effect.gen(function* () {
      const { deps, calls } = harness();
      const { context: ctx } = context(["rerun:100"]);
      yield* runPullRequestAction(
        deps,
        planOf({
          kind: "rerunChecks",
          runs: [
            { runId: "100", workflowName: "CI", failedJobs: ["test"] },
            { runId: "101", workflowName: "Lint", failedJobs: ["lint"] },
          ],
        }),
        ctx,
      );
      assert.deepStrictEqual(
        calls.filter((call) => call.method === "rerunWorkflow").map((call) => call.input),
        [{ cwd: "/repo", runId: "101", target: "failed-jobs" }],
      );
    }),
  );

  it.effect("merges a stack only while its head and open layers are as approved", () =>
    Effect.gen(function* () {
      const merge = planOf(
        {
          kind: "merge",
          method: "squash",
          expectedHeadSha: HEAD,
          deleteBranch: false,
          stackLayersBelow: [12],
        },
        13,
      );
      const ok = harness({ detail: stacked });
      const note = yield* runPullRequestAction(ok.deps, merge, context().context);
      assert.strictEqual(note, "Merged #13 with the stack layers below it (#12).");
      assert.deepStrictEqual(ok.calls.find((call) => call.method === "mergeChangeRequest")?.input, {
        cwd: "/repo",
        reference: "13",
        mergeMethod: "squash",
        deleteBranch: false,
        expectedHeadSha: HEAD,
      });

      const grown = harness({
        detail: () =>
          detailOf({
            number: 13,
            stack: {
              number: 1,
              size: 3,
              position: 3,
              baseRefName: "main",
              entries: [layer(1, 11), layer(2, 12), layer(3, 13)],
            },
          }),
      });
      const refused = yield* Effect.flip(
        runPullRequestAction(grown.deps, merge, context().context),
      );
      assert.include(refused.reason, "changed after the request");
      assert.isUndefined(grown.calls.find((call) => call.method === "mergeChangeRequest"));

      const moved = harness({ detail: () => ({ ...stacked(), headSha: "c".repeat(40) }) });
      const movedFailure = yield* Effect.flip(
        runPullRequestAction(moved.deps, merge, context().context),
      );
      assert.include(movedFailure.reason, "head moved");

      // Merged before a restart recorded it: done, not stale.
      const landed = harness({ detail: () => ({ ...stacked(), state: "merged" }) });
      assert.strictEqual(
        yield* runPullRequestAction(landed.deps, merge, context().context),
        "#13 is merged.",
      );
    }),
  );
});
