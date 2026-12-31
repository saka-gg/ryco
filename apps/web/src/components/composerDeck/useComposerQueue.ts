// FILE: useComposerQueue.ts
// Purpose: The queued messages as the composer shows them: the deck's queue, and the phone
//          tier's list. What each action does depends on who keeps the message.
// Layer: Composer
// Exports: useComposerQueue

import {
  buildFollowUpQueuePauseCommand,
  buildFollowUpQueuePlaceCommand,
  buildFollowUpQueueResumeCommand,
  buildFollowUpQueueRetryCommand,
  followUpQueueEditAttachments,
  type FollowUpQueueCommand,
  type FollowUpQueueEdit,
  type FollowUpQueueRow,
  type FollowUpQueueViewModel,
} from "@ryco/client-runtime/state/message-queue";
import {
  MessageId,
  type CommandId,
  type ThreadFollowUpQueue,
  type ThreadId,
} from "@ryco/contracts";

import { resumeMessageQueue, retryQueuedMessage } from "../../messageQueueDrain";
import { useMessageQueueStore } from "../../messageQueueStore";
import type { DeckQueue } from "./composerDeckContext";

type RunServerQueueCommand = (
  failureTitle: string,
  build: (base: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly createdAt: string;
  }) => FollowUpQueueCommand | null,
) => Promise<boolean>;

/** Moves one of this tab's messages to a place among those its queue shows. */
function placeLocalMessage(threadKey: string, id: string, shown: ReadonlySet<string>, to: number) {
  const { move } = useMessageQueueStore.getState();
  const queue = () => useMessageQueueStore.getState().queuesByThreadKey[threadKey] ?? [];
  // A message this tab holds for its uploads can stand in between without being in the list.
  for (let steps = queue().length; steps > 0; steps -= 1) {
    const at = queue()
      .filter((message) => shown.has(message.id))
      .findIndex((message) => message.id === id);
    if (at === -1 || at === to) return;
    move(threadKey, id, at > to ? "up" : "down");
  }
}

export function useComposerQueue(input: {
  readonly threadKey: string | null;
  readonly view: FollowUpQueueViewModel;
  readonly serverQueue: ThreadFollowUpQueue | null | undefined;
  readonly runServerQueueCommand: RunServerQueueCommand;
  /** The frozen phone tier neither pauses, retries nor steers. */
  readonly isPhoneTier: boolean;
  readonly wait: DeckQueue["wait"];
  readonly heldSends: DeckQueue["heldSends"];
  readonly heldSendActions: DeckQueue["heldSendActions"];
  readonly onRemove: DeckQueue["onRemove"];
  readonly onEdit: DeckQueue["onEdit"];
  readonly onMove: DeckQueue["onMove"];
  readonly onSteer: (row: FollowUpQueueRow) => Promise<void>;
  readonly steerRestarts: boolean;
  readonly getEditUnavailableReason: DeckQueue["getEditUnavailableReason"];
  readonly getSteerUnavailableReason: DeckQueue["getSteerUnavailableReason"];
  readonly edit: FollowUpQueueEdit | null;
  readonly isSavingEdit: boolean;
  readonly onDropEditAttachment: (attachmentId: string) => void;
  readonly onCancelEdit: () => void;
}): DeckQueue {
  const { threadKey, view, serverQueue, runServerQueueCommand, isPhoneTier, edit, onSteer } = input;
  const { rows, hold, holdSource } = view;
  return {
    rows,
    hold,
    wait: input.wait,
    onResume: () => {
      if (holdSource === "server" && hold) {
        void runServerQueueCommand("Could not resume the queue", (base) =>
          buildFollowUpQueueResumeCommand({ ...base, hold }),
        );
      } else if (threadKey) resumeMessageQueue(threadKey);
    },
    onPause:
      !isPhoneTier && rows.some((row) => row.source === "server")
        ? () =>
            void runServerQueueCommand("Could not pause the queue", (base) =>
              buildFollowUpQueuePauseCommand(base),
            )
        : undefined,
    onRemove: input.onRemove,
    onEdit: input.onEdit,
    heldSends: input.heldSends,
    heldSendActions: input.heldSendActions,
    getEditUnavailableReason: input.getEditUnavailableReason,
    onMove: input.onMove,
    onPlace: ({ id, source }, index) => {
      if (!threadKey || source === "pending") return;
      if (source === "server") {
        void runServerQueueCommand("Could not move the queued message", (base) =>
          buildFollowUpQueuePlaceCommand({
            ...base,
            entries: serverQueue?.entries ?? [],
            messageId: MessageId.make(id),
            index,
          }),
        );
        return;
      }
      const shown = new Set(rows.flatMap((row) => (row.source === "local" ? [row.id] : [])));
      placeLocalMessage(threadKey, id, shown, index);
    },
    onRetry: isPhoneTier
      ? undefined
      : ({ id, source }) => {
          if (source === "server") {
            void runServerQueueCommand("Could not retry the message", (base) =>
              buildFollowUpQueueRetryCommand({ ...base, messageId: MessageId.make(id) }),
            );
          } else if (threadKey) retryQueuedMessage(threadKey, id);
        },
    showSteerAction: !isPhoneTier,
    getSteerUnavailableReason: input.getSteerUnavailableReason,
    steerRestarts: input.steerRestarts,
    onSteer: (row) => void onSteer(row),
    editingId: edit?.messageId ?? null,
    editingAttachments:
      edit === null
        ? undefined
        : followUpQueueEditAttachments(
            edit,
            serverQueue?.entries.find((entry) => entry.messageId === edit.messageId),
          ),
    onDropEditingAttachment:
      edit === null || input.isSavingEdit ? undefined : input.onDropEditAttachment,
    onCancelEdit: input.onCancelEdit,
  };
}
