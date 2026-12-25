import {
  parseTaskLinkPaste,
  type LocalTaskView,
  type TaskSaveResult,
} from "@ryco/client-runtime/state/tasks";
import type { LocalTaskLink } from "@ryco/contracts";
import { LOCAL_TASK_MAX_LINKS } from "@ryco/contracts/local-tasks";

import { TASK_CHAT_WORDS, type TaskPriority } from "./tasksListModel.ts";
import { taskSavedLabel } from "./tasksListView.ts";

// What the task sheet says, shared by both phone apps.

/** Notes save this long after the last keystroke (and on leaving the field). */
export const NOTES_SAVE_DELAY_MS = 700;

/** In the order the sheet's priority control shows them. */
export const DETAIL_PRIORITIES: ReadonlyArray<TaskPriority> = ["low", "normal", "high", "urgent"];

export const THREAD_GROUP_CHOICES = [
  { value: "off", label: "Off" },
  { value: "listed", label: "Listed" },
  { value: "pinned", label: "Pinned" },
] as const;

export const TASK_DETAIL_TEXT = {
  notesPlaceholder: "Notes: what to do, what done looks like",
  projectLocked: "Fixed: the task’s chats run in it.",
  threadGroup: "Show linked chats together on your devices. Pinning changes only the group order.",
  noLinks: "Pull requests, issues, branches, chats and pages this task is about.",
  noFiles: "Every chat started from the task gets these files.",
  assignee: "Local task label only. No invitations, notifications or tracker updates.",
  startedChatsStay:
    "Chats started from this task stay at the top. You can reorder or unlink other threads.",
  linksFull: `Remove a link to add another. A task can hold ${LOCAL_TASK_MAX_LINKS} links.`,
  noMatchingThreads: "No other matching threads.",
  showGroupEditor: "Manage threads",
  hideGroupEditor: "Hide thread editor",
} as const;

export const groupSuggestionsNote = (machine: string) =>
  `From connected machines. Adding a thread saves its link on ${machine}.`;

/** What the sheet says while it has no task to show. */
export function missingTaskText(wasRead: boolean): {
  readonly title: string;
  readonly detail: string;
} {
  return wasRead
    ? {
        title: "Task not found",
        detail: "It may have been deleted on another device. Close this sheet to go back.",
      }
    : { title: "Loading…", detail: "" };
}

/** Why the task cannot change now; null while it can. */
export function taskReadOnlyReason(input: {
  readonly savedReadAt: number | null;
  readonly machine: { readonly label: string; readonly reachable: boolean } | undefined;
}): string | null {
  if (input.savedReadAt !== null)
    return `${taskSavedLabel(input.savedReadAt)}. Refresh the task before editing it.`;
  if (input.machine?.reachable) return null;
  return `${input.machine?.label ?? "Its machine"} is offline. Changes are available when it reconnects.`;
}

/** The line under the chat button. */
export function taskChatHint(task: Pick<LocalTaskView, "state" | "files" | "links">) {
  if (task.state === "done") return "Reopen the task to start a chat for it.";
  if (task.files.length === 0 && task.links.length === 0) return null;
  return `The chat starts with the task’s notes and links${
    task.files.length > 0 ? " and gets its files" : ""
  }.`;
}

export const taskChatsTitle = (count: number) => (count === 1 ? "Chat" : `Chats · ${count}`);

export function formatTaskFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const uploadingFileDetail = (progress: number) =>
  `Uploading… ${Math.round(progress * 100)}%`;

export const FILES_NOT_ADDED_TITLE = "Some files were not added";

export const removeTaskFileQuestion = (name: string) => ({
  title: "Remove this file?",
  message: `“${name}” is taken off the task.`,
  confirmLabel: "Remove",
});

export const TOO_MANY_LINKS = {
  title: "Too many links",
  message: `A task holds up to ${LOCAL_TASK_MAX_LINKS} links.`,
} as const;

/** The two prompts of "Add link". */
export const LINK_PROMPTS = {
  paste: {
    menu: "Paste a URL or key",
    title: "Add a link",
    message: "Paste a pull request, issue or Jira URL, a Jira key, or any web address.",
  },
  branch: {
    menu: "A branch",
    title: "Link a branch",
    message: "Its name, as git knows it.",
  },
} as const;

/** The link a prompt's answer names; `problem` says why it names none, null for nothing to say. */
export function linkFromPrompt(
  kind: keyof typeof LINK_PROMPTS,
  text: string,
):
  | { readonly link: LocalTaskLink }
  | { readonly problem: { readonly title: string; readonly message: string } | null } {
  if (kind === "branch") {
    const name = text.trim();
    return name.length > 0 && name.length <= 255 && !/\s/.test(name)
      ? { link: { kind: "branch", name } }
      : { problem: null };
  }
  const link = parseTaskLinkPaste(text);
  return link
    ? { link }
    : { problem: { title: "Not a link", message: "That isn’t a URL or a Jira key." } };
}

/** What an assignee edit that did not end in "saved" says; `stale` says the task moved on under it. */
export function assigneeProblem(
  result: Exclude<TaskSaveResult, "saved"> | null,
  stale: boolean,
): string | null {
  if (stale || result === "changed")
    return "This task changed or reconnected. Cancel and reopen to edit the current version.";
  if (result === null) return null;
  return result === "unconfirmed"
    ? "Save not confirmed. Check the latest assignee before making another change."
    : "Couldn’t change the assignee. Check your connection and try again.";
}

/** A thread of a group as the list and the editor name it. */
export function groupChatText(
  chat: {
    readonly title: string;
    readonly machine: string;
    readonly project: string;
    readonly status: keyof typeof TASK_CHAT_WORDS | "unavailable";
  } | null,
): { readonly title: string; readonly detail: string } {
  return chat === null
    ? { title: "Unavailable thread", detail: "Offline, hidden or removed" }
    : { title: chat.title, detail: [chat.machine, chat.project].filter(Boolean).join(" · ") };
}
