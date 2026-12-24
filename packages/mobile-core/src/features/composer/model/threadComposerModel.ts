import {
  getAutoRuntimeModeUnavailableReason,
  getProviderInstanceModels,
  getProviderInteractionModeToggle,
  getProviderSupportsAskMode,
} from "@ryco/client-runtime/state/composer";
import {
  FOLLOW_UP_ON_ITS_WAY_REASON,
  followUpQueueRowOnItsWayReason,
  providerSteering,
  resolveQueuedMessageEditUnavailableReason,
  resolveFollowUpQueueEditState,
  resolveQueuedMessageSteerEligibility,
  type FollowUpQueueEdit,
  type FollowUpQueueRow,
} from "@ryco/client-runtime/state/message-queue";
import { type Thread } from "@ryco/client-runtime/state/threads";
import type { ServerProvider } from "@ryco/contracts";
import type { ChatFileUploadRecord } from "@ryco/client-runtime/state/composer";
import { DEFAULT_AGENT_TOKEN_MODE, type ModelSelection } from "@ryco/contracts/orchestration";
import {
  hasRetiredProjectMemory,
  REMOVED_PROJECT_MEMORY_MESSAGE,
} from "@ryco/shared/retiredFeatures";
import { isDraftComposerFileAttachment, type DraftComposerAttachment } from "./draftAttachments.ts";
import {
  isQueuedThreadMessageHeld,
  summarizeQueuedThreadMessage,
  type QueuedThreadMessage,
} from "./threadOutboxModel.ts";
import { listModelPickerEntries, type ModelPickerModel } from "./modelPickerModel.ts";
import { buildSessionPolicyModel } from "./sessionPolicyModel.ts";

/**
 * What the composer decides about a chat it is given: whether a queued message can steer or be
 * edited, which model it may pick, and the rows of this device's own queue.
 */

export const SERVER_QUEUE_EDIT_IN_PROGRESS = "Save or cancel the message you are editing first.";

/** The session's phase as the provider selection policy reads it. */
export function threadSessionPhase(
  status: string | undefined,
): "running" | "connecting" | "ready" | "disconnected" {
  return status === "running"
    ? "running"
    : status === "connecting"
      ? "connecting"
      : status === "ready"
        ? "ready"
        : "disconnected";
}

/** The access and mode pills' model for the thread on the composer's current selection. */
export function threadSessionPolicyModel(input: {
  readonly thread: Pick<Thread, "runtimeMode" | "interactionMode" | "archivedAt">;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly selectedModelSelection: ModelSelection | null;
  readonly threadProviderDriver: ServerProvider["driver"] | null;
}) {
  const { thread, providers, selectedModelSelection, threadProviderDriver } = input;
  return buildSessionPolicyModel({
    runtimeMode: thread.runtimeMode,
    interactionMode: thread.interactionMode,
    interactionModeSupported: threadProviderDriver
      ? getProviderInteractionModeToggle(providers, threadProviderDriver)
      : true,
    askModeSupported: threadProviderDriver
      ? getProviderSupportsAskMode(providers, threadProviderDriver)
      : false,
    autoModeUnavailableReason: selectedModelSelection
      ? getAutoRuntimeModeUnavailableReason(
          getProviderInstanceModels(providers, selectedModelSelection.instanceId),
          selectedModelSelection.model,
        )
      : null,
    mutationBlockedReason: thread.archivedAt !== null ? "This task is archived." : null,
  });
}

/**
 * Whether a queued message (the outbox's, or the node's entry with the modes it was queued with)
 * can steer the running turn now.
 */
export function threadQueuedMessageSteerEligibility(input: {
  readonly message: Pick<
    QueuedThreadMessage,
    "modelSelection" | "runtimeMode" | "interactionMode" | "tokenMode"
  >;
  readonly thread: Thread | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly mutationReady: boolean;
}) {
  const { message, thread, providers } = input;
  if (hasRetiredProjectMemory(message))
    return { allowed: false as const, reason: REMOVED_PROJECT_MEMORY_MESSAGE };
  const activeSelection = thread?.modelSelection;
  const providerInstanceId = thread?.session?.providerInstanceId ?? activeSelection?.instanceId;
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  return resolveQueuedMessageSteerEligibility({
    mutationReady: input.mutationReady,
    turnRunning: thread?.latestTurn?.state === "running",
    activeTurnId: thread?.session?.activeTurnId,
    supportsTurnSteering: providerSteering(provider) !== null,
    queuedModelSelection: message.modelSelection,
    activeModelSelection: activeSelection,
    queuedRuntimeMode: message.runtimeMode,
    activeRuntimeMode: thread?.runtimeMode,
    queuedInteractionMode: message.interactionMode,
    activeInteractionMode: thread?.interactionMode,
    queuedTokenMode: message.tokenMode,
    activeTokenMode: thread?.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
  });
}

