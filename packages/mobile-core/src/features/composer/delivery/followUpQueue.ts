import { scopeThreadRef, scopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  composeOutgoingPrompt,
} from "@ryco/client-runtime/state/composer";
import {
  addFollowUpToServerQueue,
  buildFollowUpQueueAddCommand,
  createFollowUpQueuePendingStore,
  selectServerFollowUpQueueSupported,
  selectThreadFollowUpQueue,
  type FollowUpQueueAddOutcome,
  type FollowUpQueueCommand,
  type FollowUpQueueEntryContent,
  type QueueHold,
} from "@ryco/client-runtime/state/message-queue";
import { useStore } from "@ryco/client-runtime/state/threads";
import type {
  CommandId,
  EnvironmentApi,
  EnvironmentId,
  MessageId,
  ScopedThreadRef,
} from "@ryco/contracts";
import { DEFAULT_AGENT_TOKEN_MODE } from "@ryco/contracts/orchestration";

import type { KVService } from "@ryco/client-runtime/platform";
import { readEnvironmentServerConfig } from "@ryco/client-runtime/rpc";
import { buildDispatchAttachments } from "./dispatchAttachments.ts";
import {
  queuedThreadMessageFollowUpFailure,
  summarizeQueuedThreadMessage,
  type QueuedThreadMessage,
} from "../model/threadOutboxModel.ts";

// The node's follow-up queue (`capabilities.serverFollowUpQueue`, design §3.6–§3.7) on mobile.
// The policy, commands and view model are client-runtime's (`state/message-queue/serverQueue`),
// shared with web; this binds them to the app's connection, storage and outbox messages.

/**
 * Whether the node behind `environmentId` keeps follow-up queues itself, from its own last known
 * config. False while unknown: the outbox serves until the node says otherwise.
 */
export function readServerFollowUpQueueSupported(environmentId: EnvironmentId): boolean {
  return selectServerFollowUpQueueSupported(readEnvironmentServerConfig(environmentId));
}

/** Whether the thread already has the message: queued on the node, or sent. */
function followUpVisible(ref: ScopedThreadRef, messageId: MessageId): boolean {
  const state = useStore.getState();
  if (
    selectThreadFollowUpQueue(state, ref)?.entries.some((entry) => entry.messageId === messageId)
  ) {
    return true;
  }
  const messages = state.environmentStateById[ref.environmentId]?.messageByThreadId[ref.threadId];
  return messages !== undefined && Object.hasOwn(messages, messageId);
}

const MOVED_QUEUES_STORAGE_KEY = "ryco.threadOutboxMovedToNode.v1";

export interface FollowUpQueueServices {
  readonly kv: KVService;
  /** The node's API; throws while the node has no connection. */
  readonly ensureEnvironmentApi: (environmentId: EnvironmentId) => EnvironmentApi;
  readonly newCommandId: () => CommandId;
  readonly isClaudeResumeReviewEnabled: () => boolean;
  /** Keeps a message whose add got no answer. */
  readonly enqueue: (message: QueuedThreadMessage) => void;
}

export type FollowUpQueue = ReturnType<typeof createFollowUpQueue>;

