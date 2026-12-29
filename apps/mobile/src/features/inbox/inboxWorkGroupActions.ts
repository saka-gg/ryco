import { dispatchSidebarUndoBatch } from "@ryco/client-runtime/state/threads/sidebarUndoBatch";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { Alert } from "react-native";

import { ensureEnvironmentApi } from "../../connection/environmentApi";
import { newCommandId } from "../../lib/ids";
import { readEnvironmentServerConfig } from "../../state/environmentServerConfigs";
import { readMobileSidebarUndoContext, sidebarUndo } from "../../state/sidebarUndo";
import { renameWorkGroup } from "../threads/sessionActions";
import type { InboxRowMenuAction } from "@ryco/mobile-core/features/chats/model/inboxRowActions";
import type {
  InboxThreadRow,
  InboxWorkGroup,
} from "@ryco/mobile-core/features/chats/model/inboxModel";

export type WorkGroupMenuAction = "rename" | "generated-title" | "settle-finished";

function titledRows(group: InboxWorkGroup): ReadonlyArray<InboxThreadRow> {
  return group.customTitleKeys.flatMap((key) => group.rows.find((row) => row.key === key) ?? []);
}

/** The thread whose title shows keeps the new one too, even when an older one now leads. */
function titleRow(group: InboxWorkGroup): InboxThreadRow {
  return titledRows(group)[0] ?? group.rows[0]!;
}

/** Whether the thread's node takes a title now (older nodes keep no work groups). */
function takesTitle(row: InboxThreadRow): boolean {
  return (
    row.mutationEnabled &&
    readEnvironmentServerConfig(row.environmentId)?.environment.capabilities.threadWorkGroups ===
      true
  );
}

function settleable(group: InboxWorkGroup): ReadonlyArray<InboxThreadRow> {
  return group.rows.filter(
    (row) =>
      row.finished === true &&
      row.attentionState !== "settled" &&
      row.mutationEnabled &&
      row.canSettle,
  );
}

/** A group line's long-press menu. */
export function buildWorkGroupMenuActions(
  group: InboxWorkGroup,
): Array<InboxRowMenuAction & { readonly id: WorkGroupMenuAction }> {
  const titled = titledRows(group);
  const count = settleable(group).length;
  return [
    {
      id: "rename",
      title: "Rename group…",
      attributes: { disabled: !takesTitle(titleRow(group)) },
    },
    ...(titled.length > 0
      ? [
          {
            id: "generated-title" as const,
            title: "Use generated title",
            attributes: { disabled: !titled.every(takesTitle) },
          },
        ]
      : []),
    {
      id: "settle-finished",
      title: count > 0 ? `Settle finished threads (${count})` : "Settle finished threads",
      attributes: { disabled: count === 0 },
    },
  ];
}

/** Async, so a missing connection rejects like a failed request. */
async function setTitle(row: InboxThreadRow, title: string | null): Promise<void> {
  await renameWorkGroup(ensureEnvironmentApi(row.environmentId), row.threadId, title);
}

export function saveWorkGroupTitle(group: InboxWorkGroup, title: string): Promise<void> {
  return setTitle(titleRow(group), title);
}

/** Clears every title of the user's, so none comes back later. */
export function restoreGeneratedGroupTitle(group: InboxWorkGroup): void {
  void Promise.all(titledRows(group).map((row) => setTitle(row, null))).catch((error: unknown) =>
    Alert.alert(
      "Could not rename group",
      error instanceof Error ? error.message : "The request failed.",
    ),
  );
}

const threadCount = (count: number) => (count === 1 ? "1 thread" : `${count} threads`);

/** Settles the group's finished threads with one Undo, and says how many it could not. */
export async function settleFinishedGroupThreads(group: InboxWorkGroup): Promise<void> {
  const { failed, skipped } = await dispatchSidebarUndoBatch({
    history: sidebarUndo,
    readContext: readMobileSidebarUndoContext,
    newCommandId,
    targets: settleable(group).map((row) => scopeThreadRef(row.environmentId, row.threadId)),
    command: ({ threadId }) => ({ type: "thread.settle", commandId: newCommandId(), threadId }),
    describe: ({ count }) => ({
      title: `${threadCount(count)} settled`,
      undoLabel: `Undo settle for ${threadCount(count)}`,
    }),
  });
  const missed = failed.length + skipped.length;
  if (missed === 0) return;
  const error = failed[0]?.error;
  Alert.alert(
    `Could not settle ${threadCount(missed)}`,
    error instanceof Error
      ? error.message
      : "The machine is not ready. Try again when it reconnects.",
  );
}
