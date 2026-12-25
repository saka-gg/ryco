/**
 * Work groups: which listed threads work together. Each thread records only its own side (the
 * thread that started it, the threads that sent it a message); a group's threads may live on
 * several nodes, so clients put the groups together here.
 *
 * - A thread belongs to the group of the thread that started it, on this node (`ThreadLineage`)
 *   or on a linked one (`workGroup.startedBy`). Forks are independent: they start no group.
 * - A thread that neither started nor was started by a listed thread joins the threads it
 *   exchanges messages with. Two groups that message each other stay two groups.
 */
import type { EnvironmentId, ThreadId, ThreadLineage, ThreadWorkGroup } from "@ryco/contracts";

import { parseScopedThreadKey, scopedThreadKey, scopeThreadRef } from "../../scoped.ts";
import { isDelegatedThreadLineage } from "./threadLineage.ts";

const MAX_PARENT_WALK = 64;

/** What a thread recorded about its origin and its messages. */
export interface WorkGroupRecord {
  readonly environmentId: EnvironmentId;
  readonly lineage?: ThreadLineage | null | undefined;
  readonly workGroup?: ThreadWorkGroup | undefined;
}

export interface WorkGroupItem extends WorkGroupRecord {
  /** `scopedThreadKey(scopeThreadRef(environmentId, threadId))` */
  readonly key: string;
  readonly createdAt: string;
  /** The user pinned it: it leaves its parent's group and may still lead its own. */
  readonly pinned: boolean;
}

export interface WorkGroupMember {
  readonly key: string;
  /** Steps below the group's top level; 0 for its first thread and for threads that joined. */
  readonly depth: number;
}

export interface WorkGroup {
  /** The group's threads in the order they started, parents before children; two or more. */
  readonly members: ReadonlyArray<WorkGroupMember>;
  /** The user's title, else the generated one; null when no thread has either yet. */
  readonly title: string | null;
  /**
   * Its threads that keep a title of the user's; the first one's is shown. More than one when
   * renamed groups became one, and not the first thread when an older one joined later.
   */
  readonly customTitleKeys: ReadonlyArray<string>;
}

