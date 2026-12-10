/**
 * Merging a chain of ordinary pull requests (each based on the one before's head branch, not a
 * host-native stack) from one approved `pullRequestAction` request: the plan
 * `ryco_propose_pull_request_merge` submits with `chain`, and its run.
 *
 * The run merges bottom up into the bottom pull request's base. Before it merges one, it
 * retargets the next onto that base (`updateChangeRequest` `edit` with `baseRefName`, which every
 * host that merges from Ryco applies), so deleting or squashing the merged head never closes or
 * strands the next one; a merge that then fails sets the next one back. Each pull request must
 * still be at its approved head and pass the host's own merge requirements: it is never forced,
 * and Ryco asks for no admin or bypass merge. The first one that moved, changed base or cannot
 * merge stops the run, which reports what merged and what did not.
 *
 * Loaded on first use with `pullRequestActions.ts`, like the rest of the pull request tools.
 *
 * @module agentControl/pullRequestChainMerge
 */
import type {
  AgentControlPullRequestAction,
  AgentControlPullRequestActionPlan,
  AgentControlPullRequestChainEntry,
  AgentControlPullRequestMergeMethod,
  SourceControlChangeRequestDetail,
  ThreadId,
} from "@ryco/contracts";
import { summarizeChangeRequestChecks } from "@ryco/shared/changeRequestChecks";
import { Duration, Effect } from "effect";

import { ToolFailure } from "./Mcp/toolFailure.ts";
import {
  defaultMergeMethod,
  forge,
  readDetail,
  resolvePullRequest,
  targetOf,
  type PullRequestActionDeps,
  type PullRequestActionRunContext,
  type ResolvedPullRequest,
} from "./pullRequestActions.ts";

type MergeChainAction = Extract<AgentControlPullRequestAction, { readonly kind: "mergeChain" }>;
type ChainPullRequest = MergeChainAction["pullRequests"][number];

/** Up to a minute per pull request: the executor runs approved requests one at a time. */
const DEFAULT_SETTLE = { intervalMs: 3_000, attempts: 20 } as const;
const REASON_MAX_CHARS = 600;

const fail = (reason: string) => Effect.fail(new ToolFailure(reason));
const numbers = (entries: ReadonlyArray<{ readonly number: number }>) =>
  entries.map((entry) => `#${entry.number}`).join(", ");

/** The repository part of a pull request's web URL (the URL without its `/<kind>/<number>`). */
const repositoryOf = (detail: SourceControlChangeRequestDetail) =>
  detail.url
    .trim()
    .toLowerCase()
    .replace(new RegExp(`/[^/]+/${detail.number}/?$`, "u"), "");

/**
 * Why the host would not (or should not) merge this pull request now, or null. Checks that
 * failed or still run, requested changes and missing approvals stop the chain like conflicts
 * do; the host's own merge call is the last word on everything else (rules, policies).
 */
export const chainMergeBlocker = (
  detail: SourceControlChangeRequestDetail,
  base: string,
): string | null => {
  if (detail.isDraft === true || detail.mergeStateStatus === "draft") return "it is a draft";
  if (detail.mergeability === "conflicting" || detail.mergeStateStatus === "dirty") {
    return `it has conflicts with ${base}`;
  }
  const checks = summarizeChangeRequestChecks(detail.checkRollup);
  if (checks.overall === "failing") {
    return `checks failed: ${checks.failing
      .slice(0, 5)
      .map((check) => check.label)
      .join(", ")}`;
  }
  if (checks.overall === "pending") return "checks are still running";
  if (detail.reviewDecision === "changes_requested") return "a reviewer requested changes";
  if (detail.reviewDecision === "review_required") return "it still needs an approving review";
  if (detail.mergeStateStatus === "behind") {
    return `its branch is behind ${base} and must be updated first`;
  }
  if (detail.mergeStateStatus === "blocked") {
    return "the host's merge requirements (branch protection, rules or policies) are not met";
  }
  if (detail.mergeability === "unknown" || detail.mergeStateStatus === "unknown") {
    return "the host had not worked out whether it can merge";
  }
  return null;
};

