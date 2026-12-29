import type { InboxSection, InboxThreadRow } from "../chats/model/inboxModel.ts";
import type { Workspace } from "../chats/sources.ts";
import { threadAlertLinkPath } from "../notifications/model/threadAlerts.ts";

/** What Shortcuts offers: enough to find a chat, few enough to write often. */
export const MAX_OUTSIDE_CHATS = 200;

const chatOf = ({ key, title, environmentId, threadId }: InboxThreadRow) => ({
  id: key,
  environmentId,
  title: title.trim(),
  path: threadAlertLinkPath({ environmentId, threadId }),
});

const newestFirst = (left: InboxThreadRow, right: InboxThreadRow) =>
  right.updatedAt < left.updatedAt ? -1 : right.updatedAt > left.updatedAt ? 1 : 0;

/**
 * The chats, newest first, and the one that waits for the person: one with a question before one
 * that failed, and of those the newest. What was put away (snoozed, settled, hidden) waits for
 * nobody.
 */
export function outsideChats(sections: ReadonlyArray<InboxSection>) {
  const rows = [
    ...new Map(
      sections.flatMap((section) => section.rows).map((row) => [row.key, row] as const),
    ).values(),
  ]
    .filter((row) => row.title.trim() !== "")
    .toSorted(newestFirst);
  const inState = (state: InboxThreadRow["state"]) =>
    rows.find((row) => row.attentionState === "active" && row.state === state);
  const waiting = inState("needs-input") ?? inState("error");
  return {
    waiting: waiting ? { ...chatOf(waiting), failed: waiting.state === "error" } : null,
    chats: rows.slice(0, MAX_OUTSIDE_CHATS).map(chatOf),
  };
}

/** Before any machine answered, an empty list says nothing about which chats there are. */
export const isWorkspaceUnknown = ({ environments, threads }: Workspace): boolean =>
  threads.length === 0 && !environments.some((environment) => environment.shellCurrent === true);