export function createFollowUpQueue({
  kv,
  ensureEnvironmentApi,
  newCommandId,
  isClaudeResumeReviewEnabled,
  enqueue,
}: FollowUpQueueServices) {
  /** `thread.queue.add`s this device sent, shown as "Queuing…" until their entries arrive. */
  const pendingStore = createFollowUpQueuePendingStore();

  /** The number of this device's adds for the thread that the thread does not show yet. */
  function countPendingFollowUpAdds(threadKey: string): number {
    return pendingStore.getState().pendingByThreadKey[threadKey]?.length ?? 0;
  }

  /** Dispatches a `thread.queue.*` command; rejects with the node's answer. */
  async function dispatchFollowUpQueueCommand(
    environmentId: EnvironmentId,
    command: FollowUpQueueCommand,
  ): Promise<void> {
    await ensureEnvironmentApi(environmentId).orchestration.dispatchCommand(command);
  }

  /**
   * What an outbox message sends as a queued follow-up: composed and attached exactly as the
   * outbox's own turn start sends it.
   */
  async function buildQueuedThreadMessageFollowUpContent(
    message: QueuedThreadMessage,
  ): Promise<FollowUpQueueEntryContent> {
    if (!message.modelSelection || !message.runtimeMode || !message.interactionMode) {
      throw new Error("Queued message is missing composer settings.");
    }
    return {
      text: composeOutgoingPrompt({ prompt: message.text }) || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
      attachments: buildDispatchAttachments(message.attachments),
      modelSelection: message.modelSelection,
      runtimeMode: message.runtimeMode,
      interactionMode: message.interactionMode,
      tokenMode: message.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
      // The node's drain asks this device's question for it: carry the answer.
      skipClaudeResumeReview: !isClaudeResumeReviewEnabled(),
    };
  }

  /**
   * Moves one outbox message to the node's queue under its own message id: a message queued
   * while offline, or one queued before the node kept queues. The thread's hold on this device
   * rides along, and a held message moves as failed, so it waits for Retry there too.
   */
  async function moveQueuedThreadMessageToServer(
    message: QueuedThreadMessage,
    context: { readonly hold: QueueHold | null },
  ): Promise<void> {
    const content = await buildQueuedThreadMessageFollowUpContent(message);
    await dispatchFollowUpQueueCommand(
      message.environmentId,
      buildFollowUpQueueAddCommand({
        commandId: newCommandId(),
        threadId: message.threadId,
        messageId: message.messageId,
        content,
        hold: context.hold,
        failure: queuedThreadMessageFollowUpFailure(message),
        createdAt: message.createdAt,
      }),
    );
  }

  /**
   * Queues a message sent while the thread is busy on the node (`thread.queue.add`), shown as
   * "Queuing…" until its entry arrives. A definite refusal comes back, so the caller can leave the
   * message in the composer. When the reply was lost, the node may have queued it: the message
   * goes to the outbox under the same id, whose move re-adds it, and the node's no-op on a known
   * id keeps one copy.
   */
  async function queueThreadMessageOnServer(
    message: QueuedThreadMessage,
  ): Promise<FollowUpQueueAddOutcome> {
    const ref = scopeThreadRef(message.environmentId, message.threadId);
    let content: FollowUpQueueEntryContent;
    try {
      content = await buildQueuedThreadMessageFollowUpContent(message);
    } catch (error) {
      // Nothing was sent: a file to attach again, or settings that are missing.
      return { kind: "refused", error };
    }
    const outcome = await addFollowUpToServerQueue({
      pendingStore,
      threadKey: scopedThreadKey(ref),
      command: buildFollowUpQueueAddCommand({
        commandId: newCommandId(),
        threadId: message.threadId,
        messageId: message.messageId,
        content,
        createdAt: message.createdAt,
      }),
      summary: summarizeQueuedThreadMessage(message),
      dispatch: (command) => dispatchFollowUpQueueCommand(message.environmentId, command),
      isVisible: () => followUpVisible(ref, message.messageId),
      subscribe: (listener) => useStore.subscribe(listener),
    });
    if (outcome.kind === "unknown") enqueue(message);
    return outcome;
  }

  /**
   * Records on this device that every outbox message for the node moved to its queue. Only
   * informational: the outbox stays the offline intake, and what is left in it drives the move.
   */
  function recordServerQueueMigrated(environmentId: EnvironmentId): void {
    void (async () => {
      const raw = await kv.getItem(MOVED_QUEUES_STORAGE_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      const record: Record<string, string> =
        parsed && typeof parsed === "object" ? { ...(parsed as Record<string, string>) } : {};
      if (record[environmentId] !== undefined) return;
      record[environmentId] = new Date().toISOString();
      await kv.setItem(MOVED_QUEUES_STORAGE_KEY, JSON.stringify(record));
    })().catch(() => {
      // Storage unavailable: the record is informational, and a later move is idempotent.
    });
  }

  return {
    pendingStore,
    countPendingFollowUpAdds,
    dispatchFollowUpQueueCommand,
    buildQueuedThreadMessageFollowUpContent,
    moveQueuedThreadMessageToServer,
    queueThreadMessageOnServer,
    recordServerQueueMigrated,
  };
}
