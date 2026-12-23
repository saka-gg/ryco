/**
 * What the Agent Control validator checks for a thread plan on a linked node
 * (`docs/plans/2026-12-12-linked-nodes.md`). The caller's own turn is checked here as for any
 * plan; the target's state is read over the link, never from this node's snapshot.
 *
 * At submission the link, the caller's ceilings and the target's projects and threads are
 * checked. At execution only the link and the ceilings are here: execution reads the target state
 * it acts on itself, right before each command, and runs the same target checks on what it read
 * (`linkedTargetThreadProblem`, `linkedProjectProblem` in `linkedNodeExecution.ts`).
 *
 * @module agentControl/linkedNodeValidation
 */
import { WS_METHODS } from "@ryco/contracts";
import type {
  AgentControlTargetThreadSnapshot,
  AgentControlLinkedNodeTarget,
  OrchestrationProjectShell,
  OrchestrationThreadShell,
  RuntimeMode,
  ThreadId,
} from "@ryco/contracts";
import { isChatProject } from "@ryco/shared/projectKind";
import { Effect, Option } from "effect";

import type { NodeLinksShape } from "../nodeLinks/NodeLinksService.ts";
import { runtimeModePrivilegeRank } from "../orchestration/serverWake.ts";
import { agentControlTargetSnapshotOf } from "./Services/AgentControlActionValidator.ts";
import { providerForSelection } from "./providerForSelection.ts";
import { AgentControlPlanValidationError } from "./Errors.ts";
import { describeLinkedNodeFailure, linkedShell, linkedThreadShell } from "./linkedNodeReads.ts";
import { linkedNodeTargetProblem, type LinkedNodePlan } from "./linkedNodes.ts";

const fail = (reason: AgentControlPlanValidationError["reason"], detail: string) =>
  Effect.fail(new AgentControlPlanValidationError({ reason, detail }));

/** The calling chat's ceilings: what it may hand on, and whether it is worktree-isolated. */
export interface LinkedNodeOrigin {
  readonly runtimeMode: RuntimeMode;
  readonly envMode: "local" | "worktree";
}

export type LinkedNodeValidation = (
  plan: LinkedNodePlan & { readonly node: AgentControlLinkedNodeTarget },
  origin: LinkedNodeOrigin,
  phase: "submission" | "execution",
) => Effect.Effect<AgentControlTargetThreadSnapshot | undefined, AgentControlPlanValidationError>;

/** Why the target on the linked node may not be acted on, worded for the agent. */
export interface LinkedTargetProblem {
  readonly reason: AgentControlPlanValidationError["reason"];
  readonly detail: string;
}

const outranks = (requested: RuntimeMode, origin: RuntimeMode) =>
  runtimeModePrivilegeRank[requested] > runtimeModePrivilegeRank[origin];

/**
 * Why the caller may not change `thread` on the linked node, or null. Run on the shell read at
 * submission and again on the shell execution reads right before each command, so a thread that
 * became more privileged, left its worktree or was archived in between is not acted on.
 */
export const linkedTargetThreadProblem = (
  thread: OrchestrationThreadShell,
  origin: LinkedNodeOrigin,
  plan?: LinkedNodePlan,
): LinkedTargetProblem | null => {
  if (outranks(thread.runtimeMode, origin.runtimeMode)) {
    return {
      reason: "privilege-escalation",
      detail: "The target thread has a more privileged runtime mode than the caller.",
    };
  }
  if (origin.envMode === "worktree" && thread.worktreeId == null) {
    return {
      reason: "worktree-escalation",
      detail: "A worktree-isolated caller cannot target a shared local checkout.",
    };
  }
  if (plan?.kind === "updateThread") {
    if (plan.goalStatus !== undefined)
      return { reason: "project-scope", detail: "Only the calling thread can report on its goal." };
    if (plan.runtimeMode && outranks(plan.runtimeMode, origin.runtimeMode))
      return {
        reason: "privilege-escalation",
        detail: "The requested runtime mode is more privileged than the caller.",
      };
    const metadata = [
      plan.title,
      plan.runtimeMode,
      plan.modelSelection,
      plan.interactionMode,
      plan.tokenMode,
      plan.persistentGoal,
    ].some((value) => value !== undefined);
    if (!metadata && plan.archived === undefined)
      return {
        reason: "invalid-plan",
        detail: "At least one supported thread update is required.",
      };
    if (plan.archived === false || !metadata) return null;
  }
  if (thread.archivedAt !== null) {
    return { reason: "thread-unavailable", detail: "The target thread is archived." };
  }
  return null;
};

/** Why a create entry may not start in `project` on the linked node, or null. */
export const linkedProjectProblem = (
  project: OrchestrationProjectShell,
  entry: { readonly envMode: "local" | "worktree" },
): LinkedTargetProblem | null =>
  isChatProject(project) && entry.envMode !== "local"
    ? {
        reason: "invalid-plan",
        detail: "A chat without a project runs in its own folder and cannot use a worktree.",
      }
    : null;

