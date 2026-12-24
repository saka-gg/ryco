import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  composeOutgoingPrompt,
} from "@ryco/client-runtime/state/composer";
import {
  FOLLOW_UP_ON_ITS_WAY_REASON,
  buildFollowUpQueueMoveCommand,
  buildFollowUpQueuePauseCommand,
  buildFollowUpQueueRemoveCommand,
  buildFollowUpQueueResumeCommand,
  buildFollowUpQueueRetryCommand,
  buildFollowUpQueueSteerCommand,
  buildQueuedMessageSteerCommand,
  followUpQueueEditOf,
  followUpQueueRowOnItsWayReason,
  withoutFollowUpQueueEditAttachment,
  type FollowUpQueueCommand,
  type FollowUpQueueRow,
  type QueuedMessageSteerAttempt,
} from "@ryco/client-runtime/state/message-queue";
import { MessageId } from "@ryco/contracts/base-schemas";
import { DEFAULT_AGENT_TOKEN_MODE } from "@ryco/contracts/orchestration";
import type { CommandId, ScopedThreadRef, ThreadId } from "@ryco/contracts";

import type { ChatFacts, ComposerServices } from "./chatFacts.ts";
import { buildDispatchAttachments } from "./delivery/dispatchAttachments.ts";
import { errorMessage } from "./errorMessage.ts";
import {
  SERVER_QUEUE_EDIT_IN_PROGRESS,
  queuedMessageEditUnavailableReason,
  queuedRowEditUnavailableReason,
} from "./model/threadComposerModel.ts";
import type { QueuedThreadMessage } from "./model/threadOutboxModel.ts";

export interface QueueCommandBase {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly createdAt: string;
}

const NO_LONGER_QUEUED = "This message is no longer queued.";

const serverEntry = (chat: ChatFacts, id: string) =>
  chat.serverQueue?.entries.find((entry) => entry.messageId === id);

const localMessage = (chat: ChatFacts, id: string) =>
  chat.outboxMessages.find((message) => message.messageId === id);

/** Whether a queued message can join the running turn now, with the modes it was queued with. */
function queuedSteerEligibility(chat: ChatFacts, row: FollowUpQueueRow) {
  const refuse = (reason: string) => ({ allowed: false as const, reason });
  const onItsWay = followUpQueueRowOnItsWayReason(row);
  if (onItsWay !== null || row.source === "pending") {
    return refuse(onItsWay ?? FOLLOW_UP_ON_ITS_WAY_REASON);
  }
  if (row.source === "local") {
    const message = localMessage(chat, row.id);
    return message ? chat.steerEligibility(message) : refuse(NO_LONGER_QUEUED);
  }
  if (row.status === "failed") return refuse("Retry this message before steering it.");
  const entry = serverEntry(chat, row.id);
  if (!entry) return refuse(NO_LONGER_QUEUED);
  return chat.steerEligibility({
    modelSelection: entry.modelSelection,
    runtimeMode: entry.runtimeMode,
    interactionMode: entry.interactionMode,
    tokenMode: entry.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
  });
}

export type QueueRowRetry = "retry" | "review" | "send-again";

/** What one row of the queue offers, and why not. */
export function queueRowOffers(chat: ChatFacts, row: FollowUpQueueRow) {
  const local = row.source === "local" ? localMessage(chat, row.id) : undefined;
  const editing = chat.edit.active?.messageId === row.id;
  const moves =
    row.source === "server" && chat.edit.active === null
      ? chat.queue.rows.filter((other) => other.source === "server")
      : [];
  const index = moves.findIndex((other) => other.id === row.id);
  const steer = queuedSteerEligibility(chat, row);
  const retry: QueueRowRetry | null = local?.resumeReviewError
    ? "review"
    : local?.uncertainSteerError
      ? "send-again"
      : row.source === "server" && row.status === "failed"
        ? "retry"
        : null;
  return {
    editing,
    problem:
      local?.resumeReviewError ??
      local?.uncertainSteerError ??
      (row.source === "server" && row.status === "failed"
        ? (row.failureDetail ?? "This message was not sent. Retry or remove it.")
        : null),
    retry,
    steerUnavailable: steer.allowed ? null : steer.reason,
    editUnavailable: queuedRowEditUnavailableReason(row, {
      serverQueueEditActive: chat.edit.active !== null,
      composerAttachmentCount: attachmentCountOf(chat),
    }),
    canMoveUp: index > 0,
    canMoveDown: index !== -1 && index < moves.length - 1,
    canRemove: followUpQueueRowOnItsWayReason(row) === null && !editing,
  };
}

