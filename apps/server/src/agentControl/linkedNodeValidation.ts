/**
 * What the Agent Control validator checks for a thread plan on a linked node
 * (`docs/plans/2026-12-12-linked-nodes.md`). The caller's own turn is checked here as for any
 * plan; the target's state is read over the link, never from this node's snapshot.
 *
 * At submission the link, the caller's ceilings and the target's projects and threads are
 * checked. At execution only the link and the ceilings are: execution reads the target state it
 * acts on itself, right before it acts (`linkedNodeExecution.ts`).
 *
 * @module agentControl/linkedNodeValidation
 */
import type { AgentControlLinkedNodeTarget, RuntimeMode, ThreadId } from "@ryco/contracts";
import { isChatProject } from "@ryco/shared/projectKind";
import { Effect, Option } from "effect";

import type { NodeLinksShape } from "../nodeLinks/NodeLinks.ts";
import { runtimeModePrivilegeRank } from "../orchestration/serverWake.ts";
import { AgentControlPlanValidationError } from "./Errors.ts";
import { describeLinkedNodeFailure, linkedShell, linkedThreadShell } from "./linkedNodeReads.ts";
import { linkedNodeTargetProblem, type LinkedNodePlan } from "./linkedNodes.ts";

const fail = (reason: AgentControlPlanValidationError["reason"], detail: string) =>
  Effect.fail(new AgentControlPlanValidationError({ reason, detail }));

export type LinkedNodeValidation = (
  plan: LinkedNodePlan & { readonly node: AgentControlLinkedNodeTarget },
  origin: { readonly runtimeMode: RuntimeMode; readonly envMode: "local" | "worktree" },
  phase: "submission" | "execution",
) => Effect.Effect<void, AgentControlPlanValidationError>;

const outranks = (requested: RuntimeMode, origin: RuntimeMode) =>
  runtimeModePrivilegeRank[requested] > runtimeModePrivilegeRank[origin];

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
      yield* nodeLinks
        .withPeer(node.linkId, (client) =>
          Effect.gen(function* () {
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
                if (isChatProject(project) && entry.envMode !== "local") {
                  return yield* fail(
                    "invalid-plan",
                    "A chat without a project runs in its own folder and cannot use a worktree.",
                  );
                }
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
            if (outranks(thread.runtimeMode, origin.runtimeMode)) {
              return yield* fail(
                "privilege-escalation",
                "The target thread has a more privileged runtime mode than the caller.",
              );
            }
            if (origin.envMode === "worktree" && thread.worktreeId == null) {
              return yield* fail(
                "worktree-escalation",
                "A worktree-isolated caller cannot target a shared local checkout.",
              );
            }
            if (thread.archivedAt !== null) {
              return yield* fail("thread-unavailable", "The target thread is archived.");
            }
            if (plan.kind === "interruptThread") {
              const activeTurnId = thread.session?.activeTurnId ?? null;
              if (activeTurnId === null || thread.session?.status !== "running") {
                return yield* fail("thread-unavailable", "The target thread has no running turn.");
              }
              if (plan.turnId !== undefined && plan.turnId !== activeTurnId) {
                return yield* fail("thread-stale", "The requested turn is no longer active.");
              }
            }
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
