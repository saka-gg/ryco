import type { CheckpointRevertMode } from "@ryco/client-runtime/state/session";
import {
  runUndoFileChanges as runSharedUndoFileChanges,
  undoFileChangesChoice,
  type CheckpointRevertChoice,
  type UndoFileChangesResult,
} from "@ryco/mobile-core/features/thread/model/checkpointReverts";

import { showConfirmDialog } from "../../components/ConfirmDialogHost";
import { newCommandId } from "../../lib/ids";

// The phone core's checkpoint reverts with this app's confirmation dialog.

/** Shows the choice before a revert as the app's dialog; null when cancelled. */
export function askCheckpointRevertChoice(
  choice: CheckpointRevertChoice,
): Promise<CheckpointRevertMode | null> {
  const [confirm, alternative] = choice.options;
  return new Promise((resolve) => {
    if (confirm === undefined) {
      resolve(null);
      return;
    }
    showConfirmDialog({
      title: choice.title,
      message: choice.message,
      confirmText: confirm.label,
      ...(confirm.destructive ? { destructive: true } : {}),
      ...(alternative
        ? {
            alternative: {
              text: alternative.label,
              destructive: alternative.destructive,
              onPress: () => resolve(alternative.mode),
            },
          }
        : {}),
      onConfirm: () => resolve(confirm.mode),
      onCancel: () => resolve(null),
    });
  });
}

/** Asks whether to undo only the files or revert the thread too; null when cancelled. */
export const chooseUndoFileChangesMode = (
  input: Parameters<typeof undoFileChangesChoice>[0],
): Promise<CheckpointRevertMode | null> => askCheckpointRevertChoice(undoFileChangesChoice(input));

/**
 * The whole flow, outside the screen: refuse early, ask, send the undo, and wait
 * for the node's verdict.
 */
export const runUndoFileChanges = (
  input: Omit<Parameters<typeof runSharedUndoFileChanges>[0], "choose" | "newCommandId">,
): Promise<UndoFileChangesResult> =>
  runSharedUndoFileChanges({ ...input, choose: askCheckpointRevertChoice, newCommandId });
