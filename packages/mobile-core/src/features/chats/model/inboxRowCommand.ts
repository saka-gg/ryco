import type { SidebarActionCommand } from "@ryco/client-runtime/state/threads";
import type { CommandId } from "@ryco/contracts";
import { resolveSnoozePresets } from "@ryco/shared/threadSnooze";

import type { InboxThreadRow } from "./inboxModel.ts";
import {
  ARCHIVE_TASK_ACTION_ID,
  COPY_TASK_ID_ACTION_ID,
  CUSTOM_SNOOZE_ACTION_ID,
  PIN_TASK_ACTION_ID,
  UNPIN_TASK_ACTION_ID,
} from "./inboxRowActions.ts";

/** A thread command a list row sends, with how the row and a failure present it. */
export interface InboxRowCommand {
  readonly kind: "send";
  readonly command: SidebarActionCommand;
  /** The row leaves where it is listed: it slides out before the command goes. */
  readonly dismiss: boolean;
  readonly failureTitle: string;
}

/** What one row action asks for. */
export type InboxRowRequest =
  | InboxRowCommand
  | { readonly kind: "copy-id" }
  | { readonly kind: "pin"; readonly pinned: boolean }
  | { readonly kind: "custom-snooze" };

const STAYING = new Set([
  COPY_TASK_ID_ACTION_ID,
  CUSTOM_SNOOZE_ACTION_ID,
  PIN_TASK_ACTION_ID,
  UNPIN_TASK_ACTION_ID,
  "unsettle",
  "unhide",
  "unsnooze",
]);

/**
 * Whether the action takes the row out of where it is listed: archive, settle, hide and every
 * snooze preset do.
 */
export function inboxRowDismisses(action: string): boolean {
  return !STAYING.has(action);
}

interface CommandInput {
  readonly now: Date;
  readonly newCommandId: () => CommandId;
}

/** Snoozes the row's thread until `until`, or wakes it with null. Null when it cannot now. */
export function snoozeRowCommand(
  row: InboxThreadRow,
  until: string | null,
  newCommandId: () => CommandId,
): InboxRowCommand | null {
  if (!(until ? row.canSnooze : row.canUnsnooze)) return null;
  const target = { threadId: row.threadId, commandId: newCommandId() };
  return {
    kind: "send",
    command: until
      ? { type: "thread.snooze", ...target, snoozedUntil: until }
      : { type: "thread.unsnooze", ...target },
    // A snoozed row leaves Active; a woken one only moves up.
    dismiss: until !== null,
    failureTitle: "Could not update snooze",
  };
}

/**
 * One action of a row's long-press menu, its swipes or its snooze menu, by the
 * row as it is now: null for an action it does not allow.
 */
export function inboxRowRequest(
  row: InboxThreadRow,
  action: string,
  { now, newCommandId }: CommandInput,
): InboxRowRequest | null {
  switch (action) {
    case COPY_TASK_ID_ACTION_ID:
      return { kind: "copy-id" };
    case PIN_TASK_ACTION_ID:
    case UNPIN_TASK_ACTION_ID:
      return { kind: "pin", pinned: action === PIN_TASK_ACTION_ID };
    case ARCHIVE_TASK_ACTION_ID:
      if (!row.canArchive) return null;
      return {
        kind: "send",
        command: { type: "thread.archive", threadId: row.threadId, commandId: newCommandId() },
        dismiss: inboxRowDismisses(action),
        failureTitle: "Could not archive task",
      };
    case "settle":
    case "unsettle": {
      if (!row.mutationEnabled || !row.canSettle) return null;
      const target = { threadId: row.threadId, commandId: newCommandId() };
      return {
        kind: "send",
        command:
          action === "settle"
            ? { type: "thread.settle", ...target }
            : { type: "thread.unsettle", ...target, reason: "user" },
        dismiss: inboxRowDismisses(action),
        failureTitle: "Could not update task",
      };
    }
    case "hide":
    case "unhide":
      if (!row.hideActionEnabled) return null;
      return {
        kind: "send",
        command: {
          type: action === "hide" ? "thread.hide" : "thread.unhide",
          threadId: row.threadId,
          commandId: newCommandId(),
        },
        dismiss: inboxRowDismisses(action),
        failureTitle: "Could not update task",
      };
    case CUSTOM_SNOOZE_ACTION_ID:
      return row.canSnooze ? { kind: "custom-snooze" } : null;
    case "unsnooze":
      return snoozeRowCommand(row, null, newCommandId);
    default: {
      // The snooze instant is resolved at press time, not from the rendered list.
      const until = resolveSnoozePresets(now).find((preset) => preset.id === action)?.snoozedUntil;
      return until === undefined ? null : snoozeRowCommand(row, until, newCommandId);
    }
  }
}
