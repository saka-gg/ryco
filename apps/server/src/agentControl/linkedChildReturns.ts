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

import type { NodeLinkRpcClient } from "../nodeLinks/NodeLinksService.ts";
import { isHistoryError, linkedThreadShell } from "./linkedNodeReads.ts";

/** Messages read to find a settled turn's reply. */
const REPLY_WINDOW_MESSAGES = 30;
/**
 * Messages read around the task's first message to find its own turn once a later turn replaced
 * it as the thread's latest: about half of them come after it.
 */
const OWN_TURN_PAGE_MESSAGES = 61;
/** Newest checkpoints read to see how the task's own turn ended. */
const OWN_TURN_CHECKPOINTS = 20;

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
      /** Text is a bounded excerpt or no reply was available; never version it as whole. */
      readonly partial?: true;
      readonly replyId: MessageId | null;
    };

/**
 * What the task's thread says now. Pure over its shell: the first turn is the one that took the
 * initial message. A later turn as the latest (`replaced`) means a follow-up started after it:
 * the task's own turn is then read from the thread's history (`readReplacedTurn`).
 */
export const judgeLinkedChild = (
  shell: OrchestrationThreadShell | null,
  binding: { readonly initialMessageId: MessageId; readonly childTurnId: TurnId | null },
):
  | Exclude<LinkedChildObservation, { readonly kind: "settled" | "advanced" }>
  | { readonly kind: "ended"; readonly state: "completed" | "error"; readonly turnId: TurnId }
  | {
      readonly kind: "replaced";
      /** The task's own turn, when it was bound before the later turn replaced it. */
      readonly turnId: TurnId | null;
      /** The later turn still runs. */
      readonly busy: boolean;
    } => {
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
    return { kind: "replaced", turnId: binding.childTurnId, busy };
  }
  if (turn.state === "running" || busy || shell.hasPendingApprovals || shell.hasPendingUserInput) {
    return { kind: "pending", turnId: turn.turnId };
  }
  if (turn.state === "interrupted") return { kind: "interrupted", turnId: turn.turnId };
  return { kind: "ended", state: turn.state, turnId: turn.turnId };
};

type ReplyText = Pick<Extract<LinkedChildObservation, { kind: "settled" }>, "text" | "partial">;
/** The existing expansion is itself capped: a successful RPC is not proof of a whole reply. */
const expandedText = (client: NodeLinkRpcClient, threadId: ThreadId, messageId: MessageId) =>
  client[ORCHESTRATION_WS_METHODS.getMessageText]({ threadId, messageId }).pipe(
    Effect.map((result): ReplyText =>
      result.messageId !== messageId
        ? { text: "", partial: true as const }
        : result.truncated === false && result.text.length === result.fullLength
          ? { text: result.text }
          : { text: result.text, partial: true as const },
    ),
  );

const replyText = (
  client: NodeLinkRpcClient,
  threadId: ThreadId,
  message:
    | { readonly id: MessageId; readonly text: string; readonly textPreview?: unknown }
    | undefined,
) =>
  message === undefined
    ? Effect.succeed<ReplyText>({ text: "", partial: true })
    : message.textPreview === undefined
      ? Effect.succeed<ReplyText>({ text: message.text })
      : expandedText(client, threadId, message.id).pipe(
          Effect.orElseSucceed(() => ({ text: message.text, partial: true as const })),
        );

/**
 * The task's own turn, once a later turn (a follow-up queued on the target, say) replaced it as
 * the thread's latest before a check saw it end: how it ended and its reply, read from the
 * messages around the task's first message and the thread's checkpoints. None when they do not
 * show it (`advanced` then).
 *
 * The own turn is the bound one, else the turn of the first assistant message after the first
 * message (a thread created over the link starts with it). It ended when the later turn already
 * answered after it, or when it has its checkpoint (written as a turn ends; `error` for a failed
 * turn). Its reply is the turn's last one on the page when the page reaches past the turn, else
 * the one its checkpoint names.
 */
