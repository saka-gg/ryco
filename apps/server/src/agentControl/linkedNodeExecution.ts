/**
 * Runs an approved thread plan on a linked node (`docs/plans/2026-12-12-linked-nodes.md`): every
 * change is one client command dispatched over the link (`orchestration.dispatchCommand`), built
 * with the apps' own builders, exactly as `ryco thread start --remote` and a connected app send
 * them. Nothing internal-only crosses the link: the target attributes the turns to the link
 * (`TurnOrigin`), and its own policy decides each command.
 *
 * - create: `thread.turn.start` with `bootstrap.createThread` (and `prepareWorktree` for a
 *   worktree thread), so the target creates the thread, its worktree and runs its setup;
 * - send: `thread.queue.add` (the thread's follow-up queue), or `thread.turn.steer` into the
 *   running turn, falling back to the queue when the turn ended first;
 * - interrupt: `thread.turn.interrupt`.
 *
 * Thread, message and command ids derive from the operation, and a step already recorded is not
 * sent again, so a run resumed after a restart (or a lost answer) never creates or sends twice:
 * the target answers a repeated command id from its receipt.
 *
 * Loaded by execution on the first plan that names a node.
 *
 * @module agentControl/linkedNodeExecution
 */
import {
  buildSendTurnBootstrap,
  buildTurnStartCommand,
} from "@ryco/client-runtime/state/composer/sendEngine";
import { buildFollowUpQueueAddCommand } from "@ryco/client-runtime/state/message-queue/serverQueue";
import {
  CommandId,
  MessageId,
  EventId,
  ORCHESTRATION_WS_METHODS,
  ThreadId,
  WS_METHODS,
  type AgentControlLinkedNodeTarget,
  type AgentControlOperationId,
  type AgentControlOperationState,
  type ClientOrchestrationCommand,
  type EffectiveProjectPreferences,
  type OrchestrationThreadShell,
  type TurnId,
} from "@ryco/contracts";
import { extractThreadReferences } from "@ryco/shared/threadMentions";
import {
  turnSteerRejectionActivityId,
  readTurnSteerRejectionActivity,
  TURN_STEER_FAILED_ACTIVITY_KIND,
} from "@ryco/shared/turnSteer";
import { queueEditContent } from "./queueEditContent.ts";
import { threadUpdateCommands } from "./threadUpdateCommands.ts";
import { buildGeneratedWorktreeBranchName } from "@ryco/shared/git";
import { Duration, Effect, Option } from "effect";

import type { NodeLinkRpcClient, NodeLinksShape } from "../nodeLinks/NodeLinksService.ts";
import { resolveProjectPreferences } from "../project/projectPreferences.ts";
import { describeLinkedNodeFailure, linkedShell, linkedThreadShell } from "./linkedNodeReads.ts";
import { LINKED_THREAD_STARTED_STEP_PREFIX, type LinkedNodePlan } from "./linkedNodes.ts";
import {
  linkedProjectProblem,
  linkedTargetThreadProblem,
  type LinkedNodeOrigin,
  type LinkedTargetProblem,
} from "./linkedNodeValidation.ts";

/** How long a steer or an interrupt is followed on the target before the operation gives up. */
export const LINKED_NODE_SETTLE_TIMEOUT_MS = 60_000;
const LINKED_NODE_POLL_MS = 1_000;

const idPart = (operationId: AgentControlOperationId) =>
  operationId.replaceAll(/[^a-zA-Z0-9-]/g, "-");

/**
 * Ids of what an operation creates on a linked node. Plain client ids: the target refuses the
 * server-minted message prefixes (`SERVER_MINTED_MESSAGE_ID_PREFIXES`) from a client.
 */
