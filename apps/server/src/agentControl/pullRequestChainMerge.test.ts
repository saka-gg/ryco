import { assert, describe, it } from "@effect/vitest";
import {
  SourceControlProviderError,
  ThreadId,
  type AgentControlPullRequestActionPlan,
  type ChangeRequestUpdateAction,
  type SourceControlChangeRequestDetail,
  type SourceControlCheckRollupItem,
} from "@ryco/contracts";
import { DateTime, Effect, Option } from "effect";

import type { SourceControlProviderShape } from "../sourceControl/SourceControlProvider.ts";
import { runPullRequestAction, type PullRequestActionDeps } from "./pullRequestActions.ts";
import { chainMergeBlocker, mergeChainPlan } from "./pullRequestChainMerge.ts";

const threadId = ThreadId.make("thread-caller");
const at = DateTime.makeUnsafe("2026-12-01T10:00:00.000Z");
const sha = (number: number) => String(number % 10).repeat(40);

const passed = (name: string): SourceControlCheckRollupItem => ({
  kind: "check-run",
  name,
  workflowName: "CI",
  status: Option.some("completed"),
  conclusion: Option.some("success"),
  url: Option.none(),
  startedAt: Option.some(at),
  completedAt: Option.some(at),
});

/** #21 feature-a → main, #22 feature-b → feature-a, #23 feature-c → feature-b. */
const chainDetail = (number: number): SourceControlChangeRequestDetail => {
  const index = number - 21;
  return {
    provider: "github",
    number,
    title: `Part ${index + 1}`,
    url: `https://github.com/acme/app/pull/${number}`,
    baseRefName: index === 0 ? "main" : `feature-${"abc"[index - 1]}`,
    headRefName: `feature-${"abc"[index]}`,
    state: "open",
    updatedAt: Option.some(at),
    isDraft: false,
    headSha: sha(number),
    mergeability: "mergeable",
    mergeStateStatus: "clean",
    reviewDecision: "approved",
    body: "",
    comments: [],
    truncated: false,
    checkRollup: [passed("test")],
    mergeCapabilities: { merge: true, squash: true, rebase: true },
  };
};

interface Call {
  readonly method: string;
  readonly reference: string;
  readonly input: unknown;
}

/**
 * A host that keeps each pull request's state: a retarget changes its base, a merge lands it.
 * `onMerge` may refuse a merge (as the host does for a blocked one) or queue it.
 */
const host = (
  input: {
    readonly patch?: Record<number, Partial<SourceControlChangeRequestDetail>>;
    /** Applied once the pull request with this number merged (the host recomputing others). */
    readonly afterMerge?: Record<number, Record<number, Partial<SourceControlChangeRequestDetail>>>;
    readonly onMerge?: (number: number) => "merged" | "enqueued" | "refused";
  } = {},
) => {
  const state = new Map<number, SourceControlChangeRequestDetail>(
    [21, 22, 23].map((number) => [
      number,
      { ...chainDetail(number), ...input.patch?.[number] } as SourceControlChangeRequestDetail,
    ]),
  );
  const calls: Array<Call> = [];
  const record = (method: string, reference: string, value: unknown) =>
    calls.push({ method, reference, input: value });
  // Typed against the real signatures: only what a chain merge calls.
  const provider: Pick<
    SourceControlProviderShape,
    "kind" | "getChangeRequestDetail" | "updateChangeRequest" | "mergeChangeRequest"
  > = {
    kind: "github",
    getChangeRequestDetail: (value: { readonly reference: string }) =>
      Effect.sync(() => {
        record("getChangeRequestDetail", value.reference, value);
        return state.get(Number(value.reference))!;
      }),
    updateChangeRequest: (value: {
      readonly reference: string;
      readonly action: ChangeRequestUpdateAction;
    }) =>
      Effect.sync(() => {
        record("updateChangeRequest", value.reference, value.action);
        const current = state.get(Number(value.reference))!;
        const next =
          value.action.kind === "edit" && value.action.baseRefName !== undefined
            ? { ...current, baseRefName: value.action.baseRefName }
            : current;
        state.set(Number(value.reference), next);
        return { detail: next };
      }),
    mergeChangeRequest: (value: { readonly reference: string }) =>
      Effect.suspend(() => {
        const number = Number(value.reference);
        record("mergeChangeRequest", value.reference, value);
        const outcome = input.onMerge?.(number) ?? "merged";
        if (outcome === "refused") {
          return Effect.fail(
            new SourceControlProviderError({
              provider: "github",
              operation: "mergeChangeRequest",
              detail: 'Required status check "deploy" is expected.',
            }),
          );
        }
        if (outcome === "merged") {
          state.set(number, { ...state.get(number)!, state: "merged" });
          for (const [other, patch] of Object.entries(input.afterMerge?.[number] ?? {})) {
            state.set(Number(other), { ...state.get(Number(other))!, ...patch });
          }
        }
        return Effect.succeed({ outcome });
      }),
  };
  const deps: PullRequestActionDeps = {
    resolve: (request) =>
      Effect.succeed({
        cwd: "/repo",
        number: request.number ?? 23,
        url: `https://github.com/acme/app/pull/${request.number ?? 23}`,
      }),
    provider: () => Effect.succeed(provider as SourceControlProviderShape),
  };
  return { deps, calls, state };
};

