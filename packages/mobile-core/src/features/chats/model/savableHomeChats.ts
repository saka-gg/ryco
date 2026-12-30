import { parseScopedThreadKey, scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import type { SidebarThreadOrStub } from "@ryco/client-runtime/state/threads";

import type { HomeChats } from "../homeChats.ts";
import type { HomeChat } from "./homeListModel.ts";

type Thread = HomeChats["workspace"]["threads"][number];

const keyOf = (thread: Pick<SidebarThreadOrStub, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** The ids of the temporary chats, and what is left of a chat's links to others without them. */
function savableLinks(threads: ReadonlyArray<Thread>, temporary: ReadonlySet<string>) {
  // A link may name a machine by another id than this phone does; a chat's own id is unique.
  const ids = new Set([...temporary].map((key) => parseScopedThreadKey(key)?.threadId));
  const cameFrom = ({ lineage }: Pick<Thread, "lineage">) =>
    lineage != null && ids.has(lineage.parentThreadId);
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  /** Where one came from, whose chain may start at a temporary chat further up. */
  const savableLineage = (lineage: Thread["lineage"]): Thread["lineage"] => {
    if (lineage == null) return lineage;
    if (ids.has(lineage.parentThreadId)) return null;
    if (!ids.has(lineage.rootThreadId)) return lineage;
    const seen = new Set<string>();
    let root = lineage.parentThreadId;
    for (;;) {
      seen.add(root);
      const above = byId.get(root)?.lineage?.parentThreadId;
      if (above === undefined || ids.has(above) || seen.has(above)) break;
      root = above;
    }
    return { ...lineage, rootThreadId: root };
  };

  const savableThread = (thread: Thread): Thread => {
    const { workGroup } = thread;
    const startedBy = workGroup?.startedBy;
    const peers = workGroup?.peers?.filter(({ threadId }) => !ids.has(threadId));
    const isStartedByOne = startedBy !== undefined && ids.has(startedBy.threadId);
    const orphan = cameFrom(thread);
    const lineage = savableLineage(thread.lineage);
    if (
      lineage === thread.lineage &&
      !orphan &&
      !isStartedByOne &&
      peers?.length === workGroup?.peers?.length
    )
      return thread;
    const { startedBy: _startedBy, peers: _peers, ...group } = workGroup ?? {};
    return {
      ...thread,
      lineage: lineage ?? null,
      ...(workGroup === undefined
        ? {}
        : {
            workGroup: {
              ...group,
              ...(startedBy === undefined || isStartedByOne ? {} : { startedBy }),
              ...(peers === undefined || peers.length === 0 ? {} : { peers }),
            },
          }),
    };
  };
  return { ids, cameFrom, savableLineage, savableThread };
}

const temporaryKeys = (threads: ReadonlyArray<Thread>) =>
  threads.flatMap((thread) => (thread.temporary ? [keyOf(thread)] : []));

const savableOf = (
  threads: ReadonlyArray<Thread>,
  temporary: ReadonlySet<string>,
  { savableThread }: ReturnType<typeof savableLinks>,
) => threads.filter((thread) => !temporary.has(keyOf(thread))).map(savableThread);

/**
 * The rule below for threads alone, for what is shown outside the app and outlives a temporary
 * chat there as well (`lastingThreads`). The same array when none is temporary.
 */
export function savableThreads(threads: ReadonlyArray<Thread>): ReadonlyArray<Thread> {
  const temporary = new Set(temporaryKeys(threads));
  if (temporary.size === 0) return threads;
  return savableOf(threads, temporary, savableLinks(threads, temporary));
}

/**
 * What of the home may be saved on this phone. A temporary chat must leave nothing behind, so it
 * goes before anything is built from the list, and with it every pointer to it: groups, counts,
 * times and default titles made of what is left hold nothing of it, and a group only it held
 * together is none.
 *
 * Save only what this returns, and build saved rows from it, never from the list as shown.
 */
export function savableHomeChats(home: HomeChats): HomeChats {
  const { workspace } = home;
  const temporary = new Set([
    ...temporaryKeys(workspace.threads),
    ...home.chats.flatMap(({ key, row }) => (row.temporary ? [key] : [])),
  ]);
  if (temporary.size === 0) return home;

  const links = savableLinks(workspace.threads, temporary);
  const { ids, cameFrom, savableLineage } = links;
  const threadByKey = new Map(workspace.threads.map((thread) => [keyOf(thread), thread]));
  const startedByOne = (chat: HomeChat) => {
    const startedBy = threadByKey.get(chat.key)?.workGroup?.startedBy;
    return cameFrom(chat.row) || (startedBy !== undefined && ids.has(startedBy.threadId));
  };
  const savableChat = (chat: HomeChat): HomeChat => ({
    ...chat,
    row: startedByOne(chat)
      ? { ...chat.row, lineage: null, parentTitle: null }
      : { ...chat.row, lineage: savableLineage(chat.row.lineage) ?? null },
    children: chat.children.filter(({ key }) => !temporary.has(key)).map(savableChat),
  });

  const threads = savableOf(workspace.threads, temporary, links);
  const chats = home.chats.filter(({ key }) => !temporary.has(key)).map(savableChat);
  // A worktree made for a temporary chat alone says what it was about.
  const worktrees = (of: ReadonlyArray<Thread>) =>
    new Set(of.map(({ environmentId, worktreeId }) => `${environmentId}:${worktreeId}`));
  const kept = worktrees(threads);
  const all = worktrees(workspace.threads);
  return {
    workspace: {
      ...workspace,
      threads,
      worktrees: workspace.worktrees.filter((worktree) => {
        const key = `${worktree.environmentId}:${worktree.id}`;
        return kept.has(key) || !all.has(key);
      }),
    },
    chats,
    byKey: new Map(chats.map((chat) => [chat.key, chat])),
    lineageByKey: new Map(threads.map((thread) => [keyOf(thread), thread.lineage ?? null])),
  };
}