export const linkedNodeIds = {
  command: (operationId: AgentControlOperationId, step: string) =>
    CommandId.make(`linked-node:${operationId}:${step}`),
  thread: (operationId: AgentControlOperationId, index: number) =>
    ThreadId.make(`thread-linked-${idPart(operationId)}-${index + 1}`),
  message: (operationId: AgentControlOperationId, step: string) =>
    MessageId.make(`message-linked-${idPart(operationId)}-${step}`),
  branch: (operationId: AgentControlOperationId, index: number, prefix: string) =>
    buildGeneratedWorktreeBranchName(
      `agent-control-${idPart(operationId).slice(0, 24)}-${index + 1}`,
      prefix,
    ),
};

export interface LinkedNodeExecutionContext {
  readonly operationId: AgentControlOperationId;
  readonly callerThreadId: ThreadId;
  readonly expectedTurnId: TurnId | null | undefined;
  readonly nodeLinks: Pick<NodeLinksShape, "withPeer">;
  /** The operation's durable state as it is now. */
  readonly state: () => AgentControlOperationState;
  readonly checkpoint: (state: AgentControlOperationState) => Effect.Effect<unknown, Error>;
  /** Rechecks the approved plan (the link, the caller) right before each change. */
  readonly revalidate: Effect.Effect<void, Error>;
  /**
   * The calling chat's ceilings, as the plan recorded them. The target thread or project read
   * right before each command is checked against them as at submission, so a target that changed
   * in between (more privileged, out of its worktree, archived) is not acted on.
   */
  readonly origin: LinkedNodeOrigin;
  /**
   * Records a delegated task's completion return before its first message goes out, so even an
   * immediate completion finds its row. Called once per `returnToOrigin` entry.
   */
  readonly recordReturn: (input: {
    readonly index: number;
    readonly childThreadId: ThreadId;
    readonly initialMessageId: MessageId;
    readonly createdAt: string;
  }) => Effect.Effect<void, Error>;
}

/** A failure of any kind as the `Error` execution reports (its message is what the agent reads). */
export const asLinkedNodeError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(describeLinkedNodeFailure(error));

/** Older approvals may not have recorded the intended turn. Never guess it from the live node. */
export class MissingLinkedTurnApprovalError extends Error {
  constructor() {
    super(
      "The linked turn approval has no recorded target. Check the target for prior effects before requesting fresh human approval.",
    );
  }
}

const unique = <T>(items: ReadonlyArray<T>): Array<T> => [...new Set(items)];

