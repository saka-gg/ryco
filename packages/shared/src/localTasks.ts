import type {
  LocalTaskDelegationStatus,
  LocalTaskLink,
  ThreadId,
  WorkItemProviderKind,
} from "@ryco/contracts";

import { formatThreadMentionPath, isThreadMentionableId } from "./threadMentions.ts";

/**
 * A work item key only identifies a ticket within one Jira site or Linear workspace.
 * Jira installations may have a context path, and Linear slugs following the issue
 * key change with the title. A pasted bare key is still usable as a task link, but
 * cannot automatically associate a task with another project's tracker.
 */
export function scopedWorkItemLinkKey(
  link: Extract<LocalTaskLink, { kind: "workItem" }>,
): string | null {
  if (!link.url) return null;
  let url: URL;
  try {
    url = new URL(link.url);
  } catch {
    return null;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password)
    return null;
  const match =
    link.provider === "linear"
      ? /^\/([^/]+)\/issue\/([^/]+)(?:\/|$)/.exec(url.pathname)
      : /^(.*)\/browse\/([^/]+)\/?$/.exec(url.pathname);
  if (!match || match[2]?.toUpperCase() !== link.key) return null;
  return JSON.stringify([link.provider, url.origin, match[1], link.key]);
}

/**
 * A board import may link a different repository's issue or pull request with the
 * same number. Compare both URLs when known. A bare number still belongs to the
 * selected project, so callers must always compare project, kind and number too.
 */
export function repositoryTaskUrlMatches(
  left: string | undefined,
  right: string | undefined,
): boolean {
  if (!left || !right) return true;
  const path = (url: URL) => {
    const pathname = url.pathname.replace(/\/+$/u, "");
    return url.hostname === "github.com" ? pathname.toLowerCase() : pathname;
  };
  try {
    const a = new URL(left);
    const b = new URL(right);
    return a.origin === b.origin && path(a) === path(b);
  } catch {
    return false;
  }
}

/** A repository issue's number is meaningful only in its project. */
export function taskIssueLinkKey(link: LocalTaskLink): string | null {
  if (link.kind === "issue") return `issue:${link.number}`;
  return link.kind === "workItem" ? scopedWorkItemLinkKey(link) : null;
}

/** A task's status while it is open, worked out from the chats started for it. */
export type LocalTaskChatAggregate = "todo" | Exclude<LocalTaskDelegationStatus, "unavailable">;

/**
 * Most urgent first: a chat waiting on the user outranks one still starting,
 * which outranks one working, then a failed start, then a finished chat.
 */
export const LOCAL_TASK_STATUS_ORDER: ReadonlyArray<Exclude<LocalTaskChatAggregate, "todo">> = [
  "needs-you",
  "starting",
  "running",
  "failed",
  "review",
];

/**
 * The status an open task shows for its chats. Chats that are gone
 * (`unavailable`) say nothing about the task, so a task whose chats are all
 * gone reads as `todo` again. Server and clients share this so the word on a
 * row never disagrees with the node's own `status`.
 */
export function aggregateLocalTaskStatus(
  statuses: Iterable<LocalTaskDelegationStatus>,
): LocalTaskChatAggregate {
  let best: LocalTaskChatAggregate = "todo";
  let bestRank = LOCAL_TASK_STATUS_ORDER.length;
  for (const status of statuses) {
    if (status === "unavailable") continue;
    const rank = LOCAL_TASK_STATUS_ORDER.indexOf(status);
    if (rank !== -1 && rank < bestRank) {
      best = status;
      bestRank = rank;
    }
  }
  return best;
}

/**
 * A link to a chat on another machine than the task's: one that moved there ("Continue on
 * another computer"). Its thread id means nothing on the task's node, so it is never resolved,
 * mentioned or counted there.
 */
export function isForeignTaskThreadLink(link: LocalTaskLink): link is Extract<
  LocalTaskLink,
  { kind: "thread" }
> & {
  readonly environmentId: NonNullable<Extract<LocalTaskLink, { kind: "thread" }>["environmentId"]>;
} {
  return link.kind === "thread" && link.environmentId !== undefined;
}

/** The node-local chat a link names, or null (another kind, or a chat on another machine). */
export function localTaskThreadId(link: LocalTaskLink): ThreadId | null {
  return link.kind === "thread" && link.environmentId === undefined ? link.threadId : null;
}

const WORK_ITEM_PROVIDER_LABELS: Record<WorkItemProviderKind, string> = {
  jira: "Jira",
  linear: "Linear",
};

export interface TaskStartPromptInput {
  readonly title: string;
  readonly notes: string;
  readonly links: ReadonlyArray<LocalTaskLink>;
  /** Words written after a linked chat's mention, e.g. its title. */
  readonly describeThread?: (threadId: ThreadId) => string | null | undefined;
}

function withUrl(text: string, url: string | undefined): string {
  return url ? `${text} ${url}` : text;
}

/** "Pull request #746: Fix the login loop" when the link kept a title. */
function withTitle(label: string, title: string | undefined): string {
  return title ? `${label}: ${title}` : label;
}

function describeTaskLink(
  link: LocalTaskLink,
  describeThread: TaskStartPromptInput["describeThread"],
): string {
  switch (link.kind) {
    case "pr":
      return withUrl(withTitle(`Pull request #${link.number}`, link.title), link.url);
    case "issue":
      return withUrl(withTitle(`Issue #${link.number}`, link.title), link.url);
    case "workItem":
      return withUrl(
        withTitle(`${WORK_ITEM_PROVIDER_LABELS[link.provider]} ${link.key}`, link.title),
        link.url,
      );
    case "branch":
      return `Branch ${link.name}`;
    case "thread": {
      if (isForeignTaskThreadLink(link)) return `Chat on ${link.machineLabel ?? "another machine"}`;
      // The mention token becomes one of the message's `threadReferences`,
      // so the node hands the agent an excerpt of that chat.
      const mention = isThreadMentionableId(link.threadId)
        ? `@${formatThreadMentionPath(link.threadId)}`
        : `Chat ${link.threadId}`;
      const description = describeThread?.(link.threadId)?.replace(/\s+/g, " ").trim();
      return description ? `${mention} (${description})` : mention;
    }
    case "url":
      return withUrl(link.label ?? "", link.url).trim();
  }
}

/**
 * The first message of a chat started from a task: its title, its notes, then
 * what it links to, one bullet per link. Chats are written as `@thread:<id>`
 * mentions so they travel as thread references.
 */
export function buildTaskStartPrompt(input: TaskStartPromptInput): string {
  const sections = [input.title.trim()];
  const notes = input.notes.trim();
  if (notes) sections.push(notes);
  if (input.links.length > 0)
    sections.push(
      [
        "Linked:",
        ...input.links.map((link) => `- ${describeTaskLink(link, input.describeThread)}`),
      ].join("\n"),
    );
  return sections.join("\n\n");
}
