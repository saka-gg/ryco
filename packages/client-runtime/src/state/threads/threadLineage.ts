/**
 * Client helpers for server-owned thread lineage (spec 12, delegation-lineage).
 *
 * Lineage is provenance only. `relationship` is an open string on the wire; any
 * value other than "delegated" is treated as "no known relationship" for
 * nesting and the thread renders flat. Forks ("forked") are known but also
 * render flat: they are independent threads, not work the parent waits on,
 * and they end a delegation chain (a child delegated from a fork never nests
 * under the fork's source).
 */
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@ryco/contracts";
import { ThreadLineage } from "@ryco/contracts/orchestration";
import { ThreadWorkGroup } from "@ryco/contracts/thread-work-group";
import * as Schema from "effect/Schema";

import { scopedThreadKey, scopeThreadRef } from "../../scoped.ts";
import type { SidebarThreadSummary } from "./types.ts";

export { FORKED_THREAD_RELATIONSHIP } from "@ryco/shared/threadFork";

export const DELEGATED_THREAD_RELATIONSHIP = "delegated";
const MAX_LINEAGE_WALK = 64;

/** Validates untrusted cached lineage before it is reused. */
export const isThreadLineage = Schema.is(ThreadLineage);

/**
 * Validates an untrusted cached work group before it is reused. Kept out of `workGroups.ts`: boot
 * reads the cache, the planner there loads with the sidebar.
 */
export const isThreadWorkGroup = Schema.is(ThreadWorkGroup);

export function isDelegatedThreadLineage(
  lineage: ThreadLineage | null | undefined,
): lineage is ThreadLineage {
  return (
    lineage !== null &&
    lineage !== undefined &&
    lineage.relationship === DELEGATED_THREAD_RELATIONSHIP
  );
}

/**
 * The title of the thread that delegated this one, as this device knows it: what a child's alert
 * and glance row name it by. Null for a thread nobody delegated, and for a parent this device has
 * no title for.
 */
export function delegatedParentTitle(
  lineage: ThreadLineage | null | undefined,
  titleOf: (threadId: ThreadId) => string | null | undefined,
): string | null {
  if (!isDelegatedThreadLineage(lineage)) return null;
  const title = titleOf(lineage.parentThreadId)?.trim();
  return title ? title : null;
}

/** Null and undefined both mean "no lineage" and compare equal. */
export function threadLineagesEqual(
  left: ThreadLineage | null | undefined,
  right: ThreadLineage | null | undefined,
): boolean {
  if (left == null || right == null) return left == null && right == null;
  return (
    left.parentThreadId === right.parentThreadId &&
    left.rootThreadId === right.rootThreadId &&
    left.relationship === right.relationship &&
    left.sourceMessageId === right.sourceMessageId &&
    left.sourceTurnId === right.sourceTurnId
  );
}

type DelegatedChildCandidate = Pick<
  SidebarThreadSummary,
  "id" | "environmentId" | "createdAt" | "archivedAt" | "lineage"
>;

/**
 * Direct, delegated, non-archived children of `parent` in the same environment,
 * oldest first. Deliberately one level: the thread view lists direct children,
 * the inbox flattens descendants (spec D8).
 */
export function selectDelegatedChildThreads<T extends DelegatedChildCandidate>(
  threads: ReadonlyArray<T>,
  parent: ScopedThreadRef,
): T[] {
  return threads
    .filter(
      (thread) =>
        thread.environmentId === parent.environmentId &&
        thread.archivedAt === null &&
        isDelegatedThreadLineage(thread.lineage) &&
        thread.lineage.parentThreadId === parent.threadId,
    )
    .toSorted(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
    );
}

/** State-derived attention bucket, ignoring pin placement. */
export type DelegatedNestingUrgency =
  | "needs-input"
  | "active"
  | "recent"
  | "snoozed"
  | "settled"
  | "hidden";

export interface DelegatedNestingItem {
  /** `scopedThreadKey(scopeThreadRef(environmentId, threadId))` */
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly lineage: ThreadLineage | null | undefined;
  readonly pinned: boolean;
  /** State-derived section, ignoring pin placement. */
  readonly urgency: DelegatedNestingUrgency;
}

export interface DelegatedNestingPlan {
  /** Child key to its host key. The host is always top-level. */
  readonly hostByChildKey: ReadonlyMap<string, string>;
  /** Host key to its folded children, in input order. */
  readonly childKeysByHostKey: ReadonlyMap<string, ReadonlyArray<string>>;
}

const URGENCY_RANK: Record<DelegatedNestingUrgency, number> = {
  "needs-input": 0,
  active: 1,
  recent: 2,
  snoozed: 3,
  settled: 4,
  hidden: 5,
};

