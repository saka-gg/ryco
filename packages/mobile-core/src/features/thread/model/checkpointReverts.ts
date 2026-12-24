import {
  EDIT_FROM_HERE_COPY,
  UNDO_FILE_CHANGES_COPY,
  keptChangesRestoreNote,
  revertCheckpointGuardFailureMessage,
  runCheckpointRevert,
  type CheckpointRevertMode,
  type CheckpointRevertNotice,
  type CheckpointRevertThreadView,
} from "@ryco/client-runtime/state/session";
import type { ReturnedSentMessage } from "@ryco/client-runtime/state/composer";
import type { CommandId, EnvironmentApi, EnvironmentId, ThreadId } from "@ryco/contracts";

// "Edit from here" and "Undo file changes" over the shared revert (`runCheckpointRevert`): what
// the choice before each says, the flow around it, and the messages an edit returns, held for
// their thread's composer. How the choice is shown and how files come back is the app's.

export interface CheckpointRevertChoice {
  readonly title: string;
  readonly message: string;
  /** The ways to go on, the plain one first; Cancel is the app's own. */
  readonly options: ReadonlyArray<{
    readonly mode: CheckpointRevertMode;
    readonly label: string;
    readonly destructive: boolean;
  }>;
}

/** What "Edit from here" asks before it reverts: how far the revert goes. */
export function editFromHereChoice(input: {
  /** The node can revert the conversation alone. */
  readonly keepFilesAvailable: boolean;
  /** An earlier revert's checkpoint whose kept changes restoring would discard too. */
  readonly keptChangesTurnCount?: number | null | undefined;
}): CheckpointRevertChoice {
  const keptChanges =
    input.keptChangesTurnCount === null || input.keptChangesTurnCount === undefined
      ? ""
      : ` ${keptChangesRestoreNote(input.keptChangesTurnCount)}`;
  return input.keepFilesAvailable
    ? {
        title: EDIT_FROM_HERE_COPY.title,
        message: `${EDIT_FROM_HERE_COPY.description} ${EDIT_FROM_HERE_COPY.restoreFilesNote}${keptChanges}`,
        options: [
          { mode: "keep-files", label: EDIT_FROM_HERE_COPY.keepFiles, destructive: false },
          { mode: "restore-files", label: EDIT_FROM_HERE_COPY.restoreFiles, destructive: true },
        ],
      }
    : {
        title: EDIT_FROM_HERE_COPY.title,
        message: `${EDIT_FROM_HERE_COPY.description} ${EDIT_FROM_HERE_COPY.restoreOnlyNote}${keptChanges}`,
        options: [
          { mode: "restore-files", label: EDIT_FROM_HERE_COPY.restoreOnly, destructive: true },
        ],
      };
}

/** What "Undo file changes" asks: only the files, or the thread with them. */
export function undoFileChangesChoice(input: {
  /** The agent can forget turns, so "Revert thread too" is offered. */
  readonly revertThreadAvailable: boolean;
  /** An earlier revert's checkpoint whose kept changes restoring would discard too. */
  readonly keptChangesTurnCount?: number | null | undefined;
}): CheckpointRevertChoice {
  const notes = [
    UNDO_FILE_CHANGES_COPY.description,
    UNDO_FILE_CHANGES_COPY.replacedNote,
    ...(input.keptChangesTurnCount === null || input.keptChangesTurnCount === undefined
      ? []
      : [keptChangesRestoreNote(input.keptChangesTurnCount)]),
    ...(input.revertThreadAvailable ? [UNDO_FILE_CHANGES_COPY.revertThreadNote] : []),
  ];
  return {
    title: UNDO_FILE_CHANGES_COPY.title,
    message: notes.join(" "),
    options: [
      { mode: "keep-chat", label: UNDO_FILE_CHANGES_COPY.keepChat, destructive: true },
      ...(input.revertThreadAvailable
        ? [
            {
              mode: "restore-files" as const,
              label: UNDO_FILE_CHANGES_COPY.revertThread,
              destructive: true,
            },
          ]
        : []),
    ],
  };
}

/** What both flows need to know about the thread and its machine. */
interface CheckpointRevertRequest {
  readonly api: EnvironmentApi | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** The checkpoint to go back to. */
  readonly turnCount: number;
  readonly environmentUnavailable: boolean;
  readonly turnInProgress: boolean;
  /** Why the agent cannot forget turns; the files alone can still be undone. */
  readonly providerRefusal: string | null;
  readonly keptChangesTurnCount: number | null;
  /** The thread as this app holds it, and its changes. */
  readonly readThread: () => CheckpointRevertThreadView | undefined;
  readonly subscribe: (listener: () => void) => () => void;
  /** Shows the choice; null when cancelled. */
  readonly choose: (choice: CheckpointRevertChoice) => Promise<CheckpointRevertMode | null>;
  readonly newCommandId: () => CommandId;
}