/**
 * The plan for `chain` (bottom first): every pull request open, at its `expectedHeadSha`, in the
 * same repository, out of any native stack, and based on the head branch of the one before.
 * Whether each can merge is decided when it is its turn, against the chain's base.
 */
export const mergeChainPlan = (
  deps: PullRequestActionDeps,
  threadId: ThreadId,
  input: {
    readonly chain: ReadonlyArray<AgentControlPullRequestChainEntry>;
    readonly method?: AgentControlPullRequestMergeMethod | undefined;
    readonly deleteBranch?: boolean | undefined;
  },
) =>
  Effect.gen(function* () {
    const targets = yield* Effect.forEach(
      input.chain,
      (entry) => resolvePullRequest(deps, threadId, entry),
      { concurrency: 4 },
    );
    if (new Set(targets.map((target) => target.number)).size !== targets.length) {
      return yield* fail("The chain names a pull request twice.");
    }
    const details = yield* Effect.forEach(targets, (target) => readDetail(deps, target), {
      concurrency: 4,
    });
    const bottom = details[0]!;
    const method = input.method ?? defaultMergeMethod(bottom);
    const deleteBranch = input.deleteBranch ?? false;
    for (const [index, detail] of details.entries()) {
      const label = `#${detail.number}`;
      const expectedHeadSha = input.chain[index]!.expectedHeadSha;
      const below = index === 0 ? null : details[index - 1]!;
      if (detail.state !== "open") return yield* fail(`${label} is ${detail.state}.`);
      if (detail.isDraft === true) {
        return yield* fail(`${label} is a draft; mark it ready for review first.`);
      }
      if (repositoryOf(detail) !== repositoryOf(bottom)) {
        return yield* fail(`${label} is in another repository than #${bottom.number}.`);
      }
      if (detail.stack !== undefined) {
        return yield* fail(
          `${label} is in a native stack: merge that with ryco_propose_pull_request_merge stack: true instead.`,
        );
      }
      if (detail.headSha !== undefined && detail.headSha !== expectedHeadSha) {
        return yield* fail(
          `${label}'s head is ${detail.headSha}, not ${expectedHeadSha}. Review the new commits, then propose the merge with the new head.`,
        );
      }
      if (below !== null && detail.baseRefName !== below.headRefName) {
        return yield* fail(
          `${label} is based on ${detail.baseRefName}, not on #${below.number}'s head branch ${below.headRefName}. Name the chain bottom first, each pull request based on the one before.`,
        );
      }
      if (index < details.length - 1 && detail.isCrossRepository === true) {
        return yield* fail(
          `${label}'s head branch is in a fork, so the next pull request cannot be based on it.`,
        );
      }
      if (detail.mergeCapabilities !== undefined && !detail.mergeCapabilities[method]) {
        return yield* fail(`The ${method} merge method is disabled for this repository.`);
      }
    }
    for (const [index, target] of targets.entries()) {
      yield* forge(
        deps.provider(target.cwd, {
          operation: "mergeChangeRequest",
          mergeMethod: method,
          deleteBranch,
          expectedHeadSha: input.chain[index]!.expectedHeadSha,
        }),
      );
      yield* forge(deps.provider(target.cwd, { operation: "updateChangeRequest", action: "edit" }));
    }
    return {
      kind: "pullRequestAction",
      threadId,
      pullRequest: targetOf(bottom),
      action: {
        kind: "mergeChain",
        method,
        deleteBranch,
        pullRequests: details.map((detail, index) => ({
          ...targetOf(detail),
          headRefName: detail.headRefName.slice(0, 300),
          baseRefName: detail.baseRefName.slice(0, 300),
          expectedHeadSha: input.chain[index]!.expectedHeadSha,
        })),
      },
    } satisfies AgentControlPullRequestActionPlan;
  });

/** Reads until the host knows whether the pull request can merge, a bounded number of times. */
const settledDetail = (
  deps: PullRequestActionDeps,
  target: ResolvedPullRequest,
  settle: { readonly intervalMs: number; readonly attempts: number },
  waitFirst: boolean,
) =>
  Effect.gen(function* () {
    for (let attempt = 1; ; attempt += 1) {
      if (waitFirst || attempt > 1) yield* Effect.sleep(Duration.millis(settle.intervalMs));
      const detail = yield* readDetail(deps, target);
      const unsettled =
        detail.state === "open" &&
        (detail.mergeability === "unknown" || detail.mergeStateStatus === "unknown");
      if (!unsettled || attempt >= settle.attempts) return detail;
    }
  });

