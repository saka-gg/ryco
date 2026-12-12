/**
 * Immutable plan builders shared by the private session catalog and the
 * standalone external catalog, so both principals submit byte-identical
 * plans (and plan digests) for the same tool input.
 *
 * @module agentControl/Mcp/controlPlans
 */
import type {
  AgentControlActionPlan,
  AgentControlMcpCreateThreadsInput,
  AgentControlSpecialist,
  AgentControlMcpInterruptThreadInput,
  AgentControlMcpPullRequestWatchInput,
  AgentControlMcpSendMessageInput,
  AgentControlMcpUpdateThreadInput,
  AgentControlPlanWorkspaceInput,
  AgentControlWorkspaceLifecyclePlan,
  ThreadId,
} from "@ryco/contracts";
import { AGENT_CONTROL_PROMPT_MAX_CHARS } from "@ryco/contracts";
import { Effect } from "effect";
import { failTool } from "./toolFailure.ts";

import { computeAgentControlPlanDigest } from "../planDigest.ts";
import { workspacePlanBlockers, type AgentControlWorkspaces } from "../workspaceLifecycle.ts";

type Plan<K extends AgentControlActionPlan["kind"]> = Extract<AgentControlActionPlan, { kind: K }>;

const SPECIALIST_GUIDANCE: Record<AgentControlSpecialist, string> = {
  reviewer:
    "Review the requested changes without editing files. Prioritize correctness, regressions and missing tests. Report findings by severity with file and line references. State explicitly if you found none.",
  qa: "Test the requested behavior without editing tracked files. Cover failure cases and regressions. Report exact commands, outcomes, reproduction steps for failures and untested cases.",
  implementation:
    "Implement the requested change. Keep unrelated work intact, add focused tests and check the result. Report changed files, behavior and remaining risks.",
};

// Never resolve these strings against the host. A scope is advice for the
// worker, expressed as names relative to its own checkout.
function validFocusPath(path: string) {
  return (
    !/^[a-zA-Z]:|^[/~]|[\\\p{Cc}]/u.test(path) &&
    path.split("/").every((part) => part.length > 0 && part !== "." && part !== "..")
  );
}

/**
 * Expand before validation, hashing and approval. The executor receives the
 * same immutable prompt on replay. No permissions or return policy are inferred.
 */
export const createThreadEntries = (input: AgentControlMcpCreateThreadsInput) =>
  Effect.gen(function* () {
    const entries: Array<Plan<"createThreads">["entries"][number]> = [];
    for (const { specialist, focusPaths, ...entry } of input.entries) {
      if (focusPaths && (!specialist || !focusPaths.every(validFocusPath))) {
        return yield* failTool(
          "Use focusPaths with a specialist and paths relative to its checkout, such as apps/web or src/index.ts.",
        );
      }
      if (!specialist) {
        entries.push(entry);
        continue;
      }
      const prompt = [
        SPECIALIST_GUIDANCE[specialist],
        ...(focusPaths
          ? [
              `Suggested focus (path names only, advisory) ${JSON.stringify([...new Set(focusPaths)])}.`,
            ]
          : []),
        "Include one line beginning with “Tests run” giving commands and pass/fail results, or explain why you ran none. Identify blockers, open questions and any relevant pull request. Keep the report concise.",
        "",
        entry.prompt,
      ].join("\n");
      if (prompt.length > AGENT_CONTROL_PROMPT_MAX_CHARS) {
        return yield* failTool(
          "Shorten the prompt or focus paths to fit the specialist instructions.",
        );
      }
      entries.push({ ...entry, prompt });
    }
    return entries;
  });

export const sendMessagePlan = (input: AgentControlMcpSendMessageInput): Plan<"sendMessage"> => ({
  kind: "sendMessage",
  threadId: input.threadId,
  text: input.text,
  delivery: input.delivery,
});

export const interruptThreadPlan = (
  input: AgentControlMcpInterruptThreadInput,
): Plan<"interruptThread"> => ({
  kind: "interruptThread",
  threadId: input.threadId,
  ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
});

/** The chat defaults to the caller's own: the one Ryco wakes with the pull request's news. */
export const pullRequestWatchPlan = (
  input: AgentControlMcpPullRequestWatchInput,
  callerThreadId: ThreadId,
  watching: boolean,
): Plan<"pullRequestWatch"> => ({
  kind: "pullRequestWatch",
  threadId: input.threadId ?? callerThreadId,
  ...(input.number === undefined ? {} : { number: input.number }),
  ...(input.url === undefined ? {} : { url: input.url }),
  watching,
});

export const updateThreadPlan = (
  input: AgentControlMcpUpdateThreadInput,
): Plan<"updateThread"> => ({
  kind: "updateThread",
  threadId: input.threadId,
  ...(input.title === undefined ? {} : { title: input.title }),
  ...(input.archived === undefined ? {} : { archived: input.archived }),
  ...(input.persistentGoal === undefined ? {} : { persistentGoal: input.persistentGoal }),
  ...(input.goalStatus === undefined ? {} : { goalStatus: input.goalStatus }),
  ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
  ...(input.runtimeMode === undefined ? {} : { runtimeMode: input.runtimeMode }),
  ...(input.interactionMode === undefined ? {} : { interactionMode: input.interactionMode }),
  ...(input.tokenMode === undefined ? {} : { tokenMode: input.tokenMode }),
});

/**
 * Read-only lifecycle preflight: the exact plan, its digest, and blockers.
 * `caller` is the requesting thread, or `null` for a standalone integration.
 */
export const planWorkspaceLifecycle = (
  workspaces: typeof AgentControlWorkspaces.Service,
  input: typeof AgentControlPlanWorkspaceInput.Type,
  caller: ThreadId | null,
) =>
  workspaces.read(input.projectId, input.workspaceId, caller).pipe(
    Effect.map((expected) => {
      const plan: AgentControlWorkspaceLifecyclePlan = {
        kind: "workspaceLifecycle",
        projectId: input.projectId,
        expected,
        action: input.action,
        checkoutMode: input.checkoutMode,
        sessions: input.sessions,
        deleteBranch: input.deleteBranch,
      };
      return {
        plan,
        planDigest: computeAgentControlPlanDigest(plan),
        blockers: workspacePlanBlockers(plan),
      };
    }),
  );