/** Why a queued row's Edit is unavailable before the press (the typed text is read at it). */
export function queuedRowEditUnavailableReason(
  row: FollowUpQueueRow,
  input: { readonly serverQueueEditActive: boolean; readonly composerAttachmentCount: number },
): string | null {
  if (row.source === "server" && input.serverQueueEditActive) {
    return SERVER_QUEUE_EDIT_IN_PROGRESS;
  }
  const onItsWay = followUpQueueRowOnItsWayReason(row);
  if (onItsWay !== null) return onItsWay;
  return resolveQueuedMessageEditUnavailableReason({
    deliveryStatus: undefined,
    steering: row.status === "steering",
    // The typed text is only known at press time (`editQueuedMessage`).
    composerHasContent: input.composerAttachmentCount > 0,
  });
}

/** Why an outbox message cannot be taken back into the composer, or null when it can. */
export function queuedMessageEditUnavailableReason(input: {
  /** Its add to the node's queue is on its way: it would come back as a second copy. */
  readonly moving: boolean;
  readonly steering: boolean;
  readonly composerHasContent: boolean;
}): string | null {
  return input.moving
    ? FOLLOW_UP_ON_ITS_WAY_REASON
    : resolveQueuedMessageEditUnavailableReason({
        deliveryStatus: undefined,
        steering: input.steering,
        composerHasContent: input.composerHasContent,
      });
}

/** The bytes the composer's attachments already take (a file to re-attach takes none). */
export function composerAttachmentsTotalBytes(
  attachments: ReadonlyArray<DraftComposerAttachment>,
): number {
  return attachments.reduce((total, attachment) => {
    if (attachment.type === "file" && attachment.uploadState === "needsReattach") return total;
    return total + attachment.sizeBytes;
  }, 0);
}

/** A model the picker lists and offers: a pick of anything else does nothing. */
export function modelPickerSelectionAvailable(
  modelPicker: ModelPickerModel | null,
  selection: ModelSelection,
): boolean {
  const entry = (modelPicker ? listModelPickerEntries(modelPicker) : []).find(
    (candidate) =>
      candidate.selection.instanceId === selection.instanceId &&
      candidate.selection.model === selection.model,
  );
  return entry !== undefined && !entry.disabled;
}

/** The thread has started: a turn, a message or a session. */
export function threadHasStarted(
  thread: Pick<Thread, "latestTurn" | "messages" | "session">,
): boolean {
  return thread.latestTurn !== null || thread.messages.length > 0 || thread.session !== null;
}

/** This device's outbox messages as rows of the queue the thread shows. */
export function localFollowUpQueueRows(
  messages: ReadonlyArray<QueuedThreadMessage>,
  input: {
    readonly steeringMessageIds: ReadonlySet<string>;
    readonly movingMessageId: string | null;
  },
) {
  return messages.map((message) => ({
    id: message.messageId,
    summary: hasRetiredProjectMemory(message)
      ? REMOVED_PROJECT_MEMORY_MESSAGE
      : summarizeQueuedThreadMessage(message),
    deliveryStatus: isQueuedThreadMessageHeld(message) ? ("failed" as const) : undefined,
    steering: input.steeringMessageIds.has(message.messageId),
    moving: message.messageId === input.movingMessageId,
  }));
}

/**
 * The composer's attachments with the tokens their uploads got (token metadata, never bytes),
 * or `current` itself when none changed.
 */
export function withUploadedFileTokens(
  current: ReadonlyArray<DraftComposerAttachment>,
  records: ReadonlyMap<string, Pick<ChatFileUploadRecord, "status">>,
): ReadonlyArray<DraftComposerAttachment> {
  let changed = false;
  const next = current.map((attachment) => {
    if (!isDraftComposerFileAttachment(attachment)) return attachment;
    const status = records.get(attachment.id)?.status;
    if (status?.kind !== "uploaded") return attachment;
    if (
      attachment.uploadToken === status.uploadToken &&
      attachment.expiresAt === status.expiresAt
    ) {
      return attachment;
    }
    changed = true;
    return { ...attachment, uploadToken: status.uploadToken, expiresAt: status.expiresAt };
  });
  return changed ? next : current;
}

/**
 * The node's queued entry this screen edits, while it is this thread's: `active` while the edit
 * goes on, `ended` (with why) once its entry left the queue (sent, or removed elsewhere) or
 * changed meanwhile (an edit elsewhere, a Retry, a steer that came back).
 */
export function serverQueueEditView(input: {
  readonly edit: FollowUpQueueEdit | null;
  readonly threadKey: string;
  readonly queue: Parameters<typeof resolveFollowUpQueueEditState>[0]["queue"];
  readonly detailLoaded: boolean;
  /** The edit whose save is on its way. */
  readonly saving: FollowUpQueueEdit | null;
}) {
  const { edit } = input;
  const shown = edit !== null && edit.threadKey === input.threadKey ? edit : null;
  const state =
    shown === null
      ? null
      : resolveFollowUpQueueEditState({
          queue: input.queue,
          detailLoaded: input.detailLoaded,
          messageId: shown.messageId,
          revision: shown.revision,
          saving: input.saving === shown,
        });
  const endedState = state === "gone" || state === "changed" ? state : null;
  return {
    ended: endedState === null ? null : shown,
    endedState,
    active: state === "editing" ? shown : null,
  };
}