export const runLinkedNodeAction = (
  ctx: LinkedNodeExecutionContext,
  plan: LinkedNodePlan & { readonly node: AgentControlLinkedNodeTarget },
) => {
  const node = plan.node;
  const label = node.label;

  const done = (step: string) => ctx.state().completedSteps.includes(step);

  // Reject legacy unbound approvals before touching a peer, including after a restart.
  // An explicitly observed idle steer (null) is different from absent evidence (undefined).
  if (
    (plan.kind === "sendMessage" &&
      plan.delivery === "steer" &&
      ctx.expectedTurnId === undefined) ||
    (plan.kind === "interruptThread" && (plan.turnId ?? ctx.expectedTurnId) == null)
  ) {
    return Effect.fail(new MissingLinkedTurnApprovalError());
  }

  /** Fails with the submission check's own words when the target no longer passes it. */
  const refuse = (problem: LinkedTargetProblem | null) =>
    problem === null
      ? Effect.void
      : Effect.fail(new Error(`The approved target on ${label} changed: ${problem.detail}`));

  /** Sends one command over the link, once per step; the receipt is checkpointed with the step. */
  const dispatch = (client: NodeLinkRpcClient, step: string, command: ClientOrchestrationCommand) =>
    Effect.gen(function* () {
      if (done(step)) return;
      const request =
        command.type === "thread.queue.edit" || command.type === "thread.queue.remove"
          ? client[WS_METHODS.linkedQueueMutation]({ callerThreadId: ctx.callerThreadId, command })
          : client[ORCHESTRATION_WS_METHODS.dispatchCommand](command);
      const result = yield* request.pipe(
        Effect.mapError(
          (error) => new Error(`${label} refused the command: ${describeLinkedNodeFailure(error)}`),
        ),
      );
      const state = ctx.state();
      yield* ctx.checkpoint({
        ...state,
        completedSteps: unique([...state.completedSteps, step]),
        commandReceipts: [
          ...state.commandReceipts,
          { commandId: command.commandId, commandType: command.type, sequence: result.sequence },
        ],
      });
    });

  const readThread = (client: NodeLinkRpcClient, threadId: ThreadId) =>
    linkedThreadShell(client, threadId).pipe(
      Effect.mapError(
        (error) => new Error(`${label} could not be read: ${describeLinkedNodeFailure(error)}`),
      ),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new Error(`The thread is no longer on ${label}.`)),
          onSome: (thread) => Effect.succeed(thread),
        }),
      ),
    );

  /** Re-reads the target thread every second until `settled` accepts it, bounded. */
  const followThread = <A>(
    client: NodeLinkRpcClient,
    threadId: ThreadId,
    settled: (thread: OrchestrationThreadShell) => Effect.Effect<Option.Option<A>, Error>,
    timeoutMessage: string,
  ) =>
    Effect.gen(function* () {
      const deadline = Date.now() + LINKED_NODE_SETTLE_TIMEOUT_MS;
      while (Date.now() < deadline) {
        const outcome = yield* settled(yield* readThread(client, threadId));
        if (Option.isSome(outcome)) return outcome.value;
        yield* Effect.sleep(Duration.millis(LINKED_NODE_POLL_MS));
      }
      return yield* Effect.fail(new Error(timeoutMessage));
    });

  const recordThreads = (threadIds: ReadonlyArray<ThreadId>, note: string) => {
    const state = ctx.state();
    return ctx.checkpoint({
      ...state,
      resources: {
        ...state.resources,
        threadIds: unique([...state.resources.threadIds, ...threadIds]),
      },
      note,
    });
  };

  const createThreads = (
    client: NodeLinkRpcClient,
    createPlan: Extract<LinkedNodePlan, { readonly kind: "createThreads" }>,
  ) =>
    Effect.gen(function* () {
      const threadIds = createPlan.entries.map((_, index) =>
        linkedNodeIds.thread(ctx.operationId, index),
      );
      yield* recordThreads(
        threadIds,
        `Started on ${label}: read them with node "${node.environmentId}" (ryco_read_thread, ryco_wait_threads).`,
      );
      const settings = yield* client[WS_METHODS.serverGetSettings]({}).pipe(
        Effect.mapError(asLinkedNodeError),
      );
      const shell = yield* linkedShell(client, { threads: false, archived: false }).pipe(
        Effect.mapError(asLinkedNodeError),
      );
      for (const [index, entry] of createPlan.entries.entries()) {
        const step = `${LINKED_THREAD_STARTED_STEP_PREFIX}${index}`;
        if (done(step)) continue;
        const project = shell.projects.find((candidate) => candidate.id === entry.projectId);
        if (project === undefined) {
          return yield* Effect.fail(new Error(`Project ${entry.projectId} is not on ${label}.`));
        }
        yield* refuse(linkedProjectProblem(project, entry));
        const preferences = yield* client[WS_METHODS.serverGetProjectPreferences]({
          projectId: project.id,
        }).pipe(
          Effect.orElseSucceed((): EffectiveProjectPreferences =>
            resolveProjectPreferences({ settings, project }),
          ),
        );
        const threadId = threadIds[index]!;
        const messageId = linkedNodeIds.message(ctx.operationId, `create-${index}`);
        const createdAt = new Date().toISOString();
        const tokenMode = entry.tokenMode ?? settings.defaultAgentTokenMode;
        const worktree = entry.envMode === "worktree";
        yield* ctx.revalidate.pipe(Effect.mapError(asLinkedNodeError));
        if (entry.returnToOrigin === true) {
          yield* ctx
            .recordReturn({
              index,
              childThreadId: threadId,
              initialMessageId: messageId,
              createdAt,
            })
            .pipe(Effect.mapError(asLinkedNodeError));
        }
        const command = buildTurnStartCommand({
          commandId: linkedNodeIds.command(ctx.operationId, `turn-start-${index}`),
          threadId,
          messageId,
          text: entry.prompt,
          attachments: [],
          modelSelection: entry.modelSelection,
          titleSeed: entry.title,
          runtimeMode: entry.runtimeMode,
          interactionMode: "default",
          tokenMode,
          bootstrap: buildSendTurnBootstrap({
            isLocalDraftThread: true,
            ...(worktree ? { requireWorktree: true } : {}),
            baseBranchForWorktree: worktree ? (entry.baseRef ?? "HEAD") : null,
            shouldMaterializeLegacyBranchWorktree: false,
            worktreeBranchName: worktree
              ? linkedNodeIds.branch(ctx.operationId, index, preferences.worktreeBranchPrefix.value)
              : null,
            worktreeBranchPrefix: preferences.worktreeBranchPrefix.value,
            projectId: project.id,
            projectCwd: project.workspaceRoot,
            title: entry.title,
            threadCreateModelSelection: entry.modelSelection,
            runtimeMode: entry.runtimeMode,
            interactionMode: "default",
            tokenMode,
            activeThreadBranch: null,
            worktreePath: null,
            threadCreatedAt: createdAt,
          }),
          createdAt,
        });
        // The target records this chat as the one that started the thread.
        yield* dispatch(client, step, { ...command, linkedAgentThreadId: ctx.callerThreadId });
      }
    });

  const sendMessage = (
    client: NodeLinkRpcClient,
    sendPlan: Extract<LinkedNodePlan, { readonly kind: "sendMessage" }>,
  ) =>
    Effect.gen(function* () {
      const threadId = sendPlan.threadId;
      yield* recordThreads([threadId], `Sent to a thread on ${label}.`);
      const messageId = linkedNodeIds.message(ctx.operationId, "send");
      const target = yield* readThread(client, threadId);
      let delivery: NonNullable<AgentControlOperationState["delivery"]> = "queued";
      const activeTurnId: TurnId | null =
        target.session?.status === "running" ? (target.session.activeTurnId ?? null) : null;
      if (done("linked-follow-up-queued")) {
        yield* ctx.checkpoint({
          ...ctx.state(),
          delivery: sendPlan.delivery === "steer" ? "queued-after-steer-fallback" : "queued",
        });
        return;
      }
      if (sendPlan.delivery === "steer") {
        // An approval belongs to the turn we observed at submission. A resumed operation
        // follows the first dispatch even if another turn is now active.
        const expected = ctx.expectedTurnId ?? null;
        if (!done("linked-turn-steer-requested")) {
          if (expected !== null && activeTurnId !== expected)
            return yield* Effect.fail(
              new Error("The approved steer target changed before dispatch."),
            );
          if (expected !== null) {
            yield* refuse(linkedTargetThreadProblem(target, ctx.origin));
            yield* ctx.revalidate;
            yield* dispatch(client, "linked-turn-steer-requested", {
              type: "thread.turn.steer",
              linkedAgentThreadId: ctx.callerThreadId,
              commandId: linkedNodeIds.command(ctx.operationId, "turn-steer"),
              threadId,
              expectedTurnId: expected,
              message: { messageId, role: "user", text: sendPlan.text, attachments: [] },
              createdAt: new Date().toISOString(),
              requestedAt: new Date().toISOString(),
            });
          }
        }
        delivery = "queued-after-steer-fallback";
        if (done("linked-turn-steer-requested")) {
          // Look up the exact durable outcome. A turn boundary or a busy transcript is
          // not evidence of rejection, and uncertain delivery must never be retried.
          const activityId = EventId.make(
            turnSteerRejectionActivityId(linkedNodeIds.command(ctx.operationId, "turn-steer")),
          );
          const deadline = Date.now() + LINKED_NODE_SETTLE_TIMEOUT_MS;
          while (true) {
            const accepted = yield* client[ORCHESTRATION_WS_METHODS.getMessageText]({
              threadId,
              messageId,
            }).pipe(
              Effect.as(true),
              Effect.catchIf(
                (error) => "reason" in error && error.reason === "not-found",
                () => Effect.succeed(false),
              ),
              Effect.mapError(asLinkedNodeError),
            );
            if (accepted) {
              delivery = "steered";
              break;
            }
            const rejected = yield* client[ORCHESTRATION_WS_METHODS.getActivityPayload]({
              threadId,
              activityId,
            }).pipe(
              Effect.map(({ payload }) =>
                readTurnSteerRejectionActivity({ kind: TURN_STEER_FAILED_ACTIVITY_KIND, payload }),
              ),
              Effect.catchIf(
                (error) => "reason" in error && error.reason === "not-found",
                () => Effect.succeed(null),
              ),
              Effect.mapError(asLinkedNodeError),
            );
            if (rejected?.messageId === messageId) {
              if (rejected.deliveryUncertain)
                return yield* Effect.fail(
                  new Error("Steer delivery is uncertain. Check the target before retrying."),
                );
              break;
            }
            if (Date.now() >= deadline)
              return yield* Effect.fail(new Error("Timed out waiting for the steer to settle."));
            yield* Effect.sleep(Duration.millis(LINKED_NODE_POLL_MS));
          }
        }
      }
      if (delivery !== "steered") {
        yield* ctx.revalidate.pipe(Effect.mapError(asLinkedNodeError));
        const current = yield* readThread(client, threadId);
        if (!done("linked-follow-up-queued")) {
          yield* refuse(linkedTargetThreadProblem(current, ctx.origin));
        }
        yield* dispatch(client, "linked-follow-up-queued", {
          linkedAgentThreadId: ctx.callerThreadId,
          ...buildFollowUpQueueAddCommand({
            commandId: linkedNodeIds.command(ctx.operationId, "follow-up-queue"),
            threadId,
            // A steer that fell back keeps its message id: the target never held it.
            messageId,
            content: {
              text: sendPlan.text,
              attachments: [],
              modelSelection: current.modelSelection,
              runtimeMode: current.runtimeMode,
              interactionMode: current.interactionMode,
              tokenMode: current.tokenMode,
            },
            createdAt: new Date().toISOString(),
          }),
        });
      }
      yield* ctx.checkpoint({ ...ctx.state(), delivery });
    });

  const interruptThread = (
    client: NodeLinkRpcClient,
    interruptPlan: Extract<LinkedNodePlan, { readonly kind: "interruptThread" }>,
  ) =>
    Effect.gen(function* () {
      const threadId = interruptPlan.threadId;
      yield* recordThreads([threadId], `Interrupted a thread on ${label}.`);
      const target = yield* readThread(client, threadId);
      const requestedTurnId = interruptPlan.turnId ?? ctx.expectedTurnId ?? null;
      const requested = done("linked-turn-interrupt-requested");
      if (
        !requested &&
        (requestedTurnId === null ||
          target.session?.status !== "running" ||
          target.session.activeTurnId !== requestedTurnId)
      ) {
        return yield* Effect.fail(
          new Error("The approved interrupt target changed before dispatch."),
        );
      }
      if (!requested) yield* refuse(linkedTargetThreadProblem(target, ctx.origin));
      yield* ctx.revalidate.pipe(Effect.mapError(asLinkedNodeError));
      yield* dispatch(client, "linked-turn-interrupt-requested", {
        type: "thread.turn.interrupt",
        commandId: linkedNodeIds.command(ctx.operationId, "turn-interrupt"),
        threadId,
        ...(requestedTurnId === null ? {} : { turnId: requestedTurnId }),
        createdAt: new Date().toISOString(),
      });
      const settled = yield* followThread(
        client,
        threadId,
        (thread) =>
          Effect.succeed(
            thread.session?.status !== "running" ||
              (thread.session.activeTurnId ?? null) !== requestedTurnId
              ? Option.some(thread)
              : Option.none(),
          ),
        "Timed out waiting for the interrupt to settle.",
      );
      yield* ctx.checkpoint({
        ...ctx.state(),
        interrupt: {
          requestedTurnId,
          settledStatus: settled.session?.status ?? "idle",
          settledActiveTurnId: settled.session?.activeTurnId ?? null,
        },
      });
    });

  const updateThread = (
    client: NodeLinkRpcClient,
    update: Extract<LinkedNodePlan, { kind: "updateThread" }>,
  ) =>
    Effect.gen(function* () {
      const thread = yield* readThread(client, update.threadId);
      yield* refuse(linkedTargetThreadProblem(thread, ctx.origin, update));
      yield* recordThreads([thread.id], `Update thread on ${label}.`);
      for (const { step, command } of threadUpdateCommands(
        update,
        (step) => linkedNodeIds.command(ctx.operationId, step),
        thread.archivedAt !== null,
      )) {
        if (done(step)) continue;
        yield* ctx.revalidate;
        yield* refuse(
          linkedTargetThreadProblem(yield* readThread(client, thread.id), ctx.origin, update),
        );
        yield* dispatch(client, step, command);
      }
    });

  const changeQueue = (
    client: NodeLinkRpcClient,
    { threadId, change }: Extract<LinkedNodePlan, { kind: "linkedQueueChange" }>,
  ) =>
    Effect.gen(function* () {
      const step = "linked-queue-" + change.kind;
      if (done(step)) return;
      yield* recordThreads([threadId], `Change queue on ${label}.`);
      const base = {
        commandId: linkedNodeIds.command(ctx.operationId, step),
        threadId,
        createdAt: new Date().toISOString(),
      };
      yield* ctx.revalidate;
      yield* refuse(linkedTargetThreadProblem(yield* readThread(client, threadId), ctx.origin));
      if (change.kind === "remove") {
        yield* dispatch(client, step, {
          ...base,
          type: "thread.queue.remove",
          messageIds: change.messageIds,
        });
        return;
      }
      const window = yield* client[ORCHESTRATION_WS_METHODS.getThreadWindow]({
        threadId,
        limits: { messages: 1, activities: 1, checkpoints: 1, proposedPlans: 1 },
      }).pipe(Effect.mapError(asLinkedNodeError));
      const entry = window.thread.followUpQueue?.entries.find(
        (row) => row.messageId === change.messageId,
      );
      if (
        !entry ||
        entry.queuedByLinkId !== node.linkId ||
        entry.queuedBy !== ctx.callerThreadId ||
        entry.author !== "agent" ||
        entry.status === "steering"
      )
        return yield* Effect.fail(
          new Error("Only this chat's unsent, unmodified follow-ups can be edited."),
        );
      if (entry.revision === change.expectedRevision + 1 && entry.text === change.text) return;
      if (entry.revision !== change.expectedRevision)
        return yield* Effect.fail(new Error("The follow-up changed. List the queue again."));
      yield* dispatch(client, step, {
        ...base,
        type: "thread.queue.edit",
        ...queueEditContent(entry, change.text, threadId, extractThreadReferences),
      });
    });

  return ctx.nodeLinks
    .withPeer(node.linkId, (client) => {
      switch (plan.kind) {
        case "createThreads":
          return createThreads(client, plan);
        case "sendMessage":
          return sendMessage(client, plan);
        case "updateThread":
          return updateThread(client, plan);
        case "linkedQueueChange":
          return changeQueue(client, plan);
        case "interruptThread":
          return interruptThread(client, plan);
      }
    })
    .pipe(
      Effect.mapError((error) =>
        "_tag" in error && error._tag === "NodeLinkRpcError"
          ? new Error(`${label} could not be reached: ${error.message}`)
          : error,
      ),
    );
};