/** Waits, bounded, for a queued merge to land. */
const landed = (
  deps: PullRequestActionDeps,
  target: ResolvedPullRequest,
  settle: { readonly intervalMs: number; readonly attempts: number },
) =>
  Effect.gen(function* () {
    for (let attempt = 1; attempt <= settle.attempts; attempt += 1) {
      yield* Effect.sleep(Duration.millis(settle.intervalMs));
      const detail = yield* readDetail(deps, target);
      if (detail.state === "merged") return true;
      if (detail.state !== "open") return false;
    }
    return false;
  });

/**
 * Runs an approved chain merge. Every pull request is checked against the approved heads and
 * bases before anything merges; then, bottom first: wait for the host to settle it, check it can
 * merge, retarget the next one onto the chain's base, merge it at its pinned head. Each host call
 * is recorded as a step (`chain-retarget:<n>`, `chain-merge:<n>`).
 */
export const runMergeChain = (
  deps: PullRequestActionDeps,
  plan: AgentControlPullRequestActionPlan,
  action: MergeChainAction,
  context: PullRequestActionRunContext,
) =>
  Effect.gen(function* () {
    const settle = context.settle ?? DEFAULT_SETTLE;
    // The chain's base: the bottom pull request's, which every one is retargeted onto.
    const base = action.pullRequests[0]!.baseRefName;
    const entries = action.pullRequests;
    const last = entries.length - 1;
    const mergedStep = (entry: ChainPullRequest) => `chain-merge:${entry.number}`;
    const targets = yield* Effect.forEach(entries, (entry) =>
      resolvePullRequest(deps, plan.threadId, {
        number: entry.number,
        ...(entry.url === null ? {} : { url: entry.url }),
      }).pipe(
        Effect.filterOrFail(
          (target) => target.number === entry.number,
          () => new ToolFailure(`#${entry.number} changed after the request.`),
        ),
      ),
    );

    // Nothing merges unless the whole chain is still as the user approved it.
    const before = yield* Effect.forEach(targets, (target) => readDetail(deps, target), {
      concurrency: 4,
    });
    for (const [index, detail] of before.entries()) {
      const entry = entries[index]!;
      const label = `#${entry.number}`;
      if (context.done(mergedStep(entry))) continue;
      const stop = (reason: string) =>
        fail(`${reason}; nothing in the chain (${numbers(entries)}) was merged.`);
      if (detail.state !== "open") return yield* stop(`${label} is ${detail.state}`);
      if (detail.headSha !== undefined && detail.headSha !== entry.expectedHeadSha) {
        return yield* stop(`${label}'s head moved to ${detail.headSha} after the request`);
      }
      const bases = index === 0 ? [base] : [entries[index - 1]!.headRefName, base];
      if (!bases.includes(detail.baseRefName)) {
        return yield* stop(`${label}'s base changed to ${detail.baseRefName} after the request`);
      }
    }

    const merged: Array<ChainPullRequest> = [];
    let queuedLast = false;
    for (const [index, entry] of entries.entries()) {
      if (context.done(mergedStep(entry))) {
        merged.push(entry);
        continue;
      }
      const target = targets[index]!;
      const label = `#${entry.number}`;
      const next =
        index < last ? { entry: entries[index + 1]!, target: targets[index + 1]! } : null;
      let retargeted = false;
      const reason = yield* Effect.gen(function* () {
        // After a merge the host recomputes whether the next one can merge against the base.
        const detail = yield* settledDetail(deps, target, settle, index > 0);
        if (detail.state !== "open") return yield* fail(`it is ${detail.state}`);
        if (detail.headSha !== undefined && detail.headSha !== entry.expectedHeadSha) {
          return yield* fail(`its head moved to ${detail.headSha} after the request`);
        }
        if (detail.baseRefName !== base) {
          return yield* fail(`it is based on ${detail.baseRefName}, not ${base}`);
        }
        const blocker = chainMergeBlocker(detail, base);
        if (blocker !== null) return yield* fail(blocker);

        if (next !== null) {
          const nextDetail = yield* readDetail(deps, next.target);
          if (nextDetail.state !== "open") {
            return yield* fail(`#${next.entry.number} above it is ${nextDetail.state}`);
          }
          if (nextDetail.baseRefName !== base) {
            const provider = yield* forge(
              deps.provider(next.target.cwd, { operation: "updateChangeRequest", action: "edit" }),
            );
            if (provider.updateChangeRequest === undefined) {
              return yield* fail("this host cannot change a pull request's base from Ryco");
            }
            yield* forge(
              provider.updateChangeRequest({
                cwd: next.target.cwd,
                reference: String(next.entry.number),
                action: { kind: "edit", baseRefName: base },
              }),
            );
            retargeted = true;
            yield* context.markDone(`chain-retarget:${next.entry.number}`);
          }
        }

        const provider = yield* forge(
          deps.provider(target.cwd, {
            operation: "mergeChangeRequest",
            mergeMethod: action.method,
            deleteBranch: action.deleteBranch,
            expectedHeadSha: entry.expectedHeadSha,
          }),
        );
        if (provider.mergeChangeRequest === undefined) {
          return yield* fail("this host cannot merge from Ryco");
        }
        const result = yield* forge(
          provider.mergeChangeRequest({
            cwd: target.cwd,
            reference: String(entry.number),
            mergeMethod: action.method,
            deleteBranch: action.deleteBranch,
            expectedHeadSha: entry.expectedHeadSha,
          }),
        ).pipe(
          // A merge call can fail after the host merged (a timeout): what the host says counts.
          Effect.catch((error) =>
            readDetail(deps, target).pipe(
              Effect.orElseSucceed(() => null),
              Effect.flatMap((after) =>
                after?.state === "merged"
                  ? Effect.succeed({ outcome: "merged" as const })
                  : Effect.fail(error),
              ),
            ),
          ),
        );
        if (result.outcome === "enqueued") {
          // The last one may stay queued; one below the top must land before the next merges.
          if (next === null) {
            queuedLast = true;
          } else if (!(yield* landed(deps, target, settle))) {
            retargeted = false;
            return yield* fail(
              `it went into the merge queue and had not landed after ${Math.round((settle.intervalMs * settle.attempts) / 1_000)} s (#${next.entry.number} now targets ${base})`,
            );
          }
        }
      }).pipe(
        Effect.as(null),
        Effect.catch((error) => Effect.succeed(error.reason)),
        Effect.catchDefect(() => Effect.succeed("the step failed unexpectedly")),
      );
      if (reason === null) {
        yield* context.markDone(mergedStep(entry));
        merged.push(entry);
        continue;
      }
      // The next one was based on this one's head: put it back so it is as the user left it.
      let restored = "";
      if (retargeted && next !== null) {
        const back = yield* Effect.exit(
          forge(
            deps.provider(next.target.cwd, { operation: "updateChangeRequest", action: "edit" }),
          ).pipe(
            Effect.flatMap((provider) =>
              provider.updateChangeRequest === undefined
                ? fail("no update")
                : forge(
                    provider.updateChangeRequest({
                      cwd: next.target.cwd,
                      reference: String(next.entry.number),
                      action: { kind: "edit", baseRefName: entry.headRefName },
                    }),
                  ),
            ),
          ),
        );
        restored =
          back._tag === "Success"
            ? ` #${next.entry.number} was set back to base ${entry.headRefName}.`
            : ` #${next.entry.number} could not be set back and now targets ${base}.`;
      }
      return yield* fail(
        [
          merged.length === 0
            ? `Nothing was merged into ${base}.`
            : `Merged into ${base}: ${numbers(merged)}.`,
          `Stopped at ${label}: ${reason.slice(0, REASON_MAX_CHARS).replace(/[\s.]+$/u, "")}.`,
          `Not merged: ${numbers(entries.slice(index))}.${restored}`,
        ].join(" "),
      );
    }
    return queuedLast
      ? `Merged into ${base}, bottom first: ${numbers(entries.slice(0, last))}; #${entries[last]!.number} is queued and the merge queue lands it once its checks pass.`
      : `Merged into ${base}, bottom first: ${numbers(entries)}.`;
  });
