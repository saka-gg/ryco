import {
  describeTaskLink,
  listTaskChats,
  TASK_ELSEWHERE_COPY,
  taskLinkKey,
  taskLinkLabel,
  taskThreadLinkTarget,
  type LocalTaskThreadSummaryReader,
  type LocalTaskView,
} from "@ryco/client-runtime/state/tasks";
import type { SharingPrivacy } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, LocalTaskLink, ProjectId, ThreadId } from "@ryco/contracts";

import { TASK_CHAT_WORDS, type TaskChatWord, type TaskChipKind } from "./tasksListModel.ts";

// The task sheet's rows, pure so they are testable: the task's chats with
// their live state, its links with what tapping one opens, and the chats of
// its project it can link to.

/** What the sheet reads of a machine's chat. */
export interface TaskThreadInfo {
  readonly id: ThreadId;
  readonly title: string;
  readonly projectId: ProjectId;
  readonly archivedAt: string | null;
  readonly updatedAt?: string | undefined;
  readonly createdAt?: string | undefined;
}

export interface TaskChatRow {
  readonly key: string;
  readonly threadId: ThreadId;
  readonly title: string;
  /** "Needs you", "Running"…; "Gone" for a chat this phone cannot see any more. */
  readonly word: string;
  readonly tone: TaskChatWord | "gone";
  readonly branch: string | null;
  readonly linked: boolean;
  readonly error: string | null;
  /** The chat is there to open. */
  readonly openable: boolean;
}

/** The names of chats and links that have none of their own. */
export interface TaskDetailNames {
  readonly linkedChat: string;
  readonly chat: (number: number) => string;
  readonly chatOn: (machine: string | undefined) => string;
  readonly link: (link: LocalTaskLink, label: string) => string;
  readonly openOn: (machine: string | undefined) => string;
  readonly livesOn: (machine: string | undefined) => string;
}

const machineName = (machine: string | undefined) => machine ?? "another machine";

const ENGLISH_NAMES: TaskDetailNames = {
  linkedChat: "Linked chat",
  chat: (number) => `Chat ${number}`,
  chatOn: (machine) => `Chat on ${machineName(machine)}`,
  link: describeTaskLink,
  openOn: (machine) => TASK_ELSEWHERE_COPY.open(machineName(machine)),
  livesOn: (machine) => TASK_ELSEWHERE_COPY.offline(machineName(machine)),
};

export function taskChatRows(
  task: LocalTaskView,
  getSummary: LocalTaskThreadSummaryReader,
  readThread: (threadId: ThreadId) => TaskThreadInfo | undefined,
  privacy?: SharingPrivacy,
  names: TaskDetailNames = ENGLISH_NAMES,
): ReadonlyArray<TaskChatRow> {
  return listTaskChats(task, getSummary, privacy).map((chat, index) => {
    const thread = readThread(chat.threadId);
    const gone = chat.status === "unavailable";
    return {
      key: chat.key,
      threadId: chat.threadId,
      title: thread?.title ?? (chat.linked ? names.linkedChat : names.chat(index + 1)),
      word: gone ? "Gone" : TASK_CHAT_WORDS[chat.status as TaskChatWord],
      tone: gone ? "gone" : (chat.status as TaskChatWord),
      branch: chat.branch,
      linked: chat.linked,
      error: chat.startFailed ? chat.error : null,
      openable: thread !== undefined,
    };
  });
}

export type TaskLinkTarget =
  | { readonly kind: "url"; readonly url: string }
  /** A chat of the task's own machine. */
  | { readonly kind: "thread"; readonly threadId: ThreadId }
  /** A chat that moved to another machine this phone is connected to: opens there. */
  | {
      readonly kind: "elsewhere";
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }
  | null;

export interface TaskLinkRow {
  readonly key: string;
  readonly index: number;
  readonly kind: TaskChipKind | "thread";
  /** "#746", "OPS-42", the branch, the chat's title, a short URL. */
  readonly label: string;
  /** "Pull request #746", or the title the link was made with. */
  readonly detail: string;
  readonly target: TaskLinkTarget;
}