const chain = [21, 22, 23].map((number) => ({ number, expectedHeadSha: sha(number) }));

const context = () => {
  const steps: Array<string> = [];
  return {
    steps,
    context: {
      done: (step: string) => steps.includes(step),
      markDone: (step: string) => Effect.sync(() => void steps.push(step)),
      clientMutationId: "ryco-agent-control-op-1",
      settle: { intervalMs: 0, attempts: 3 },
    },
  };
};

const writes = (calls: ReadonlyArray<Call>) =>
  calls
    .filter((call) => call.method !== "getChangeRequestDetail")
    .map((call) =>
      call.method === "updateChangeRequest"
        ? `retarget #${call.reference} → ${(call.input as { baseRefName: string }).baseRefName}`
        : `merge #${call.reference}`,
    );

const planFor = (deps: PullRequestActionDeps) =>
  mergeChainPlan(deps, threadId, { chain, method: "squash" });

describe("mergeChainPlan", () => {
  it.effect("names every pull request bottom first, with its branches and pinned head", () =>
    Effect.gen(function* () {
      const { deps, calls } = host();
      const plan = yield* planFor(deps);
      assert.deepStrictEqual(plan, {
        kind: "pullRequestAction",
        threadId,
        pullRequest: {
          number: 21,
          url: "https://github.com/acme/app/pull/21",
          title: "Part 1",
        },
        action: {
          kind: "mergeChain",
          method: "squash",
          deleteBranch: false,
          pullRequests: [21, 22, 23].map((number) => {
            const detail = chainDetail(number);
            return {
              number,
              url: detail.url,
              title: detail.title,
              headRefName: detail.headRefName,
              baseRefName: detail.baseRefName,
              expectedHeadSha: sha(number),
            };
          }),
        },
      } satisfies AgentControlPullRequestActionPlan);
      // Proposing reads only.
      assert.deepStrictEqual(writes(calls), []);
    }),
  );

  it.effect("refuses a chain that is not linked, moved, native-stacked or has a draft", () =>
    Effect.gen(function* () {
      const unlinked = yield* Effect.flip(
        planFor(host({ patch: { 23: { baseRefName: "main" } } }).deps),
      );
      assert.include(unlinked.reason, "#23 is based on main, not on #22's head branch feature-b");

      const moved = yield* Effect.flip(
        planFor(host({ patch: { 22: { headSha: "f".repeat(40) } } }).deps),
      );
      assert.include(moved.reason, `#22's head is ${"f".repeat(40)}`);

      const draft = yield* Effect.flip(planFor(host({ patch: { 22: { isDraft: true } } }).deps));
      assert.include(draft.reason, "#22 is a draft");

      const stacked = yield* Effect.flip(
        planFor(
          host({
            patch: {
              21: {
                stack: { number: 1, size: 1, position: 1, baseRefName: "main", entries: [] },
              },
            },
          }).deps,
        ),
      );
      assert.include(stacked.reason, "stack: true");

      const twice = yield* Effect.flip(
        mergeChainPlan(host().deps, threadId, { chain: [chain[0]!, chain[0]!] }),
      );
      assert.include(twice.reason, "twice");

      const elsewhere = yield* Effect.flip(
        planFor(host({ patch: { 22: { url: "https://github.com/other/app/pull/22" } } }).deps),
      );
      assert.include(elsewhere.reason, "another repository");
    }),
  );
});

