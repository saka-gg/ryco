/**
 * Following a delegated task that runs on a linked node (`returnToOrigin` across nodes,
 * `docs/plans/2026-12-12-linked-nodes.md`). Its turns never reach this node's ingestion, so the
 * completion-return worker reads the task over the link on each check of its row
 * (`CompletionReturnDelivery.ts`) and hands the same facts a local task produces to the usual
 * capture: settled with its output, or why it ended without one. The row in the ledger is the
 * watch, so a restart of either node resumes it.
 *
 * @module agentControl/linkedChildReturns
 */
import {
  ORCHESTRATION_WS_METHODS,
  type MessageId,
  type OrchestrationThreadShell,
  type ThreadId,
  type TurnId,
} from "@ryco/contracts";
import { selectTurnReplyMessage } from "@ryco/shared/turnReply";
import { Effect, Option } from "effect";

import type { NodeLinkRpcClient } from "../nodeLinks/NodeLinks.ts";
import { linkedThreadShell } from "./linkedNodeReads.ts";

/** How often a waiting task on a linked node is read (each read is one or two RPCs). */
export const LINKED_CHILD_CHECK_INTERVAL_MS = 5_000;
/** Messages read to find a settled turn's reply. */
const REPLY_WINDOW_MESSAGES = 30;

export type LinkedChildObservation =
  /** Still working, or not started yet. `turnId`: its first turn, once the target bound it. */
  | { readonly kind: "pending"; readonly turnId: TurnId | null }
  | { readonly kind: "archived" }
  | { readonly kind: "advanced" }
  | { readonly kind: "start-failed" }
  | { readonly kind: "interrupted"; readonly turnId: TurnId }
  | {
      readonly kind: "settled";
      readonly state: "completed" | "error";
      readonly turnId: TurnId;
      readonly text: string;
    };

/**
 * What the task's thread says now. Pure over its shell: the first turn is the one that took the
 * initial message; a later turn first means someone else's follow-up came before its result.
 */
export const judgeLinkedChild = (
  shell: OrchestrationThreadShell | null,
  binding: { readonly initialMessageId: MessageId; readonly childTurnId: TurnId | null },
):
  | Exclude<LinkedChildObservation, { readonly kind: "settled" }>
  | { readonly kind: "ended"; readonly state: "completed" | "error"; readonly turnId: TurnId } => {
  if (shell === null || shell.archivedAt !== null) return { kind: "archived" };
  const turn = shell.latestTurn;
  const busy =
    shell.session?.status === "running" ||
    shell.session?.status === "starting" ||
    Boolean(shell.backgroundLiveness);
  if (turn === null || turn === undefined) {
    return !busy && shell.session?.status === "error"
      ? { kind: "start-failed" }
      : { kind: "pending", turnId: null };
  }
  const own =
    binding.childTurnId !== null
      ? turn.turnId === binding.childTurnId
      : turn.userMessageId === binding.initialMessageId;
  if (!own) {
    // A target that does not report a turn's message binds its only turn.
    if (binding.childTurnId === null && turn.userMessageId === undefined) {
      return judgeLinkedChild(shell, { ...binding, childTurnId: turn.turnId });
    }
    return binding.childTurnId === null && busy
      ? { kind: "pending", turnId: null }
      : { kind: "advanced" };
  }
  if (turn.state === "running" || busy || shell.hasPendingApprovals || shell.hasPendingUserInput) {
    return { kind: "pending", turnId: turn.turnId };
  }
  if (turn.state === "interrupted") return { kind: "interrupted", turnId: turn.turnId };
  return { kind: "ended", state: turn.state, turnId: turn.turnId };
};

/** Reads the task on the linked node and judges it; a settled turn comes with its reply. */
export const observeLinkedChild = (
  client: NodeLinkRpcClient,
  record: {
    readonly childThreadId: ThreadId;
    readonly initialMessageId: MessageId;
    readonly childTurnId: TurnId | null;
  },
) =>
  Effect.gen(function* () {
    const shell = yield* linkedThreadShell(client, record.childThreadId);
    const judged = judgeLinkedChild(Option.getOrNull(shell), record);
    if (judged.kind !== "ended") return judged satisfies LinkedChildObservation;
    const window = yield* client[ORCHESTRATION_WS_METHODS.getThreadWindow]({
      threadId: record.childThreadId,
      limits: { messages: REPLY_WINDOW_MESSAGES, proposedPlans: 1, activities: 1, checkpoints: 1 },
    });
    const reply = selectTurnReplyMessage(window.thread.messages, judged.turnId);
    // Its reply is still being written: read again on the next check.
    if (reply?.streaming === true) {
      return { kind: "pending", turnId: judged.turnId } satisfies LinkedChildObservation;
    }
    const text =
      reply === undefined
        ? ""
        : reply.textPreview === undefined
          ? reply.text
          : yield* client[ORCHESTRATION_WS_METHODS.getMessageText]({
              threadId: record.childThreadId,
              messageId: reply.id,
            }).pipe(
              Effect.map((whole) => whole.text),
              Effect.orElseSucceed(() => reply.text),
            );
    return {
      kind: "settled",
      state: judged.state,
      turnId: judged.turnId,
      text,
    } satisfies LinkedChildObservation;
  });
