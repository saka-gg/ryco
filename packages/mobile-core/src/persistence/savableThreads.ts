import type { ThreadLineage, ThreadWorkGroup } from "@ryco/contracts";

/** What a thread says about other threads. */
export interface LinkedThread {
  readonly lineage?: ThreadLineage | null | undefined;
  readonly workGroup?: ThreadWorkGroup | undefined;
  readonly latestTurn?: PlannedTurn | null;
}

interface PlannedTurn {
  /** The plan of another chat it carries out. */
  readonly sourceProposedPlan?: { readonly threadId: string } | undefined;
}

/**
 * What may be saved of threads next to temporary ones. A temporary chat must leave nothing behind
 * on a device, so with it goes every pointer to it: what is made of the rest later (groups, their
 * counts, times and default titles) holds nothing of it, and a group only it held together is none.
 *
 * Every saved list goes through this one rule. A link may name a machine by another id than this
 * phone does; a thread's own id is unique, so `ids` are ids alone.
 *
 * @param parentOf - what started a thread, for a chain that starts at a temporary one.
 */
export function savableThreadLinks(
  ids: ReadonlySet<string>,
  parentOf: (threadId: string) => string | undefined,
) {
  const savableLineage = (lineage: LinkedThread["lineage"]): LinkedThread["lineage"] => {
    if (lineage == null) return lineage;
    if (ids.has(lineage.parentThreadId)) return null;
    if (!ids.has(lineage.rootThreadId)) return lineage;
    const seen = new Set<string>();
    let root = lineage.parentThreadId;
    for (;;) {
      seen.add(root);
      const above = parentOf(root);
      if (above === undefined || ids.has(above) || seen.has(above)) break;
      root = above as typeof root;
    }
    return { ...lineage, rootThreadId: root };
  };

  const savableWorkGroup = (workGroup: ThreadWorkGroup): ThreadWorkGroup => {
    const { startedBy, peers, ...group } = workGroup;
    const keepsStart = startedBy !== undefined && !ids.has(startedBy.threadId);
    const kept = peers?.filter(({ threadId }) => !ids.has(threadId));
    if (keepsStart === (startedBy !== undefined) && kept?.length === peers?.length)
      return workGroup;
    return {
      ...group,
      ...(keepsStart ? { startedBy } : {}),
      ...(kept === undefined || kept.length === 0 ? {} : { peers: kept }),
    };
  };

  /** The thread itself where it names no temporary one. */
  return <Thread extends LinkedThread>(thread: Thread): Thread => {
    const lineage = savableLineage(thread.lineage);
    const workGroup =
      thread.workGroup === undefined ? undefined : savableWorkGroup(thread.workGroup);
    const { latestTurn } = thread;
    const planned = latestTurn?.sourceProposedPlan;
    const dropsPlan = planned !== undefined && ids.has(planned.threadId);
    if (lineage === thread.lineage && workGroup === thread.workGroup && !dropsPlan) return thread;
    return {
      ...thread,
      ...(dropsPlan ? { latestTurn: { ...latestTurn, sourceProposedPlan: undefined } } : {}),
      ...(lineage === undefined ? {} : { lineage }),
      ...(workGroup === undefined ? {} : { workGroup }),
    };
  };
}

/**
 * The worktrees that may be saved: one made for temporary chats alone says what they were about.
 *
 * @param usedBy - the worktree of each thread of the machine.
 * @param usedBefore - worktrees of temporary chats that are gone by now.
 */
export function savableWorktrees<Worktree extends { readonly id: string }>(
  worktrees: Worktree[],
  usedBy: Iterable<{ readonly worktreeId: string | null; readonly temporary: boolean }>,
  usedBefore: Iterable<string> = [],
): Worktree[] {
  const kept = new Set<string>();
  const temporary = new Set<string>(usedBefore);
  for (const { worktreeId, temporary: isTemporary } of usedBy) {
    if (worktreeId !== null) (isTemporary ? temporary : kept).add(worktreeId);
  }
  if (temporary.size === 0) return worktrees;
  return worktrees.filter(({ id }) => kept.has(id) || !temporary.has(id));
}