/** Files on their way into the draft count: they would land in the message being edited. */
const attachmentCountOf = ({ draft, session }: ChatFacts) =>
  draft.attachments.length + session.arriving.length;

export type QueueRowAction = "steer" | "edit" | "remove" | "retry" | "move-up" | "move-down";

/** What a person does to messages waiting their turn, on the node's queue or on this phone's. */
export function createQueueActions(
  services: ComposerServices,
  read: (ref: ScopedThreadRef) => ChatFacts,
) {
  const { sessions, outbox, followUps, drain, drafts, uploads, apis, newCommandId } = services;
  const report = (ref: ScopedThreadRef, error: string | null) => sessions.update(ref, { error });

  /** Sends one `thread.queue.*` command; false, with the reason shown, when it did not go through. */
  async function runServerCommand(
    ref: ScopedThreadRef,
    build: (base: QueueCommandBase) => FollowUpQueueCommand | null,
  ): Promise<boolean> {
    if (!drain.readThreadOutboxEnvironment(ref.environmentId).mutationReady) {
      const { block } = read(ref);
      report(
        ref,
        block?.reason === "read-only" ? block.message : "Reconnect to change queued messages.",
      );
      return false;
    }
    const command = build({
      commandId: newCommandId(),
      threadId: ref.threadId,
      createdAt: new Date().toISOString(),
    });
    if (command === null) return false;
    report(ref, null);
    try {
      await followUps.dispatchFollowUpQueueCommand(ref.environmentId, command);
      return true;
    } catch (error) {
      report(ref, errorMessage(error, "The node did not take the change."));
      return false;
    }
  }

  function endSteer(ref: ScopedThreadRef, messageId: string, commandId: string): void {
    outbox.clearThreadOutboxSteering(messageId, commandId);
    sessions.update(ref, ({ steers }) => {
      if (steers.get(messageId)?.commandId !== commandId) return {};
      const next = new Map(steers);
      next.delete(messageId);
      return { steers: next };
    });
  }

  /** Puts a message this phone still holds into the running turn. */
  async function steerLocal(ref: ScopedThreadRef, message: QueuedThreadMessage): Promise<boolean> {
    const chat = read(ref);
    const { messageId } = message;
    if (chat.session.steers.has(messageId)) return true;
    const eligibility =
      outbox.getThreadOutboxMovingMessageId(chat.key) === messageId
        ? { allowed: false as const, reason: FOLLOW_UP_ON_ITS_WAY_REASON }
        : chat.steerEligibility(message);
    if (!eligibility.allowed) {
      report(ref, eligibility.reason);
      return false;
    }
    const { expectedTurnId } = eligibility;
    const commandId = newCommandId();
    const attempt: QueuedMessageSteerAttempt = {
      commandId,
      expectedTurnId,
      startedAt: new Date().toISOString(),
      explicit: true,
    };
    // Marked before anything is awaited, so the outbox never also sends it as a turn of its own.
    outbox.markThreadOutboxSteering(messageId, attempt);
    sessions.update(ref, ({ steers }) => ({
      error: null,
      steers: new Map(steers).set(messageId, attempt),
    }));
    try {
      await apis.ensure(ref.environmentId).orchestration.dispatchCommand(
        buildQueuedMessageSteerCommand({
          commandId,
          threadId: ref.threadId,
          expectedTurnId,
          messageId,
          text: composeOutgoingPrompt({ prompt: message.text }) || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
          attachments: buildDispatchAttachments(message.attachments),
          createdAt: message.createdAt,
          requestedAt: new Date().toISOString(),
        }),
      );
      return true;
    } catch (error) {
      endSteer(ref, messageId, commandId);
      report(ref, errorMessage(error, "The steer request failed."));
      return false;
    }
  }

  async function steerServer(
    ref: ScopedThreadRef,
    messageId: MessageId,
    eligibility: ReturnType<ChatFacts["steerEligibility"]>,
  ): Promise<boolean> {
    if (!eligibility.allowed) {
      report(ref, eligibility.reason);
      return false;
    }
    const { expectedTurnId } = eligibility;
    return runServerCommand(ref, (base) =>
      buildFollowUpQueueSteerCommand({ ...base, messageId, expectedTurnId }),
    );
  }

  function edit(chat: ChatFacts, row: FollowUpQueueRow): boolean {
    const { ref, key } = chat;
    const composerHasContent = chat.draft.text.trim().length > 0 || attachmentCountOf(chat) > 0;
    if (row.source === "server") {
      const entry = serverEntry(chat, row.id);
      const reason =
        chat.edit.active !== null
          ? SERVER_QUEUE_EDIT_IN_PROGRESS
          : entry === undefined
            ? NO_LONGER_QUEUED
            : queuedMessageEditUnavailableReason({
                moving: false,
                steering: row.status === "steering",
                composerHasContent,
              });
      if (entry === undefined || reason !== null) {
        report(ref, reason);
        return false;
      }
      sessions.update(ref, { queueEdit: followUpQueueEditOf(key, entry), error: null });
      drafts.replaceText(key, () => entry.text);
      return true;
    }
    const message = localMessage(chat, row.id);
    const reason = message
      ? queuedMessageEditUnavailableReason({
          moving: outbox.getThreadOutboxMovingMessageId(key) === row.id,
          steering: chat.session.steers.has(row.id),
          composerHasContent,
        })
      : NO_LONGER_QUEUED;
    if (!message || reason !== null) {
      report(ref, reason);
      return false;
    }
    outbox.removeThreadOutboxMessage(message.messageId);
    report(ref, null);
    drafts.replaceText(key, () => message.text);
    drafts.setAttachments(key, () => message.attachments);
    for (const attachment of message.attachments) uploads.add(ref, attachment);
    return true;
  }

  async function run(ref: ScopedThreadRef, id: string, action: QueueRowAction): Promise<boolean> {
    const chat = read(ref);
    const row = chat.queue.rows.find((candidate) => candidate.id === id);
    if (!row) {
      report(ref, NO_LONGER_QUEUED);
      return false;
    }
    const messageId = MessageId.make(id);
    const offers = queueRowOffers(chat, row);
    switch (action) {
      case "steer": {
        const message = row.source === "local" ? localMessage(chat, id) : undefined;
        return message
          ? steerLocal(ref, message)
          : steerServer(ref, messageId, queuedSteerEligibility(chat, row));
      }
      case "edit":
        return edit(chat, row);
      case "remove": {
        if (!offers.canRemove) return false;
        if (row.source === "server") {
          return runServerCommand(ref, (base) =>
            buildFollowUpQueueRemoveCommand({ ...base, messageIds: [messageId] }),
          );
        }
        outbox.removeThreadOutboxMessage(id);
        const attempt = chat.session.steers.get(id);
        if (attempt) endSteer(ref, id, attempt.commandId);
        return true;
      }
      case "retry":
        if (offers.retry === "retry") {
          return runServerCommand(ref, (base) =>
            buildFollowUpQueueRetryCommand({ ...base, messageId }),
          );
        }
        if (offers.retry === null) return false;
        if (offers.retry === "review") outbox.retryThreadOutboxReview(id);
        else outbox.retryThreadOutboxMessage(id);
        drain.runOutboxDrain();
        return true;
      case "move-up":
      case "move-down": {
        const up = action === "move-up";
        if (!(up ? offers.canMoveUp : offers.canMoveDown)) return false;
        return runServerCommand(ref, (base) =>
          buildFollowUpQueueMoveCommand({
            ...base,
            entries: chat.serverQueue?.entries ?? [],
            messageId,
            direction: up ? "up" : "down",
          }),
        );
      }
    }
  }

  return {
    runServerCommand,
    endSteer,
    steerLocal,
    steerServer,
    run,
    setPaused: async (ref: ScopedThreadRef, paused: boolean): Promise<boolean> => {
      const { queue, key } = read(ref);
      if (paused) return runServerCommand(ref, buildFollowUpQueuePauseCommand);
      const { hold } = queue;
      if (hold === null) return false;
      if (queue.holdSource === "server") {
        return runServerCommand(ref, (base) => buildFollowUpQueueResumeCommand({ ...base, hold }));
      }
      outbox.releaseThreadOutboxHold(key);
      drain.runOutboxDrain();
      return true;
    },
    /** Leaves the node's entry as it is and empties the field the edit was written in. */
    cancelEdit: (ref: ScopedThreadRef): boolean => {
      const { edit: view, session, key, draft } = read(ref);
      if (view.active === null || session.savingQueueEdit !== null) return false;
      // Files still being copied were picked for the edit: they must not join the next draft.
      sessions.update(ref, { queueEdit: null, arriving: [], error: null });
      drafts.replaceText(key, () => "");
      drafts.setAttachments(key, () => []);
      uploads.release(draft.attachments);
      return true;
    },
    dropKeptAttachment: (ref: ScopedThreadRef, attachmentId: string): boolean => {
      const { edit: view, session } = read(ref);
      if (view.active === null || session.savingQueueEdit !== null) return false;
      sessions.update(ref, {
        queueEdit: withoutFollowUpQueueEditAttachment(view.active, attachmentId),
      });
      return true;
    },
  };
}

export type QueueActions = ReturnType<typeof createQueueActions>;