/** Every delegated child folds, whatever its state, unless the user pinned it. */
function canNest(item: DelegatedNestingItem): boolean {
  return isDelegatedThreadLineage(item.lineage) && !item.pinned;
}

/**
 * Snoozed, Settled and Hidden hosts sit out of sight, so only a child at least as quiet
 * folds under one. Any other host carries its children's state (adapter-owned).
 */
function canHost(host: DelegatedNestingItem, child: DelegatedNestingItem): boolean {
  return (
    URGENCY_RANK[host.urgency] < URGENCY_RANK.snoozed ||
    URGENCY_RANK[child.urgency] >= URGENCY_RANK[host.urgency]
  );
}

function nearestVisibleAncestorKey(
  item: DelegatedNestingItem,
  lineage: ThreadLineage,
  itemByKey: ReadonlyMap<string, DelegatedNestingItem>,
  lineageByKey: ReadonlyMap<string, ThreadLineage | null | undefined> | undefined,
): string | null {
  const visited = new Set<string>([item.key]);
  let cursor: ThreadLineage | null | undefined = lineage;
  for (let hops = 0; hops < MAX_LINEAGE_WALK && isDelegatedThreadLineage(cursor); hops += 1) {
    const parentKey = scopedThreadKey(scopeThreadRef(item.environmentId, cursor.parentThreadId));
    if (visited.has(parentKey)) break;
    if (itemByKey.has(parentKey)) return parentKey;
    visited.add(parentKey);
    cursor = lineageByKey?.get(parentKey);
  }
  // The walk reached a hidden ancestor that is not a delegated child (a fork, a root, an
  // unknown relationship): delegation starts there, so the lineage's root, which may be the
  // conversation a fork came from, is not this child's host.
  if (cursor !== undefined && !isDelegatedThreadLineage(cursor)) return null;
  // Dead end (e.g. a deleted middle child without a shell): use a visible root.
  const rootKey = scopedThreadKey(scopeThreadRef(item.environmentId, lineage.rootThreadId));
  return rootKey !== item.key && itemByKey.has(rootKey) ? rootKey : null;
}

/**
 * Plans which delegated children fold under a top-level host (spec D7-D9).
 *
 * A delegated child folds under its nearest visible ancestor whatever its
 * state, unless it is pinned, or that ancestor is snoozed or settled
 * and the child is more urgent. Nested descendants flatten to the topmost
 * visible host, which therefore never hides work under Snoozed or Settled.
 * Invisible intermediates are walked through `lineageByKey`.
 */
export function planDelegatedNesting(
  items: ReadonlyArray<DelegatedNestingItem>,
  options?: { readonly lineageByKey?: ReadonlyMap<string, ThreadLineage | null | undefined> },
): DelegatedNestingPlan {
  const itemByKey = new Map(items.map((item) => [item.key, item]));
  const candidateHostByKey = new Map<string, string>();

  for (const item of items) {
    if (!canNest(item) || !isDelegatedThreadLineage(item.lineage)) continue;
    const hostKey = nearestVisibleAncestorKey(item, item.lineage, itemByKey, options?.lineageByKey);
    const host = hostKey === null ? undefined : itemByKey.get(hostKey);
    if (host === undefined) continue;
    // Only the nearest visible ancestor is considered, so the result is predictable.
    if (!canHost(host, item)) continue;
    candidateHostByKey.set(item.key, host.key);
  }

  // Break cycles: every item on a candidate cycle stays top-level. Deleting
  // during iteration is safe: a removed key would resolve to an empty path.
  for (const startKey of candidateHostByKey.keys()) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let cursor: string | undefined = startKey;
    while (cursor !== undefined && candidateHostByKey.has(cursor) && !onPath.has(cursor)) {
      path.push(cursor);
      onPath.add(cursor);
      cursor = candidateHostByKey.get(cursor);
    }
    if (cursor !== undefined && onPath.has(cursor)) {
      for (const key of path.slice(path.indexOf(cursor))) candidateHostByKey.delete(key);
    }
  }

  // Flatten to the topmost host. The remaining candidate graph is acyclic.
  const hostByChildKey = new Map<string, string>();
  const childKeysByHostKey = new Map<string, string[]>();
  for (const item of items) {
    let hostKey = candidateHostByKey.get(item.key);
    if (hostKey === undefined) continue;
    let next = candidateHostByKey.get(hostKey);
    while (next !== undefined) {
      hostKey = next;
      next = candidateHostByKey.get(hostKey);
    }
    hostByChildKey.set(item.key, hostKey);
    const children = childKeysByHostKey.get(hostKey);
    if (children === undefined) childKeysByHostKey.set(hostKey, [item.key]);
    else children.push(item.key);
  }

  return { hostByChildKey, childKeysByHostKey };
}