export interface WorkGroupPlan {
  readonly groups: ReadonlyArray<WorkGroup>;
  /** The thread that started a thread, listed or not, where the record names one. */
  readonly startedByKey: ReadonlyMap<string, string>;
  /** Threads a thread exchanged messages with, in either direction. */
  readonly messagesByKey: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface WorkGroupPlanOptions {
  /** Every known thread, so a chain walks through archived or filtered-out threads. */
  readonly recordsByKey?: ReadonlyMap<string, WorkGroupRecord>;
}

/**
 * Finds the key of a thread on another node, as a thread `from` one node records it. A link
 * names a node by the node's own id, but this client may list it under another one (the Hub's),
 * known only while connected to it. Thread ids are unique, so the one known thread with that id
 * elsewhere is the one meant; without one, the key is made of the recorded ids.
 */
export function createLinkedThreadLookup(
  knownKeys: () => Iterable<string>,
  isKnown: (key: string) => boolean,
): (from: EnvironmentId, environmentId: EnvironmentId, threadId: ThreadId) => string {
  let keysByThreadId: Map<ThreadId, Set<string>> | undefined;
  return (from, environmentId, threadId) => {
    const recorded = scopedThreadKey(scopeThreadRef(environmentId, threadId));
    if (isKnown(recorded)) return recorded;
    if (keysByThreadId === undefined) {
      keysByThreadId = new Map();
      for (const key of knownKeys()) {
        const ref = parseScopedThreadKey(key);
        if (ref === null) continue;
        const keys = keysByThreadId.get(ref.threadId);
        if (keys) keys.add(key);
        else keysByThreadId.set(ref.threadId, new Set([key]));
      }
    }
    const own = scopedThreadKey(scopeThreadRef(from, threadId));
    const others = [...(keysByThreadId.get(threadId) ?? [])].filter((key) => key !== own);
    return others.length === 1 ? others[0]! : recorded;
  };
}

function byStart(left: WorkGroupItem, right: WorkGroupItem): number {
  return left.createdAt.localeCompare(right.createdAt) || left.key.localeCompare(right.key);
}

export function planWorkGroups(
  items: ReadonlyArray<WorkGroupItem>,
  options: WorkGroupPlanOptions = {},
): WorkGroupPlan {
  const keyOf = (environmentId: EnvironmentId, threadId: ThreadId) =>
    scopedThreadKey(scopeThreadRef(environmentId, threadId));
  const itemByKey = new Map(items.map((item) => [item.key, item]));
  const remoteKeyOf = createLinkedThreadLookup(
    function* () {
      yield* itemByKey.keys();
      yield* options.recordsByKey?.keys() ?? [];
    },
    (key) => itemByKey.has(key) || options.recordsByKey?.has(key) === true,
  );

  const recordedParentKey = (record: WorkGroupRecord): string | null => {
    if (isDelegatedThreadLineage(record.lineage)) {
      return keyOf(record.environmentId, record.lineage.parentThreadId);
    }
    const startedBy = record.workGroup?.startedBy;
    return startedBy
      ? remoteKeyOf(record.environmentId, startedBy.environmentId, startedBy.threadId)
      : null;
  };

  const startedByKey = new Map<string, string>();
  const parentByKey = new Map<string, string>();
  for (const item of items) {
    const direct = recordedParentKey(item);
    if (direct === null || direct === item.key) continue;
    startedByKey.set(item.key, direct);
    if (item.pinned) continue;
    const parent = nearestListedKey(item, direct);
    if (parent !== null) parentByKey.set(item.key, parent);
  }

  function nearestListedKey(item: WorkGroupItem, direct: string): string | null {
    const visited = new Set([item.key]);
    let cursor: string | null = direct;
    for (let hops = 0; cursor !== null && hops < MAX_PARENT_WALK; hops += 1) {
      if (visited.has(cursor)) return null;
      if (itemByKey.has(cursor)) return cursor;
      visited.add(cursor);
      const record = options.recordsByKey?.get(cursor);
      if (record === undefined) break;
      cursor = recordedParentKey(record);
    }
    if (cursor === null || !isDelegatedThreadLineage(item.lineage)) return null;
    // A thread in between is gone (deleted): its chain's root still says where the work belongs.
    const rootKey = keyOf(item.environmentId, item.lineage.rootThreadId);
    return rootKey !== item.key && itemByKey.has(rootKey) ? rootKey : null;
  }

  // Records are data from several nodes: threads on a cycle stand on their own.
  for (const startKey of [...parentByKey.keys()]) {
    const path = new Set<string>();
    let cursor: string | undefined = startKey;
    while (cursor !== undefined && !path.has(cursor)) {
      path.add(cursor);
      cursor = parentByKey.get(cursor);
    }
    while (cursor !== undefined && parentByKey.has(cursor)) {
      const next: string = parentByKey.get(cursor)!;
      parentByKey.delete(cursor);
      cursor = next;
    }
  }

  const messagesByKey = new Map<string, Set<string>>();
  const addMessage = (from: string, to: string) => {
    const known = messagesByKey.get(from);
    if (known) known.add(to);
    else messagesByKey.set(from, new Set([to]));
  };
  for (const item of items) {
    for (const peer of item.workGroup?.peers ?? []) {
      const peerKey =
        peer.environmentId === undefined
          ? keyOf(item.environmentId, peer.threadId)
          : remoteKeyOf(item.environmentId, peer.environmentId, peer.threadId);
      if (peerKey === item.key) continue;
      addMessage(item.key, peerKey);
      addMessage(peerKey, item.key);
    }
  }

  const childrenByKey = new Map<string, WorkGroupItem[]>();
  for (const [childKey, parentKey] of parentByKey) {
    const child = itemByKey.get(childKey)!;
    const siblings = childrenByKey.get(parentKey);
    if (siblings) siblings.push(child);
    else childrenByKey.set(parentKey, [child]);
  }
  for (const children of childrenByKey.values()) children.sort(byStart);

  // Each entry is the group's top threads: its first thread, then the ones that joined.
  const tops: WorkGroupItem[][] = [];
  const topsByRootKey = new Map<string, WorkGroupItem[]>();
  const rootKeyByKey = new Map<string, string>();
  const markRoot = (item: WorkGroupItem, rootKey: string) => {
    rootKeyByKey.set(item.key, rootKey);
    for (const child of childrenByKey.get(item.key) ?? []) markRoot(child, rootKey);
  };
  const singles = new Map<string, WorkGroupItem>();
  for (const item of items.toSorted(byStart)) {
    if (parentByKey.has(item.key)) continue;
    if (childrenByKey.has(item.key)) {
      const group = [item];
      tops.push(group);
      topsByRootKey.set(item.key, group);
      markRoot(item, item.key);
    } else if (!item.pinned) {
      singles.set(item.key, item);
    }
  }

  const joined = new Set<string>();
  for (const start of singles.values()) {
    if (joined.has(start.key)) continue;
    joined.add(start.key);
    const component = [start];
    const groupRootKeys = new Set<string>();
    for (let index = 0; index < component.length; index += 1) {
      for (const peerKey of messagesByKey.get(component[index]!.key) ?? []) {
        const rootKey = rootKeyByKey.get(peerKey);
        if (rootKey !== undefined) groupRootKeys.add(rootKey);
        const peer = singles.get(peerKey);
        if (peer === undefined || joined.has(peerKey)) continue;
        joined.add(peerKey);
        component.push(peer);
      }
    }
    component.sort(byStart);
    const root = [...groupRootKeys].map((key) => itemByKey.get(key)!).toSorted(byStart)[0];
    if (root) topsByRootKey.get(root.key)!.push(...component);
    else if (component.length > 1) tops.push(component);
  }

  const groups = tops.map((groupTops): WorkGroup => {
    const members: WorkGroupMember[] = [];
    const add = (item: WorkGroupItem, depth: number) => {
      members.push({ key: item.key, depth });
      for (const child of childrenByKey.get(item.key) ?? []) add(child, depth + 1);
    };
    for (const top of groupTops) add(top, 0);
    const customTitled = groupTops.filter((top) => top.workGroup?.customTitle?.trim());
    const title =
      customTitled[0]?.workGroup?.customTitle ??
      groupTops.map((top) => top.workGroup?.title).find((generated) => generated?.trim());
    return {
      members,
      title: title?.trim() ?? null,
      customTitleKeys: customTitled.map((top) => top.key),
    };
  });

  return { groups, startedByKey, messagesByKey };
}