export interface UndoFileChangesResult {
  /** What to tell the user went wrong, or null. */
  readonly error: string | null;
  /** The node's note on a finished undo, worth showing. */
  readonly notice: CheckpointRevertNotice | null;
}

/** "Undo file changes": refuse early, ask, send the undo, and wait for the node's verdict. */
export async function runUndoFileChanges(
  input: CheckpointRevertRequest,
): Promise<UndoFileChangesResult> {
  const { api } = input;
  const result = await runCheckpointRevert({
    environmentId: input.environmentId,
    dispatchCommand: api ? (command) => api.orchestration.dispatchCommand(command) : null,
    threadId: input.threadId,
    turnCount: input.turnCount,
    environmentUnavailable: input.environmentUnavailable,
    environmentUnavailableLabel: null,
    turnInProgress: input.turnInProgress,
    providerRefusal: input.providerRefusal,
    keepChatAvailable: true,
    choose: () =>
      input.choose(
        undoFileChangesChoice({
          revertThreadAvailable: input.providerRefusal === null,
          keptChangesTurnCount: input.keptChangesTurnCount,
        }),
      ),
    newCommandId: input.newCommandId,
    readThread: input.readThread,
    subscribe: input.subscribe,
  });
  switch (result.kind) {
    case "refused":
      return { error: revertCheckpointGuardFailureMessage(result.reason), notice: null };
    case "not-reverted":
      return { error: result.error, notice: null };
    case "reverted":
      return { error: null, notice: result.notice };
    case "unconfirmed":
      return { error: result.error, notice: null };
  }
}

/**
 * Returned messages wait here, by scoped thread key, until that thread's composer takes them: the
 * screen may close while the node reverts, and the node has deleted the message by the time it
 * comes back.
 */
export function createReturnedSentMessages<Attachment>() {
  const held = new Map<string, ReturnedSentMessage<Attachment>[]>();
  const listeners = new Set<() => void>();
  return {
    hold(threadKey: string, returned: ReturnedSentMessage<Attachment>): void {
      held.set(threadKey, [...(held.get(threadKey) ?? []), returned]);
      for (const listener of listeners) listener();
    },
    /** Hands over, and forgets, what waits for this thread's composer. */
    take(threadKey: string): ReadonlyArray<ReturnedSentMessage<Attachment>> {
      const waiting = held.get(threadKey) ?? [];
      held.delete(threadKey);
      return waiting;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type EditFromHereResult =
  /** Nothing goes back: cancelled, refused (with what to tell the user), or not rewound. */
  | { readonly kind: "stopped"; readonly error: string | null }
  /**
   * The message waits for the composer (`createReturnedSentMessages`): the node rewound the
   * thread (`notice` is worth showing), or Ryco could not confirm it either way (`error` says
   * so).
   */
  | {
      readonly kind: "returned";
      readonly notice: CheckpointRevertNotice | null;
      readonly error: string | null;
    };

/**
 * "Edit from here": refuse early, ask, load the message's attachments (before the revert is sent,
 * because projecting it deletes the node's copies), send the revert, wait for the node's verdict,
 * and hold the message for the composer.
 */
export async function runEditFromHere<Attachment>(
  input: CheckpointRevertRequest & {
    readonly threadKey: string;
    readonly keepFilesAvailable: boolean;
    readonly prepare: () => Promise<ReturnedSentMessage<Attachment>>;
    readonly returned: Pick<ReturnType<typeof createReturnedSentMessages<Attachment>>, "hold">;
  },
): Promise<EditFromHereResult> {
  const { api } = input;
  const result = await runCheckpointRevert<ReturnedSentMessage<Attachment>>({
    environmentId: input.environmentId,
    dispatchCommand: api ? (command) => api.orchestration.dispatchCommand(command) : null,
    threadId: input.threadId,
    turnCount: input.turnCount,
    environmentUnavailable: input.environmentUnavailable,
    environmentUnavailableLabel: null,
    turnInProgress: input.turnInProgress,
    providerRefusal: input.providerRefusal,
    choose: () =>
      input.choose(
        editFromHereChoice({
          keepFilesAvailable: input.keepFilesAvailable,
          keptChangesTurnCount: input.keptChangesTurnCount,
        }),
      ),
    prepare: input.prepare,
    newCommandId: input.newCommandId,
    readThread: input.readThread,
    subscribe: input.subscribe,
  });
  switch (result.kind) {
    case "refused":
      return { kind: "stopped", error: revertCheckpointGuardFailureMessage(result.reason) };
    case "not-reverted":
      return { kind: "stopped", error: result.error };
    case "reverted":
      input.returned.hold(input.threadKey, result.prepared);
      return { kind: "returned", notice: result.notice, error: null };
    case "unconfirmed":
      input.returned.hold(input.threadKey, result.prepared);
      return { kind: "returned", notice: null, error: result.error };
  }
}
