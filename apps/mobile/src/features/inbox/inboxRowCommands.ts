import type { InboxThreadRow } from "@ryco/mobile-core/features/chats/model/inboxModel";
import {
  ARCHIVE_TASK_ACTION_ID,
  PIN_TASK_ACTION_ID,
  UNPIN_TASK_ACTION_ID,
} from "@ryco/mobile-core/features/chats/model/inboxRowActions";
import {
  inboxRowRequest,
  snoozeRowCommand,
  type InboxRowCommand,
} from "@ryco/mobile-core/features/chats/model/inboxRowCommand";

import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { newCommandId } from "../../lib/ids";
import { changeThreadPin } from "../../state/threadPins";
import { dispatchThreadListCommand } from "../threadList/threadListCommands";
import { requestCustomSnooze } from "./customSnoozeModel";

function send(row: InboxThreadRow, request: InboxRowCommand | null): void {
  if (request !== null) dispatchThreadListCommand(row, request.command, request);
}

export function archiveInboxRow(row: InboxThreadRow): void {
  runInboxRowAction(row, ARCHIVE_TASK_ACTION_ID);
}

export function setInboxRowPinned(row: InboxThreadRow, pinned: boolean): void {
  runInboxRowAction(row, pinned ? PIN_TASK_ACTION_ID : UNPIN_TASK_ACTION_ID);
}

/** Runs one action of a row's long-press menu or its swipe Snooze menu. */
export function runInboxRowAction(row: InboxThreadRow, event: string): void {
  const request = inboxRowRequest(row, event, { now: new Date(), newCommandId });
  switch (request?.kind) {
    case "copy-id":
      copyTextWithHaptic(row.threadId, { target: "task ID" });
      return;
    case "pin":
      changeThreadPin(row.key, request.pinned);
      return;
    case "custom-snooze":
      void requestCustomSnooze().then((until) => {
        if (until) send(row, snoozeRowCommand(row, until, newCommandId));
      });
      return;
    case "send":
      send(row, request);
  }
}