const readReplacedTurn = (
  client: NodeLinkRpcClient,
  record: {
    readonly childThreadId: ThreadId;
    readonly initialMessageId: MessageId;
    readonly childTurnId: TurnId | null;
  },
) =>
  Effect.gen(function* () {
    const threadId = record.childThreadId;
    const page = yield* client[ORCHESTRATION_WS_METHODS.getThreadHistoryPage]({
      threadId,
      collection: "messages",
      mode: { kind: "around", anchorId: record.initialMessageId },
      limit: OWN_TURN_PAGE_MESSAGES,
    });
    if (page.collection !== "messages") return Option.none();
    const anchor = page.items.findIndex((message) => message.id === record.initialMessageId);
    if (anchor < 0) return Option.none();
    const after = page.items.slice(anchor + 1);
    const turnId =
      record.childTurnId ??
      after.find((message) => message.role === "assistant" && message.turnId !== null)?.turnId ??
      null;
    if (turnId === null) return Option.none();
    const ownLast = after.findLastIndex((message) => message.turnId === turnId);
    const pageReachesPastTurn = after
      .slice(ownLast + 1)
      .some((message) => message.turnId !== null && message.turnId !== turnId);
    const window = yield* client[ORCHESTRATION_WS_METHODS.getThreadWindow]({
      threadId,
      limits: { messages: 1, proposedPlans: 1, activities: 1, checkpoints: OWN_TURN_CHECKPOINTS },
    });
    const checkpoint = window.thread.checkpoints.find((entry) => entry.turnId === turnId);
    if (!pageReachesPastTurn && checkpoint === undefined) return Option.none();
    const state: "completed" | "error" = checkpoint?.status === "error" ? "error" : "completed";
    if (pageReachesPastTurn) {
      const reply = selectTurnReplyMessage(page.items, turnId);
      if (reply?.streaming === true) return Option.none();
      const result = yield* replyText(client, threadId, reply);
      return Option.some({ state, turnId, ...result, replyId: reply?.id ?? null });
    }
    const replyId = checkpoint?.assistantMessageId ?? null;
    const result =
      replyId === null
        ? { text: "", partial: true as const }
        : yield* expandedText(client, threadId, replyId);
    return Option.some({ state, turnId, ...result, replyId });
  });

/** Reads the task on the linked node and judges it; a settled turn comes with its reply. */
export const observeLinkedChild = (
  client: NodeLinkRpcClient,
  record: {
    readonly childThreadId: ThreadId;
    readonly initialMessageId: MessageId;
    readonly childTurnId: TurnId | null;
  },
  knownShell?: OrchestrationThreadShell,
) =>
  Effect.gen(function* () {
    const shell = knownShell
      ? Option.some(knownShell)
      : yield* linkedThreadShell(client, record.childThreadId);
    const judged = judgeLinkedChild(Option.getOrNull(shell), record);
    if (judged.kind === "replaced") {
      const own = yield* readReplacedTurn(client, { ...record, childTurnId: judged.turnId }).pipe(
        // A page that no longer reaches the first message, say: the turn cannot be found.
        Effect.catchIf(isHistoryError, () => Effect.succeed(Option.none())),
      );
      if (Option.isSome(own)) {
        return { kind: "settled", ...own.value } satisfies LinkedChildObservation;
      }
      // The later turn may still answer and show where the task's turn ended: read again.
      if (judged.busy) {
        return { kind: "pending", turnId: judged.turnId } satisfies LinkedChildObservation;
      }
      return { kind: "advanced" } satisfies LinkedChildObservation;
    }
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
    const result = yield* replyText(client, record.childThreadId, reply);
    return {
      kind: "settled",
      state: judged.state,
      turnId: judged.turnId,
      ...result,
      replyId: reply?.id ?? null,
    } satisfies LinkedChildObservation;
  });