describe("runMergeChain", () => {
  const approved = (deleteBranch = false) =>
    Effect.gen(function* () {
      const plan = yield* mergeChainPlan(host().deps, threadId, {
        chain,
        method: "squash",
        deleteBranch,
      });
      return plan;
    });

  it.effect("merges bottom up, retargeting the next onto the base before each merge", () =>
    Effect.gen(function* () {
      const { deps, calls, state } = host();
      const { steps, context: ctx } = context();
      const note = yield* runPullRequestAction(deps, yield* approved(true), ctx);
      assert.strictEqual(note, "Merged into main, bottom first: #21, #22, #23.");
      assert.deepStrictEqual(writes(calls), [
        "retarget #22 → main",
        "merge #21",
        "retarget #23 → main",
        "merge #22",
        "merge #23",
      ]);
      const merges = calls.filter((call) => call.method === "mergeChangeRequest");
      assert.deepStrictEqual(merges[1]?.input, {
        cwd: "/repo",
        reference: "22",
        mergeMethod: "squash",
        deleteBranch: true,
        expectedHeadSha: sha(22),
      });
      assert.deepStrictEqual(steps, [
        "chain-retarget:22",
        "chain-merge:21",
        "chain-retarget:23",
        "chain-merge:22",
        "chain-merge:23",
      ]);
      assert.deepStrictEqual(
        [...state.values()].map((detail) => [detail.number, detail.state, detail.baseRefName]),
        [
          [21, "merged", "main"],
          [22, "merged", "main"],
          [23, "merged", "main"],
        ],
      );
    }),
  );

  it.effect("stops at the first pull request that cannot merge and says what merged", () =>
    Effect.gen(function* () {
      // Once #21 lands, the host finds #22 conflicting with main.
      const { deps, calls } = host({
        afterMerge: { 21: { 22: { mergeability: "conflicting", mergeStateStatus: "dirty" } } },
      });
      const failure = yield* Effect.flip(
        runPullRequestAction(deps, yield* approved(), context().context),
      );
      assert.strictEqual(
        failure.reason,
        "Merged into main: #21. Stopped at #22: it has conflicts with main. Not merged: #22, #23.",
      );
      // Never forced: #22 was not merged and #23 was left on #22's branch.
      assert.deepStrictEqual(writes(calls), ["retarget #22 → main", "merge #21"]);
    }),
  );

  it.effect("stops without merging when checks fail or reviews are missing", () =>
    Effect.gen(function* () {
      const failing = host({
        patch: {
          21: {
            checkRollup: [
              { ...passed("test"), conclusion: Option.some("failure") },
              passed("lint"),
            ],
          },
        },
      });
      const checks = yield* Effect.flip(
        runPullRequestAction(failing.deps, yield* approved(), context().context),
      );
      assert.strictEqual(
        checks.reason,
        "Nothing was merged into main. Stopped at #21: checks failed: test. Not merged: #21, #22, #23.",
      );
      assert.deepStrictEqual(writes(failing.calls), []);

      const review = host({ afterMerge: { 21: { 22: { reviewDecision: "review_required" } } } });
      const missing = yield* Effect.flip(
        runPullRequestAction(review.deps, yield* approved(), context().context),
      );
      assert.include(missing.reason, "Stopped at #22: it still needs an approving review.");
    }),
  );

  it.effect("sets the next one back when the host refuses a merge", () =>
    Effect.gen(function* () {
      const { deps, calls, state } = host({
        onMerge: (number) => (number === 22 ? "refused" : "merged"),
      });
      const failure = yield* Effect.flip(
        runPullRequestAction(deps, yield* approved(), context().context),
      );
      assert.strictEqual(
        failure.reason,
        'Merged into main: #21. Stopped at #22: Required status check "deploy" is expected. Not merged: #22, #23. #23 was set back to base feature-b.',
      );
      assert.deepStrictEqual(writes(calls), [
        "retarget #22 → main",
        "merge #21",
        "retarget #23 → main",
        "merge #22",
        "retarget #23 → feature-b",
      ]);
      assert.strictEqual(state.get(23)?.baseRefName, "feature-b");
    }),
  );

  it.effect("refuses the whole chain when a head moved after approval", () =>
    Effect.gen(function* () {
      const plan = yield* approved();
      const { deps, calls } = host({ patch: { 23: { headSha: "f".repeat(40) } } });
      const failure = yield* Effect.flip(runPullRequestAction(deps, plan, context().context));
      assert.strictEqual(
        failure.reason,
        `#23's head moved to ${"f".repeat(40)} after the request; nothing in the chain (#21, #22, #23) was merged.`,
      );
      assert.deepStrictEqual(writes(calls), []);
    }),
  );

  it.effect("waits, bounded, for a queued merge below the top to land", () =>
    Effect.gen(function* () {
      const queued = host({ onMerge: (number) => (number === 21 ? "enqueued" : "merged") });
      const failure = yield* Effect.flip(
        runPullRequestAction(queued.deps, yield* approved(), context().context),
      );
      assert.strictEqual(
        failure.reason,
        "Nothing was merged into main. Stopped at #21: it went into the merge queue and had not landed after 0 s (#22 now targets main). Not merged: #21, #22, #23.",
      );
      assert.deepStrictEqual(writes(queued.calls), ["retarget #22 → main", "merge #21"]);
    }),
  );
});

describe("chainMergeBlocker", () => {
  it("lets a clean, green, approved pull request through", () => {
    assert.isNull(chainMergeBlocker(chainDetail(21), "main"));
    assert.strictEqual(
      chainMergeBlocker({ ...chainDetail(21), mergeStateStatus: "behind" }, "main"),
      "its branch is behind main and must be updated first",
    );
    assert.strictEqual(
      chainMergeBlocker(
        {
          ...chainDetail(21),
          checkRollup: [
            { ...passed("e2e"), status: Option.some("in_progress"), conclusion: Option.none() },
          ],
        },
        "main",
      ),
      "checks are still running",
    );
  });
});
