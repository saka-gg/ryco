import { scopedThreadKey, scopeThreadRef } from "../../scoped.ts";
import { resolveLinkedChatStatus } from "./logic.ts";
import { isThreadHiddenWhileSharing, type SharingPrivacy } from "../threads/sharingPrivacy.ts";
import {
  fullThreadEntry,
  type Project,
  type SidebarThreadOrStub,
  type SidebarThreadSummary,
} from "../threads/types.ts";
import type {
  LocalTask,
  LocalTaskLink,
  ScopedThreadRef,
  EnvironmentId,
  ProjectId,
  ThreadId,
  LocalTaskDelegationStatus,
} from "@ryco/contracts";

export interface GroupChat {
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly machine: string;
  readonly project: string;
  readonly status: LocalTaskDelegationStatus;
  readonly recent: string;
}

export type GroupTask = Pick<
  LocalTask,
  "taskId" | "title" | "links" | "threadGroup" | "state" | "revision"
> & {
  readonly delegations: ReadonlyArray<Pick<LocalTask["delegations"][number], "threadId">>;
};

export function isThreadGroup(task: GroupTask) {
  return task.threadGroup === "listed" || task.threadGroup === "pinned";
}

export function compareThreadGroups(a: GroupTask, b: GroupTask): number {
  return (
    Number(b.threadGroup === "pinned") - Number(a.threadGroup === "pinned") ||
    a.title.localeCompare(b.title) ||
    a.taskId.localeCompare(b.taskId)
  );
}

/** Resolve only from an authorized, current shell. Hidden, archived and mis-scoped entries stay private. */
export function visibleTaskThread(
  ref: ScopedThreadRef,
  summary: SidebarThreadSummary | undefined,
  privacy: SharingPrivacy,
): summary is SidebarThreadSummary {
  return (
    !!summary &&
    !summary.archivedAt &&
    !summary.hiddenAt &&
    summary.id === ref.threadId &&
    summary.environmentId === ref.environmentId &&
    !isThreadHiddenWhileSharing(summary, privacy)
  );
}

export function resolveGroupChat(
  ref: ScopedThreadRef,
  summary: SidebarThreadSummary | undefined,
  machine: string,
  project: string,
  privacy: SharingPrivacy,
): GroupChat | null {
  if (!visibleTaskThread(ref, summary, privacy)) return null;
  return {
    ref,
    machine,
    project,
    title: summary.title.trim() || "Untitled chat",
    status: resolveLinkedChatStatus(summary),
    recent: summary.latestUserMessageAt ?? summary.createdAt,
  };
}

export function groupAttentionCount(members: ReadonlyArray<{ readonly chat: GroupChat | null }>) {
  let count = 0;
  for (const { chat } of members) {
    if (chat?.status === "needs-you" || chat?.status === "failed") count++;
  }
  return count;
}

/** Only the caller's connected, authorized shells may supply thread titles to a picker. */
export function collectGroupChats(
  machines: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>,
  summaries: ReadonlyArray<Readonly<Record<ThreadId, SidebarThreadOrStub>> | null>,
  projects: ReadonlyArray<Readonly<Record<ProjectId, Project>>>,
  privacy: SharingPrivacy,
): Map<string, GroupChat> {
  const chats = new Map<string, GroupChat>();
  summaries.forEach((rows, index) => {
    const machine = machines[index];
    if (!machine || !rows) return;
    for (const [id, entry] of Object.entries(rows)) {
      const summary = fullThreadEntry(entry);
      if (!summary || summary.id !== id) continue;
      const ref = scopeThreadRef(machine.environmentId, summary.id);
      const project = projects[index]?.[summary.projectId];
      const chat = resolveGroupChat(
        ref,
        summary,
        machine.label,
        project?.environmentId === ref.environmentId ? project.name : "",
        privacy,
      );
      if (chat) chats.set(scopedThreadKey(ref), chat);
    }
  });
  return chats;
}

/** Never store a thread's title on another node. Resolve it from a currently visible shell. */
export function groupThreadLink(owner: EnvironmentId, ref: ScopedThreadRef): LocalTaskLink {
  return {
    kind: "thread",
    threadId: ref.threadId,
    ...(owner === ref.environmentId ? {} : { environmentId: ref.environmentId }),
  };
}

export function groupMembers(
  owner: EnvironmentId,
  task: GroupTask,
  chats: ReadonlyMap<string, GroupChat> | ((ref: ScopedThreadRef) => GroupChat | null),
) {
  const members = new Map<string, { key: string; chat: GroupChat | null; index: number | null }>();
  function add(ref: ScopedThreadRef, index: number | null) {
    const key = scopedThreadKey(ref);
    if (members.has(key)) return;
    const chat = typeof chats === "function" ? chats(ref) : (chats.get(key) ?? null);
    members.set(key, { key, chat, index });
  }
  // Delegations are task history and cannot be removed by unlinking a chat.
  for (const start of task.delegations) add(scopeThreadRef(owner, start.threadId), null);
  task.links.forEach((link, index) => {
    if (link.kind === "thread")
      add(scopeThreadRef(link.environmentId ?? owner, link.threadId), index);
  });
  return [...members.values()];
}

/** Keep only the most recent suggestions even for a large, multi-machine shell. */
export function groupChatOptions(
  chats: ReadonlyMap<string, GroupChat>,
  members: ReadonlyArray<{ readonly key: string }>,
  query: string,
): GroupChat[] {
  const taken = new Set(members.map(({ key }) => key));
  const needle = query.trim().toLowerCase();
  const result: GroupChat[] = [];
  const limit = 12;
  for (const [key, chat] of chats) {
    if (taken.has(key)) continue;
    if (
      needle &&
      ![chat.title, chat.project, chat.machine].some((part) => part.toLowerCase().includes(needle))
    )
      continue;
    let position = result.length;
    while (position > 0 && result[position - 1]!.recent < chat.recent) position--;
    if (position === limit) continue;
    result.splice(position, 0, chat);
    if (result.length > limit) result.pop();
  }
  return result;
}

export function swapGroupMembers(
  links: ReadonlyArray<LocalTaskLink>,
  index: number,
  target: number,
) {
  if (links[index]?.kind !== "thread" || links[target]?.kind !== "thread") return links;
  const next = links.slice();
  next[index] = links[target];
  next[target] = links[index];
  return next;
}