/** Names one link of a task's list, which may hold two with the same key. */
export const taskLinkRowKey = (link: LocalTaskLink, index: number) =>
  `${taskLinkKey(link)}#${index}`;

export function taskLinkRows(
  links: ReadonlyArray<LocalTaskLink>,
  readThread: (threadId: ThreadId) => TaskThreadInfo | undefined,
  /** The phone is connected to that machine now (a chat moved there opens only then). */
  isConnected: (environmentId: EnvironmentId) => boolean,
  names: TaskDetailNames = ENGLISH_NAMES,
): ReadonlyArray<TaskLinkRow> {
  const chats = links.flatMap((link) => {
    if (link.kind !== "thread" || link.environmentId) return [];
    const thread = readThread(link.threadId);
    return thread ? [{ threadId: link.threadId as string, title: thread.title }] : [];
  });
  return links.map((link, index) => {
    const titled = "title" in link && link.title ? link.title : null;
    const url = "url" in link && link.url ? link.url : null;
    const chatTitle = chats.find(
      (chat) => link.kind === "thread" && !link.environmentId && chat.threadId === link.threadId,
    )?.title;
    const label =
      link.kind !== "thread"
        ? taskLinkLabel(link)
        : (chatTitle ?? (link.environmentId ? names.chatOn(link.machineLabel) : names.linkedChat));
    const row = {
      key: taskLinkRowKey(link, index),
      index,
      kind: link.kind === "thread" ? ("thread" as const) : link.kind,
      label,
      detail: titled ?? names.link(link, label),
    };
    // A chat moved to another machine ("Continue on another computer") opens there when the
    // phone reaches it, and otherwise says where it lives: never a dead row.
    const chat = taskThreadLinkTarget(link, isConnected);
    if (chat?.kind === "elsewhere") {
      const machine = link.kind === "thread" ? link.machineLabel : undefined;
      return chat.connected
        ? {
            ...row,
            detail: names.openOn(machine),
            target: {
              kind: "elsewhere" as const,
              environmentId: chat.environmentId,
              threadId: chat.threadId,
            },
          }
        : { ...row, detail: names.livesOn(machine), target: null };
    }
    return {
      ...row,
      target:
        chat?.kind === "here"
          ? readThread(chat.threadId)
            ? { kind: "thread" as const, threadId: chat.threadId }
            : null
          : url
            ? { kind: "url" as const, url }
            : null,
    };
  });
}

/** At most this many recent chats are offered to link. */
export const LINKABLE_CHAT_LIMIT = 12;

/**
 * The chats "Link a chat" offers: the task's project's live chats (any
 * project's when the task has none), most recently active first, without the
 * ones the task already has.
 */
export function linkableTaskChats(
  task: Pick<LocalTaskView, "projectId" | "links" | "delegations">,
  threads: Iterable<TaskThreadInfo>,
): ReadonlyArray<TaskThreadInfo> {
  const taken = new Set<string>([
    ...task.delegations.map((delegation) => delegation.threadId as string),
    ...task.links.flatMap((link) =>
      link.kind === "thread" && link.environmentId === undefined ? [link.threadId as string] : [],
    ),
  ]);
  const candidates: TaskThreadInfo[] = [];
  for (const thread of threads) {
    if (thread.archivedAt !== null || taken.has(thread.id)) continue;
    if (task.projectId !== null && thread.projectId !== task.projectId) continue;
    candidates.push(thread);
  }
  const activity = (thread: TaskThreadInfo) => thread.updatedAt ?? thread.createdAt ?? "";
  return candidates
    .toSorted((left, right) => (activity(left) < activity(right) ? 1 : -1))
    .slice(0, LINKABLE_CHAT_LIMIT);
}

/**
 * The title to save from the field: trimmed and on one line; null when it
 * says nothing new (unchanged, or blank, which the node refuses).
 */
export function titleToSave(typed: string, current: string): string | null {
  const title = typed.replace(/\s+/g, " ").trim();
  return title.length === 0 || title === current ? null : title;
}