const failWith = (problem: LinkedTargetProblem | null) =>
  problem === null ? Effect.void : fail(problem.reason, problem.detail);

const validBaseRef = (baseRef: string) =>
  !baseRef.startsWith("-") &&
  !baseRef.includes("\0") &&
  !baseRef.includes("\n") &&
  !baseRef.includes("\r");

export const makeLinkedNodeValidation =
  (nodeLinks: Pick<NodeLinksShape, "outboundFor" | "withPeer"> | undefined): LinkedNodeValidation =>
  (plan, origin, phase) =>
    Effect.gen(function* () {
      const node = plan.node;
      if (nodeLinks === undefined) {
        return yield* fail("node-unavailable", "Linked nodes are unavailable on this node.");
      }
      const current = yield* nodeLinks.outboundFor(node.environmentId);
      const problem = linkedNodeTargetProblem(node, current);
      if (problem !== null) return yield* fail("node-unavailable", problem);
      if (current!.role === "viewer") {
        return yield* fail(
          "node-unavailable",
          `The link to ${node.label} only lets this node read; it cannot change threads there.`,
        );
      }

      // The caller's ceilings, as for a thread on this node.
      if (plan.kind === "createThreads") {
        if (plan.maxConcurrent !== undefined) {
          return yield* fail("invalid-plan", "maxConcurrent does not apply on a linked node.");
        }
        for (const entry of plan.entries) {
          if ((entry.artifacts?.length ?? 0) > 0) {
            return yield* fail(
              "invalid-plan",
              "Artifacts are not handed over to threads on linked nodes.",
            );
          }
          if (entry.localTaskId !== undefined) {
            return yield* fail(
              "invalid-plan",
              "A thread on a linked node cannot start as a Task's chat.",
            );
          }
          if (outranks(entry.runtimeMode, origin.runtimeMode)) {
            return yield* fail(
              "privilege-escalation",
              "The requested runtime mode is more privileged than the caller.",
            );
          }
          if (origin.envMode === "worktree" && entry.envMode !== "worktree") {
            return yield* fail(
              "worktree-escalation",
              "A worktree-isolated caller cannot create a shared local thread.",
            );
          }
          if (entry.envMode === "local" && entry.baseRef !== undefined) {
            return yield* fail(
              "invalid-plan",
              "A local-checkout thread cannot request a base ref.",
            );
          }
          if (entry.baseRef !== undefined && !validBaseRef(entry.baseRef)) {
            return yield* fail("invalid-plan", "The requested base ref is invalid.");
          }
        }
      }
      if (phase === "execution") return;

      const remote = <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(
          Effect.mapError(
            (error) =>
              new AgentControlPlanValidationError({
                reason: "node-unavailable",
                detail: `${node.label} could not be read: ${describeLinkedNodeFailure(error)}`,
              }),
          ),
        );
      return yield* nodeLinks
        .withPeer(node.linkId, (client) =>
          Effect.gen(function* () {
            if (
              plan.kind === "createThreads" ||
              (plan.kind === "updateThread" && plan.modelSelection)
            ) {
              const config = yield* remote(client[WS_METHODS.serverGetConfig]({}));
              const selections =
                plan.kind === "createThreads"
                  ? plan.entries.map((entry) => entry.modelSelection)
                  : [plan.modelSelection!];
              for (const selection of selections)
                yield* providerForSelection(config.providers, selection);
            }
            if (plan.kind === "createThreads") {
              const shell = yield* remote(linkedShell(client, { threads: false, archived: false }));
              for (const entry of plan.entries) {
                const project = shell.projects.find(
                  (candidate) => candidate.id === entry.projectId,
                );
                if (project === undefined) {
                  return yield* fail(
                    "project-unavailable",
                    `Project ${entry.projectId} is not on ${node.label}. List its projects with ryco_list_projects and node.`,
                  );
                }
                yield* failWith(linkedProjectProblem(project, entry));
              }
              return;
            }
            const target = yield* remote(linkedThreadShell(client, plan.threadId as ThreadId));
            if (Option.isNone(target)) {
              return yield* fail(
                "thread-unavailable",
                `Thread ${plan.threadId} is not on ${node.label}.`,
              );
            }
            const thread = target.value;
            yield* failWith(linkedTargetThreadProblem(thread, origin, plan));
            if (plan.kind === "interruptThread") {
              const activeTurnId = thread.session?.activeTurnId ?? null;
              if (activeTurnId === null || thread.session?.status !== "running") {
                return yield* fail("thread-unavailable", "The target thread has no running turn.");
              }
              if (plan.turnId !== undefined && plan.turnId !== activeTurnId) {
                return yield* fail("thread-stale", "The requested turn is no longer active.");
              }
            }
            return agentControlTargetSnapshotOf(thread);
          }),
        )
        .pipe(
          Effect.mapError((error) =>
            error._tag === "NodeLinkRpcError"
              ? new AgentControlPlanValidationError({
                  reason: "node-unavailable",
                  detail: `${node.label} could not be reached: ${error.message}`,
                })
              : error,
          ),
        );
    });
